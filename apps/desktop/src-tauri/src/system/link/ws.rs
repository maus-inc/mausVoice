//! Minimal RFC 6455 server framing.
//!
//! Only what the Link session needs is implemented: text messages, ping and
//! pong, and close. Client frames must be masked, fragmented messages are
//! reassembled with a bounded buffer, and every length is checked against the
//! Link frame limit before allocation.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use sha1::{Digest, Sha1};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::protocol::MAX_FRAME_BYTES;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const WEBSOCKET_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl HttpRequest {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    pub fn is_websocket_upgrade(&self) -> bool {
        self.header("upgrade")
            .is_some_and(|value| value.eq_ignore_ascii_case("websocket"))
            && self
                .header("connection")
                .is_some_and(|value| value.to_ascii_lowercase().contains("upgrade"))
    }
}

pub async fn read_request<S>(stream: &mut S) -> Result<HttpRequest, String>
where
    S: AsyncRead + Unpin,
{
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|err| format!("Failed to read Link request: {err}"))?;
        if read == 0 {
            return Err("Link connection closed before the request headers".to_string());
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.len() > MAX_HEADER_BYTES {
            return Err("Link request headers exceed the limit".to_string());
        }
        if let Some(index) = find_subsequence(&buffer, b"\r\n\r\n") {
            break index + 4;
        }
    };
    let header_text = String::from_utf8(buffer[..header_end].to_vec())
        .map_err(|_| "Link request headers are not UTF-8".to_string())?;
    let mut lines = header_text.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| "Missing request line".to_string())?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let path = parts.next().unwrap_or_default().to_string();
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((key, value)) = line.split_once(':') {
            headers.push((key.trim().to_string(), value.trim().to_string()));
        }
    }
    let length = headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, value)| value.parse::<usize>().ok())
        .unwrap_or(0);
    if length > MAX_FRAME_BYTES {
        return Err("Link request body exceeds the frame limit".to_string());
    }
    let mut body = buffer[header_end..].to_vec();
    while body.len() < length {
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|err| format!("Failed to read Link request body: {err}"))?;
        if read == 0 {
            return Err("Link connection closed before the request body".to_string());
        }
        body.extend_from_slice(&chunk[..read]);
    }
    body.truncate(length);
    Ok(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

pub fn websocket_accept(key: &str) -> String {
    // RFC 6455 section 4.2.2 fixes SHA-1 for the Sec-WebSocket-Accept value.
    let mut hasher = Sha1::new(); // NOSONAR rust:S4790
    hasher.update(key.as_bytes());
    hasher.update(WEBSOCKET_GUID.as_bytes());
    STANDARD.encode(hasher.finalize())
}

pub async fn write_http_response<S>(
    stream: &mut S,
    status: &str,
    content_type: &str,
    body: &[u8],
) -> Result<(), String>
where
    S: AsyncWrite + Unpin,
{
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(header.as_bytes())
        .await
        .map_err(|err| format!("Failed to write Link response: {err}"))?;
    stream
        .write_all(body)
        .await
        .map_err(|err| format!("Failed to write Link response body: {err}"))?;
    stream
        .flush()
        .await
        .map_err(|err| format!("Failed to flush Link response: {err}"))
}

pub async fn accept_websocket<S>(stream: &mut S, key: &str) -> Result<(), String>
where
    S: AsyncWrite + Unpin,
{
    let response = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
        websocket_accept(key)
    );
    stream
        .write_all(response.as_bytes())
        .await
        .map_err(|err| format!("Failed to accept Link WebSocket: {err}"))?;
    stream
        .flush()
        .await
        .map_err(|err| format!("Failed to flush Link WebSocket handshake: {err}"))
}

pub enum Frame {
    Text(String),
    Close,
    Ping(Vec<u8>),
}

pub async fn read_frame<S>(stream: &mut S) -> Result<Frame, String>
where
    S: AsyncRead + Unpin,
{
    let mut assembled = Vec::new();
    loop {
        let mut head = [0u8; 2];
        stream
            .read_exact(&mut head)
            .await
            .map_err(|err| format!("Link WebSocket read failed: {err}"))?;
        let fin = head[0] & 0x80 != 0;
        let opcode = head[0] & 0x0f;
        let masked = head[1] & 0x80 != 0;
        if !masked {
            return Err("Link client sent an unmasked WebSocket frame".to_string());
        }
        let length = match head[1] & 0x7f {
            126 => {
                let mut bytes = [0u8; 2];
                stream
                    .read_exact(&mut bytes)
                    .await
                    .map_err(|err| format!("Link frame length read failed: {err}"))?;
                u16::from_be_bytes(bytes) as usize
            }
            127 => {
                let mut bytes = [0u8; 8];
                stream
                    .read_exact(&mut bytes)
                    .await
                    .map_err(|err| format!("Link frame length read failed: {err}"))?;
                let value = u64::from_be_bytes(bytes);
                if value > MAX_FRAME_BYTES as u64 {
                    return Err("Link frame exceeds the size limit".to_string());
                }
                value as usize
            }
            value => value as usize,
        };
        if length > MAX_FRAME_BYTES {
            return Err("Link frame exceeds the size limit".to_string());
        }
        if matches!(opcode, 0x0 | 0x1) && length > MAX_FRAME_BYTES.saturating_sub(assembled.len()) {
            return Err("Link message exceeds the size limit".to_string());
        }
        let mut mask = [0u8; 4];
        stream
            .read_exact(&mut mask)
            .await
            .map_err(|err| format!("Link frame mask read failed: {err}"))?;
        let mut payload = vec![0u8; length];
        stream
            .read_exact(&mut payload)
            .await
            .map_err(|err| format!("Link frame payload read failed: {err}"))?;
        for (index, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[index % 4];
        }
        match opcode {
            0x0 | 0x1 => {
                assembled.extend_from_slice(&payload);
                if assembled.len() > MAX_FRAME_BYTES {
                    return Err("Link message exceeds the size limit".to_string());
                }
                if fin {
                    let text = String::from_utf8(assembled)
                        .map_err(|_| "Link message is not UTF-8".to_string())?;
                    return Ok(Frame::Text(text));
                }
            }
            0x8 => return Ok(Frame::Close),
            0x9 => return Ok(Frame::Ping(payload)),
            0xa => {
                if fin {
                    continue;
                }
            }
            _ => return Err("Link client used an unsupported WebSocket opcode".to_string()),
        }
    }
}

pub async fn write_text<S>(stream: &mut S, text: &str) -> Result<(), String>
where
    S: AsyncWrite + Unpin,
{
    write_frame(stream, 0x1, text.as_bytes()).await
}

pub async fn write_pong<S>(stream: &mut S, payload: &[u8]) -> Result<(), String>
where
    S: AsyncWrite + Unpin,
{
    write_frame(stream, 0xa, payload).await
}

pub async fn write_close<S>(stream: &mut S) -> Result<(), String>
where
    S: AsyncWrite + Unpin,
{
    write_frame(stream, 0x8, &[0x03, 0xe8]).await
}

async fn write_frame<S>(stream: &mut S, opcode: u8, payload: &[u8]) -> Result<(), String>
where
    S: AsyncWrite + Unpin,
{
    if payload.len() > MAX_FRAME_BYTES {
        return Err("Link frame exceeds the size limit".to_string());
    }
    let mut head = Vec::with_capacity(10);
    head.push(0x80 | opcode);
    let length = payload.len();
    if length < 126 {
        head.push(length as u8);
    } else if length <= u16::MAX as usize {
        head.push(126);
        head.extend_from_slice(&(length as u16).to_be_bytes());
    } else {
        head.push(127);
        head.extend_from_slice(&(length as u64).to_be_bytes());
    }
    stream
        .write_all(&head)
        .await
        .map_err(|err| format!("Link WebSocket write failed: {err}"))?;
    stream
        .write_all(payload)
        .await
        .map_err(|err| format!("Link WebSocket write failed: {err}"))?;
    stream
        .flush()
        .await
        .map_err(|err| format!("Link WebSocket flush failed: {err}"))
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accept_key_matches_rfc_example() {
        assert_eq!(
            websocket_accept("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[tokio::test]
    async fn frames_round_trip_through_a_masked_client_frame() {
        let payload = b"hello";
        let mask = [1u8, 2, 3, 4];
        let mut frame = vec![0x81, 0x80 | payload.len() as u8];
        frame.extend_from_slice(&mask);
        for (index, byte) in payload.iter().enumerate() {
            frame.push(byte ^ mask[index % 4]);
        }
        let mut reader = std::io::Cursor::new(frame);
        match read_frame(&mut reader).await.expect("frame") {
            Frame::Text(text) => assert_eq!(text, "hello"),
            _ => panic!("expected text"),
        }
    }

    #[tokio::test]
    async fn rejects_unmasked_client_frames() {
        let mut reader = std::io::Cursor::new(vec![0x81, 0x05, b'h', b'e', b'l', b'l', b'o']);
        assert!(read_frame(&mut reader).await.is_err());
    }
}
