//! Asks the thread that owns a window whether it is still pumping messages.
//!
//! This is the only cross-thread evidence available on the Tauri 2.13 stack.
//! tao 0.38 queues a user event before it posts the wake-up and no longer
//! reports a failed post, so a stalled event loop leaves `run_on_main_thread`
//! returning `Ok` while the work never runs. `SendMessageTimeoutW` with
//! `WM_NULL` changes nothing on the window (the message is documented as
//! having no effect) and is answered by the owning thread only while that
//! thread retrieves messages.

use std::ffi::c_void;
use std::time::Duration;

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    IsWindow, SendMessageTimeoutW, SMTO_ABORTIFHUNG, SMTO_BLOCK, WM_NULL,
};

use crate::system::dispatch_health::Pump;

/// Probes the thread that owns the window at `address`, which is an `HWND`
/// carried as a number because the handle is not `Send`.
pub(crate) fn probe_address(address: usize, timeout: Duration) -> Pump {
    probe_window(HWND(address as *mut c_void), timeout)
}

/// Probes the thread that owns `hwnd`, waiting at most `timeout` for it.
pub(crate) fn probe_window(hwnd: HWND, timeout: Duration) -> Pump {
    if !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
        return Pump::TargetGone;
    }
    // The API takes milliseconds in a `u32`, so a longer wait is clamped
    // rather than truncated into an instant timeout.
    let timeout_ms = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX);
    let mut result = 0usize;
    let answered = unsafe {
        SendMessageTimeoutW(
            hwnd,
            WM_NULL,
            WPARAM(0),
            LPARAM(0),
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            timeout_ms,
            Some(&mut result),
        )
    };
    if answered.0 == 0 {
        Pump::NotPumping
    } else {
        Pump::Pumping
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::sync::Arc;
    use std::thread;
    use std::time::Instant;

    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, DispatchMessageW, PeekMessageW, TranslateMessage,
        HWND_MESSAGE, MSG, PM_REMOVE, WINDOW_EX_STYLE, WINDOW_STYLE,
    };

    const PROBE_TIMEOUT: Duration = Duration::from_millis(500);

    /// A real message-only window on its own thread, with a switch for whether
    /// that thread retrieves messages. The probe has to tell those two states
    /// apart, and only a live Win32 window can show that it does. A system class
    /// avoids registering one, and `HWND_MESSAGE` keeps the window off the
    /// desktop, so the test needs no interactive session.
    struct TestWindow {
        hwnd: HWND,
        pumping: Arc<AtomicBool>,
        idle: Arc<AtomicBool>,
        stop: Sender<()>,
        thread: Option<thread::JoinHandle<()>>,
    }

    impl TestWindow {
        fn open() -> Self {
            let (ready, raw) = mpsc::channel();
            let (stop, stopped) = mpsc::channel();
            let pumping = Arc::new(AtomicBool::new(true));
            let idle = Arc::new(AtomicBool::new(false));
            let thread_pumping = Arc::clone(&pumping);
            let thread_idle = Arc::clone(&idle);
            let thread = thread::spawn(move || {
                run_window_thread(thread_pumping, thread_idle, ready, stopped)
            });
            // `HWND` wraps a raw pointer and is not `Send`, so the handle crosses
            // the channel as its address and is rebuilt on this side.
            let raw = raw
                .recv_timeout(Duration::from_secs(10))
                .expect("the window thread must report its handle");
            Self {
                hwnd: HWND(raw as *mut c_void),
                pumping,
                idle,
                stop,
                thread: Some(thread),
            }
        }

        /// Switches the thread, and on a stop waits until it has left the
        /// drain loop. A stored flag alone would let a drain already in flight
        /// answer the next probe, which is the state this test must rule out.
        fn set_pumping(&self, pumping: bool) {
            self.idle.store(false, Ordering::SeqCst);
            self.pumping.store(pumping, Ordering::SeqCst);
            if pumping {
                return;
            }
            let deadline = Instant::now() + Duration::from_secs(10);
            while !self.idle.load(Ordering::SeqCst) {
                assert!(
                    Instant::now() < deadline,
                    "the window thread must stop draining messages"
                );
                thread::sleep(Duration::from_millis(2));
            }
        }

        fn close(mut self) {
            let _ = self.stop.send(());
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    fn run_window_thread(
        pumping: Arc<AtomicBool>,
        idle: Arc<AtomicBool>,
        ready: Sender<usize>,
        stop: Receiver<()>,
    ) {
        let created = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("mausVoice dispatch probe"),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                None,
                None,
            )
        };
        let Ok(hwnd) = created else {
            let _ = ready.send(0);
            return;
        };
        let _ = ready.send(hwnd.0 as usize);

        let mut message = MSG::default();
        loop {
            if stop.try_recv().is_ok() {
                break;
            }
            if pumping.load(Ordering::SeqCst) {
                while unsafe { PeekMessageW(&mut message, None, 0, 0, PM_REMOVE) }.as_bool() {
                    unsafe {
                        let _ = TranslateMessage(&message);
                        DispatchMessageW(&message);
                    }
                }
            } else {
                idle.store(true, Ordering::SeqCst);
            }
            thread::sleep(Duration::from_millis(5));
        }
        unsafe {
            let _ = DestroyWindow(hwnd);
        }
    }

    #[test]
    fn a_pumping_thread_answers_the_probe() {
        let window = TestWindow::open();
        assert_eq!(probe_window(window.hwnd, PROBE_TIMEOUT), Pump::Pumping);
        window.close();
    }

    #[test]
    fn a_thread_that_stopped_pumping_does_not_answer() {
        let window = TestWindow::open();
        window.set_pumping(false);
        assert_eq!(
            probe_window(window.hwnd, PROBE_TIMEOUT),
            Pump::NotPumping,
            "a thread that no longer retrieves messages must not look alive"
        );
        window.set_pumping(true);
        assert_eq!(
            probe_window(window.hwnd, PROBE_TIMEOUT),
            Pump::Pumping,
            "the same thread must answer again once it pumps"
        );
        window.close();
    }

    #[test]
    fn a_destroyed_window_is_reported_as_gone() {
        let window = TestWindow::open();
        let hwnd = window.hwnd;
        window.close();
        assert_eq!(probe_window(hwnd, PROBE_TIMEOUT), Pump::TargetGone);
    }
}
