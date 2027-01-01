use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

/// The newest clear this pill process has applied, or 0 for none.
///
/// The desktop declares an erase before it tells the pill to clear, and hands the
/// declaration's id to the pill with the clear. The pill records it here and echoes
/// it on every position report, so the desktop retires exactly the declarations at
/// or below the echoed id. Retiring every outstanding declaration instead, which is
/// what the desktop used to do, let an earlier clear's answer open the latch for a
/// save published before a later clear, and that save put the cleared row back on
/// the next launch.
///
/// Declaration ids start at 1, so 0 is the "no clear applied" sentinel. Kept as a
/// maximum: two clears can be declared in one order and reach the pill in another,
/// and the highest applied id is what the reports must carry.
static APPLIED_CLEAR: AtomicU64 = AtomicU64::new(0);

/// Record the clear the pill just applied, by the desktop's declaration id.
pub fn record_applied_clear(id: Option<u64>) {
    if let Some(id) = id {
        APPLIED_CLEAR.fetch_max(id, Ordering::Release);
    }
}

/// The newest clear this pill has applied, to echo on a report, or `None` when it
/// has applied none.
pub fn applied_clear() -> Option<u64> {
    let applied = APPLIED_CLEAR.load(Ordering::Acquire);
    (applied != 0).then_some(applied)
}

/// Holds the applied-clear lock and puts back the stamp it found on drop.
///
/// `APPLIED_CLEAR` is process-wide, and the cases that read it and write it
/// disagree about the stamp by design, so they take turns here instead of racing
/// on a value neither of them owns alone. Restoring on drop makes the guard the
/// whole contract: a case takes a clean stamp, and the next case starts from
/// whatever it would have seen without the first one running.
#[cfg(test)]
pub(crate) struct AppliedClearForTest {
    _lock: std::sync::MutexGuard<'static, ()>,
    previous: u64,
}

#[cfg(test)]
impl Drop for AppliedClearForTest {
    fn drop(&mut self) {
        APPLIED_CLEAR.store(self.previous, Ordering::Release);
    }
}

/// Clears the applied-clear stamp for as long as the returned guard lives.
#[cfg(test)]
pub(crate) fn clear_applied_clear_for_test() -> AppliedClearForTest {
    static LOCK: Mutex<()> = Mutex::new(());
    let lock = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let previous = APPLIED_CLEAR.swap(0, Ordering::AcqRel);
    AppliedClearForTest {
        _lock: lock,
        previous,
    }
}

/// Read a newline-terminated IPC record. EOF after a partial record is not a
/// complete message, even when the bytes happen to be valid JSON.
pub fn read_complete_line(reader: &mut impl BufRead, line: &mut String) -> io::Result<bool> {
    line.clear();
    match reader.read_line(line)? {
        0 => Ok(false),
        _ if line.ends_with('\n') => Ok(true),
        _ => Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "unterminated pill IPC record",
        )),
    }
}

/// Write one serialized record and its delimiter. After any I/O failure the
/// stream must not be used again: an unknown prefix may have been written.
/// Dropping the writer does not guarantee that other handles are closed.
pub fn write_complete_line<W: Write>(writer: &mut Option<W>, record: &[u8]) -> io::Result<()> {
    let result = match writer.as_mut() {
        Some(writer) => writer
            .write_all(record)
            .and_then(|_| writer.write_all(b"\n"))
            .and_then(|_| writer.flush()),
        None => {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "pill IPC writer is unavailable",
            ))
        }
    };
    if result.is_err() {
        *writer = None;
    }
    result
}

/// Serialize callers' stdout records against each other and fail closed after
/// an ambiguous write. A successful write is not an application-level ack.
pub fn write_stdout_line(record: &[u8]) -> io::Result<()> {
    static STDOUT: OnceLock<Mutex<Option<io::Stdout>>> = OnceLock::new();
    let mut stdout = STDOUT
        .get_or_init(|| Mutex::new(Some(io::stdout())))
        .lock()
        .map_err(|_| io::Error::other("pill stdout writer is poisoned"))?;
    write_complete_line(&mut stdout, record)
}

#[cfg(test)]
mod tests {
    use super::{read_complete_line, write_complete_line};
    use std::io::{self, BufReader, Cursor, Read, Write};
    use std::{cell::RefCell, rc::Rc};

    #[test]
    fn an_ambiguous_partial_write_permanently_retires_the_writer() {
        struct Partial(Rc<RefCell<Vec<u8>>>);
        impl Write for Partial {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                let mut written = self.0.borrow_mut();
                if written.is_empty() {
                    let length = bytes.len().min(2);
                    written.extend_from_slice(&bytes[..length]);
                    Ok(length)
                } else {
                    Err(io::ErrorKind::BrokenPipe.into())
                }
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let written = Rc::new(RefCell::new(Vec::new()));
        let mut writer = Some(Partial(written.clone()));
        assert_eq!(
            write_complete_line(&mut writer, b"first")
                .unwrap_err()
                .kind(),
            io::ErrorKind::BrokenPipe
        );
        assert!(writer.is_none());
        assert_eq!(
            write_complete_line(&mut writer, b"next")
                .unwrap_err()
                .kind(),
            io::ErrorKind::BrokenPipe
        );
        assert_eq!(&*written.borrow(), b"fi");
    }

    #[test]
    fn accepts_only_newline_terminated_records() {
        let mut reader = Cursor::new(b"{\"type\":\"first\"}\n\r\n{\"type\":\"last\"}".as_slice());
        let mut line = String::from("stale");
        assert!(read_complete_line(&mut reader, &mut line).unwrap());
        assert_eq!(line, "{\"type\":\"first\"}\n");
        assert!(read_complete_line(&mut reader, &mut line).unwrap());
        assert_eq!(line, "\r\n");
        assert_eq!(
            read_complete_line(&mut reader, &mut line)
                .unwrap_err()
                .kind(),
            io::ErrorKind::UnexpectedEof
        );
        assert!(!read_complete_line(&mut reader, &mut line).unwrap());
        assert!(line.is_empty());
    }

    #[test]
    fn reads_across_buffer_boundaries_and_propagates_io_errors() {
        let mut reader = BufReader::with_capacity(2, Cursor::new("héllo\n".as_bytes()));
        let mut line = String::new();
        assert!(read_complete_line(&mut reader, &mut line).unwrap());
        assert_eq!(line, "héllo\n");
        assert!(!read_complete_line(&mut reader, &mut line).unwrap());

        struct Broken;
        impl Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::ErrorKind::PermissionDenied.into())
            }
        }
        let mut broken = BufReader::new(Broken);
        assert_eq!(
            read_complete_line(&mut broken, &mut line)
                .unwrap_err()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
    }
}

/// A failed bounded write, with the number of bytes that reached the pipe before it.
#[cfg(unix)]
struct FrameFailure {
    sent: usize,
    error: io::Error,
}

/// Writes one record and its delimiter to a pipe, waiting at most `budget` in total.
///
/// [`write_complete_line`] blocks until the reader drains the pipe. The desktop sends
/// pill choices while holding its delivery lock, so a pill that stops reading would hold
/// that lock forever and stop every other choice from reaching any pill. This bounds the
/// wait.
///
/// `torn` carries whether the stream currently ends part way through a record. A write
/// that times out having sent nothing leaves the pipe framed and the record intact, so
/// the record can be retried. A write that times out part way through tears the line: the
/// bytes already written have no delimiter, so `torn` is set and the next record starts
/// with one. That costs the torn record, which the caller retries, and keeps the channel
/// usable, which is the difference between losing a frame and losing the pill for the
/// session.
#[cfg(unix)]
pub fn write_complete_line_within<W: Write + std::os::fd::AsRawFd>(
    writer: &mut Option<W>,
    record: &[u8],
    budget: std::time::Duration,
    torn: &mut bool,
) -> io::Result<()> {
    let mut frame = Vec::with_capacity(record.len() + 2);
    if *torn {
        frame.push(b'\n');
    }
    frame.extend_from_slice(record);
    frame.push(b'\n');
    // A zero budget is a try, not a wait, and the only try that cannot tear the
    // line is one the pipe takes whole: a write of at most `PIPE_BUF` is atomic,
    // a larger one can land part way. So a large record is reported as a busy
    // pipe and left for the caller to retry.
    if budget.is_zero() && frame.len() as u64 > libc::PIPE_BUF as u64 {
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "the pill pipe cannot take a record this large without waiting",
        ));
    }
    let Some(open) = writer.as_ref() else {
        return Err(io::Error::new(
            io::ErrorKind::BrokenPipe,
            "pill IPC writer is unavailable",
        ));
    };
    match write_frame_within(open.as_raw_fd(), &frame, budget) {
        Ok(()) => {
            *torn = false;
            Ok(())
        }
        Err(failure) => {
            // Any byte that reached the pipe may be the last one before the
            // record ends, so the stream has to be treated as torn. A failure
            // that sent nothing leaves framing exactly as it was.
            *torn = *torn || failure.sent > 0;
            // A pill that is merely not reading is still alive and its pipe is
            // intact, so the writer is kept for the retry. Only a channel that
            // cannot take a record at all is given up.
            if failure.error.kind() != io::ErrorKind::TimedOut {
                *writer = None;
            }
            Err(failure.error)
        }
    }
}

#[cfg(unix)]
fn write_frame_within(
    fd: std::os::fd::RawFd,
    frame: &[u8],
    budget: std::time::Duration,
) -> Result<(), FrameFailure> {
    let deadline = std::time::Instant::now() + budget;
    // The descriptor is only ever written through this path, so toggling its mode for
    // the duration of one record is safe. The original mode is restored on every path.
    let previous = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if previous == -1 {
        return Err(FrameFailure {
            sent: 0,
            error: io::Error::last_os_error(),
        });
    }
    if unsafe { libc::fcntl(fd, libc::F_SETFL, previous | libc::O_NONBLOCK) } == -1 {
        return Err(FrameFailure {
            sent: 0,
            error: io::Error::last_os_error(),
        });
    }
    let outcome = write_all_before(fd, frame, deadline);
    let restored = unsafe { libc::fcntl(fd, libc::F_SETFL, previous) } != -1;
    let restore_error = (!restored).then(io::Error::last_os_error);
    match (outcome, restore_error) {
        (Err(failure), _) => Err(failure),
        (Ok(()), Some(error)) => Err(FrameFailure {
            sent: frame.len(),
            error,
        }),
        (Ok(()), None) => Ok(()),
    }
}

#[cfg(unix)]
fn write_all_before(
    fd: std::os::fd::RawFd,
    frame: &[u8],
    deadline: std::time::Instant,
) -> Result<(), FrameFailure> {
    let mut sent = 0;
    while sent < frame.len() {
        let rest = &frame[sent..];
        // SAFETY: `rest` is a valid readable buffer of `rest.len()` bytes for the call.
        let n = unsafe { libc::write(fd, rest.as_ptr().cast(), rest.len()) };
        if n >= 0 {
            sent += n as usize;
            continue;
        }
        let error = io::Error::last_os_error();
        match error.kind() {
            io::ErrorKind::Interrupted => continue,
            io::ErrorKind::WouldBlock => {
                let now = std::time::Instant::now();
                if now >= deadline {
                    return Err(FrameFailure {
                        sent,
                        error: io::Error::new(
                            io::ErrorKind::TimedOut,
                            "pill did not accept the record in time",
                        ),
                    });
                }
                let remaining = (deadline - now).as_millis().clamp(1, i32::MAX as u128) as i32;
                let mut pollfd = libc::pollfd {
                    fd,
                    events: libc::POLLOUT,
                    revents: 0,
                };
                // SAFETY: one initialised pollfd, passed with a count of one.
                let ready = unsafe { libc::poll(&mut pollfd, 1, remaining) };
                if ready < 0 {
                    let poll_error = io::Error::last_os_error();
                    if poll_error.kind() != io::ErrorKind::Interrupted {
                        return Err(FrameFailure {
                            sent,
                            error: poll_error,
                        });
                    }
                }
            }
            _ => return Err(FrameFailure { sent, error }),
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod bounded_write_tests {
    use super::*;
    use std::fs::File;
    use std::os::fd::{FromRawFd, RawFd};
    use std::time::{Duration, Instant};

    /// A pipe as (reader, writer), both owned by `File`.
    fn pipe() -> (File, File) {
        let mut fds: [RawFd; 2] = [0; 2];
        assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
        unsafe { (File::from_raw_fd(fds[0]), File::from_raw_fd(fds[1])) }
    }

    fn is_nonblocking(fd: RawFd) -> bool {
        unsafe { libc::fcntl(fd, libc::F_GETFL) & libc::O_NONBLOCK != 0 }
    }

    #[test]
    fn a_record_reaches_a_reader_that_keeps_up() {
        use std::os::fd::AsRawFd;
        let (reader, writer) = pipe();
        let mut reader = reader;
        let mut writer = Some(writer);
        let record = br#"{"type":"boundary_deformation","enabled":true}"#;
        let expected = {
            let mut bytes = record.to_vec();
            bytes.push(b'\n');
            bytes
        };
        let handle = std::thread::spawn(move || {
            use std::io::Read;
            let mut got = vec![0u8; expected.len()];
            reader.read_exact(&mut got).unwrap();
            (got, expected)
        });
        write_complete_line_within(&mut writer, record, Duration::from_secs(5), &mut false)
            .unwrap();
        assert!(writer.is_some(), "a successful write keeps the writer");
        let (got, expected) = handle.join().unwrap();
        assert_eq!(got, expected);
        assert!(!is_nonblocking(writer.as_ref().unwrap().as_raw_fd()));
    }

    #[test]
    fn a_record_larger_than_the_pipe_is_delivered_in_full() {
        use std::io::Read;
        let (reader, writer) = pipe();
        let mut writer = Some(writer);
        let record = vec![b'a'; 300 * 1024];
        let len = record.len() + 1;
        let handle = std::thread::spawn(move || {
            let mut got = Vec::new();
            reader.take(len as u64).read_to_end(&mut got).unwrap();
            got
        });
        write_complete_line_within(&mut writer, &record, Duration::from_secs(10), &mut false)
            .unwrap();
        let got = handle.join().unwrap();
        assert_eq!(got.len(), len);
        assert_eq!(got.last(), Some(&b'\n'));
    }

    #[test]
    fn a_torn_record_is_closed_so_the_channel_survives() {
        use std::io::Read;
        let (mut reader, writer) = pipe();
        let mut writer = Some(writer);
        // Larger than the pipe, with nobody reading, so the write lands part of
        // the record and then times out: the line is torn.
        let record = vec![b'x'; 1024 * 1024];
        let mut torn = false;
        let started = Instant::now();
        let error =
            write_complete_line_within(&mut writer, &record, Duration::from_millis(100), &mut torn)
                .expect_err("a stalled pill must not block the write");
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "the wait must be bounded, took {:?}",
            started.elapsed()
        );
        assert!(
            writer.is_some(),
            "a pill that is not reading is still alive, so the channel is kept"
        );
        assert!(torn, "a record that lands part way leaves the line open");

        // The pill reads again. The next record starts with the delimiter the torn
        // line was missing, so it arrives whole and on its own line.
        let next = br#"{"type":"phase","phase":"idle","seq":2}"#;
        let handle = std::thread::spawn(move || {
            let mut bytes = Vec::new();
            reader.read_to_end(&mut bytes).unwrap();
            bytes
        });
        write_complete_line_within(&mut writer, next, Duration::from_secs(10), &mut torn).unwrap();
        assert!(!torn, "a delivered record leaves the stream framed");
        drop(writer);
        let bytes = handle.join().unwrap();
        let text = String::from_utf8_lossy(&bytes);
        let mut lines = text.split_inclusive('\n');
        let torn_line = lines.next().expect("the torn record reaches the reader");
        assert_eq!(
            torn_line.matches('\n').count(),
            1,
            "the torn record ends at the delimiter that closed it"
        );
        assert!(
            !torn_line.contains('{'),
            "the record after a torn one must not be joined onto it"
        );
        assert_eq!(
            lines.next(),
            Some(&format!("{}\n", String::from_utf8_lossy(next))[..]),
            "the record after a torn one must start on its own line"
        );
    }

    #[test]
    fn a_timeout_before_any_byte_keeps_the_writer_and_the_next_record_goes_through() {
        use std::io::Read;
        use std::os::fd::AsRawFd;
        let (mut reader, writer) = pipe();
        // Fill the pipe with nobody reading, so the next write cannot put any byte in.
        let fd = writer.as_raw_fd();
        assert_eq!(
            unsafe { libc::fcntl(fd, libc::F_SETFL, libc::O_NONBLOCK) },
            0
        );
        let filler = [b'f'; 4096];
        let mut filled = 0usize;
        loop {
            let n = unsafe { libc::write(fd, filler.as_ptr().cast(), filler.len()) };
            if n < 0 {
                break;
            }
            filled += n as usize;
        }
        assert!(filled > 0, "the pipe must take some filler first");
        assert_eq!(unsafe { libc::fcntl(fd, libc::F_SETFL, 0) }, 0);

        let mut writer = Some(writer);
        let mut torn = false;
        let record = br#"{"type":"stop"}"#;
        let error =
            write_complete_line_within(&mut writer, record, Duration::from_millis(50), &mut torn)
                .expect_err("a full pipe must time out");
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(
            writer.is_some(),
            "no byte reached the pipe, so the frame is intact and the writer is kept"
        );
        assert!(!torn, "a write that sent nothing leaves the stream framed");

        // The pill reads again: drain the filler, then the record must arrive whole.
        let mut drained = vec![0u8; filled];
        reader.read_exact(&mut drained).unwrap();
        write_complete_line_within(&mut writer, record, Duration::from_secs(1), &mut torn).unwrap();
        let mut got = vec![0u8; record.len() + 1];
        reader.read_exact(&mut got).unwrap();
        assert_eq!(&got[..record.len()], record);
        assert_eq!(got[record.len()], b'\n');
    }

    #[test]
    fn a_closed_reader_is_a_failed_write_not_a_hang() {
        let (reader, writer) = pipe();
        drop(reader);
        let mut writer = Some(writer);
        let error =
            write_complete_line_within(&mut writer, b"{}", Duration::from_secs(1), &mut false)
                .expect_err("no reader remains");
        assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
        assert!(writer.is_none());
    }

    #[test]
    fn a_missing_writer_is_a_broken_pipe() {
        let mut writer: Option<File> = None;
        let error =
            write_complete_line_within(&mut writer, b"{}", Duration::from_secs(1), &mut false)
                .expect_err("no writer");
        assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
    }
}
