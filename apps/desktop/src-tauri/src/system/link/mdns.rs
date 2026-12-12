//! Best-effort DNS-SD advertisement for `_mausvoice._tcp`.
//!
//! Android's `NsdManager` discovers this record. When port 5353 is already
//! held by another responder the host keeps running and the phone can still
//! pair by address, so failure here is logged and never blocks startup.

use std::net::{Ipv4Addr, SocketAddr, UdpSocket};

use super::protocol::PROTOCOL_VERSION;

const SERVICE: &str = "_mausvoice._tcp.local";
const MULTICAST: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 251);
const TTL: u32 = 120;

pub struct Advertisement {
    pub instance: String,
    pub host: String,
    pub port: u16,
    pub device_id: String,
    pub device_name: String,
    pub fingerprint: String,
    pub address: Ipv4Addr,
}

pub struct Handle {
    pub stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub thread: std::thread::JoinHandle<()>,
}

pub fn start(advertisement: Advertisement) -> Option<Handle> {
    let socket = UdpSocket::bind(("0.0.0.0", 5353)).ok()?;
    socket
        .set_read_timeout(Some(std::time::Duration::from_secs(1)))
        .ok()?;
    socket.set_multicast_loop_v4(true).ok()?;
    socket
        .join_multicast_v4(&MULTICAST, &Ipv4Addr::UNSPECIFIED)
        .ok()?;
    let announcement = response(&advertisement, true);
    let _ = socket.send_to(&announcement, SocketAddr::from((MULTICAST, 5353)));
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_for_thread = stop.clone();
    Some(Handle {
        stop,
        thread: std::thread::spawn(move || loop {
            if stop_for_thread.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            let mut buffer = [0u8; 1500];
            match socket.recv_from(&mut buffer) {
                Ok((length, _)) => {
                    if !is_service_query(&buffer[..length]) {
                        continue;
                    }
                    let response = response(&advertisement, false);
                    let _ = socket.send_to(&response, SocketAddr::from((MULTICAST, 5353)));
                }
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    continue;
                }
                Err(_) => break,
            }
        }),
    })
}

fn is_service_query(packet: &[u8]) -> bool {
    let encoded = encode_name(SERVICE);
    packet.len() > 12
        && packet
            .windows(encoded.len())
            .any(|window| window == encoded)
}

pub fn response(advertisement: &Advertisement, _announcement: bool) -> Vec<u8> {
    let mut answers = Vec::new();
    answers.extend(record(
        SERVICE,
        12,
        false,
        &encode_name(&advertisement.instance),
    ));
    answers.extend(record(
        &advertisement.instance,
        33,
        true,
        &[
            &[0u8, 0, 0, 0][..],
            &advertisement.port.to_be_bytes(),
            &encode_name(&advertisement.host),
        ]
        .concat(),
    ));
    let txt = [
        format!("deviceId={}", advertisement.device_id),
        format!("name={}", advertisement.device_name),
        format!("protocolVersion={PROTOCOL_VERSION}"),
        format!("fingerprint={}", advertisement.fingerprint),
    ]
    .iter()
    .map(|entry| {
        let mut encoded = Vec::new();
        encoded.push(entry.len().min(255) as u8);
        encoded.extend_from_slice(&entry.as_bytes()[..entry.len().min(255)]);
        encoded
    })
    .collect::<Vec<_>>()
    .concat();
    answers.extend(record(&advertisement.instance, 16, true, &txt));
    answers.extend(record(
        &advertisement.host,
        1,
        true,
        &advertisement.address.octets(),
    ));
    let mut packet = vec![0u8; 12];
    packet[2] = 0x84;
    packet[3] = 0x00;
    packet[7] = 4;
    packet.extend_from_slice(&answers);
    packet
}

fn record(name: &str, record_type: u16, cache_flush: bool, rdata: &[u8]) -> Vec<u8> {
    let mut out = encode_name(name);
    out.extend_from_slice(&record_type.to_be_bytes());
    out.extend_from_slice(&(if cache_flush { 0x8001u16 } else { 1 }).to_be_bytes());
    out.extend_from_slice(&TTL.to_be_bytes());
    out.extend_from_slice(&(rdata.len() as u16).to_be_bytes());
    out.extend_from_slice(rdata);
    out
}

fn encode_name(name: &str) -> Vec<u8> {
    let mut out = Vec::new();
    for label in name.trim_end_matches('.').split('.') {
        let bytes = label.as_bytes();
        out.push(bytes.len().min(63) as u8);
        out.extend_from_slice(&bytes[..bytes.len().min(63)]);
    }
    out.push(0);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn advertisement() -> Advertisement {
        Advertisement {
            instance: "mausVoice-abc._mausvoice._tcp.local".to_string(),
            host: "mausvoice-abc.local".to_string(),
            port: 47821,
            device_id: "desktop-abc".to_string(),
            device_name: "Studio".to_string(),
            fingerprint: "ab".repeat(32),
            address: Ipv4Addr::new(192, 168, 1, 20),
        }
    }

    #[test]
    fn response_carries_the_service_srv_and_txt_records() {
        let packet = response(&advertisement(), false);
        assert_eq!(&packet[4..6], &[0, 0]);
        assert_eq!(packet[7], 4, "four answer records");
        let text = String::from_utf8_lossy(&packet);
        assert!(text.contains("_mausvoice"));
        assert!(text.contains("deviceId=desktop-abc"));
        assert!(text.contains("protocolVersion=2"));
        assert!(text.contains("fingerprint="));
    }

    #[test]
    fn name_encoding_is_wire_format() {
        assert_eq!(
            encode_name("_mausvoice._tcp.local"),
            b"\x0a_mausvoice\x04_tcp\x05local\x00".to_vec()
        );
    }

    #[test]
    fn detects_the_service_in_queries() {
        let mut query = vec![0u8; 12];
        query.extend(encode_name(SERVICE));
        assert!(is_service_query(&query));
        assert!(!is_service_query(&[0u8; 12]));
    }
}
