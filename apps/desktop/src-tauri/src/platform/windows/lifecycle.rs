//! Windows session/resume watcher.
//!
//! `rdev::grab` installs a low-level keyboard hook that the OS tears down
//! across a sleep/wake boundary or a workstation unlock (UIPI / input desktop
//! changes). Without explicit re-registration the global dictation hotkey
//! silently dies on resume. This module owns a hidden top-level HWND that
//! subscribes to the relevant Windows notifications and reports each one to
//! [`crate::platform::resume`], which owns the recovery episode.
//!
//! # Pump design
//!
//! The HWND lives on a dedicated OS thread (not the Tauri main thread, not
//! the rdev callback thread, not a Tokio worker). It runs a classic
//! `GetMessageW` / `DispatchMessageW` loop. The Tauri `AppHandle` is
//! `Send + Sync`, so we hand a clone into the thread once at startup and report
//! signals from the message handler.
//!
//! Why a dedicated thread rather than a `RunEvent` handler or a Tokio task:
//!
//! * `RunEvent` only fires for Tauri-managed windows. The HWND we need is
//!   an invisible top-level tool window parented to the desktop —
//!   deliberately **not** a `HWND_MESSAGE` message-only window, because
//!   message-only windows do not receive broadcast messages such as
//!   `WM_POWERBROADCAST`. Tauri does not own this window either way, so
//!   it will never deliver these notifications for us.
//! * A Tokio task cannot host a `GetMessageW` loop: `GetMessageW` blocks
//!   the calling thread on a kernel message queue, and `SendMessage` from
//!   other threads (e.g. from the lock-screen SMSS) requires the HWND to
//!   have an actual thread pumping it. A worker thread is the canonical
//!   Win32 pattern for a notification window.
//!
//! # Why the watcher only reports
//!
//! A single wake can produce three of these messages within a second or two, and
//! the display setting changes for transitions that are not wakes at all. Acting
//! on each message here is how one wake used to become three teardown-and-spawn
//! cycles of the keyboard listener, and how a monitor entering DPMS became a
//! full recovery. This module is therefore a reporter: it decides what each
//! message is, and leaves deduplication, health checking and diagnostics to the
//! coordinator.

#[cfg(target_os = "windows")]
mod imp {
    use std::cell::RefCell;
    use std::sync::OnceLock;
    use std::time::Instant;

    use tauri::AppHandle;
    use windows::core::BOOL;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Console::{
        GetConsoleWindow, SetConsoleCtrlHandler, CTRL_BREAK_EVENT, CTRL_C_EVENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Power::{
        RegisterPowerSettingNotification, UnregisterPowerSettingNotification, HPOWERNOTIFY,
        POWERBROADCAST_SETTING,
    };
    use windows::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        RegisterClassW, TranslateMessage, UnregisterClassW, CS_HREDRAW, CS_OWNDC, CS_VREDRAW,
        DEVICE_NOTIFY_WINDOW_HANDLE, HWND_DESKTOP, MSG, WINDOW_EX_STYLE, WINDOW_STYLE, WNDCLASSW,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    use crate::platform::power_broadcast::{
        console_display_power, ConsoleDisplayPower, DisplayPowerTracker, DisplayTransition,
        CONSOLE_DISPLAY_STATE_DATA_LENGTH, CONSOLE_DISPLAY_STATE_GUID,
    };
    use crate::platform::resume::{note_signal, ResumeSignal};

    const WM_POWERBROADCAST: u32 = 0x0218;
    const WM_WTSSESSION_CHANGE: u32 = 0x02B1;

    const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
    const PBT_APMRESUMESUSPEND: usize = 0x0007;
    /// The resume Windows sends after a suspension it did not announce first,
    /// which is what a battery-critical suspend or an unexpected hibernation
    /// looks like. The machine came back, so the hook and the device did not.
    const PBT_APMRESUMECRITICAL: usize = 0x0006;
    /// What a registered power setting arrives as. Every message for a
    /// `RegisterPowerSettingNotification` setting is this one, so the
    /// APM constants above are never seen for the console display state.
    const PBT_POWERSETTINGCHANGE: usize = 0x8013;

    const WTS_SESSION_UNLOCK: u32 = 0x8;

    /// Built from the shared constant rather than restated, so the setting this
    /// watcher registers for and the one it answers cannot drift apart.
    const GUID_CONSOLE_DISPLAY_STATE: windows::core::GUID =
        windows::core::GUID::from_u128(CONSOLE_DISPLAY_STATE_GUID);

    const LIFECYCLE_CLASS_NAME: &str = "MausVoiceLifecycleWindow";

    /// Holds the registered power-setting notification handle so we can
    /// unregister it on shutdown. Stored as a `OnceLock<u16>` because the
    /// inner handle is a kernel pointer (`HPOWERNOTIFY`) and we only ever
    /// register one. The pointer is the `isize` representation of the
    /// `HPOWERNOTIFY`; we never dereference it.
    fn power_notify_handle() -> &'static OnceLock<usize> {
        static HANDLE: OnceLock<usize> = OnceLock::new();
        &HANDLE
    }

    fn store_power_handle(handle: HPOWERNOTIFY) {
        let _ = power_notify_handle().set(handle.0 as usize);
    }

    fn clear_power_handle() {
        if let Some(raw) = power_notify_handle().get().copied() {
            let _ = unsafe { UnregisterPowerSettingNotification(HPOWERNOTIFY(raw as isize)) };
        }
    }

    /// `Some(())` if the watcher thread is already running. The thread
    /// itself is owned by `OnceLock<JoinHandle>`-equivalent storage; we
    /// don't need the handle because the thread runs for the process
    /// lifetime (the message loop is infinite, `DestroyWindow` from a
    /// signal handler would race the pump).
    fn watcher_started() -> &'static OnceLock<()> {
        static STARTED: OnceLock<()> = OnceLock::new();
        &STARTED
    }

    // The console display state this pump has seen, for classifying
    // `PBT_POWERSETTINGCHANGE`. A `thread_local` rather than a `Mutex` because
    // only the pump thread runs `wndproc`, and a lock on the message path would
    // serialise a broadcast against nothing.
    thread_local! {
        static DISPLAY: RefCell<DisplayPowerTracker> = RefCell::new(DisplayPowerTracker::default());
    }

    unsafe extern "system" fn wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_POWERBROADCAST {
            let event = wparam.0;
            if event == PBT_APMRESUMEAUTOMATIC
                || event == PBT_APMRESUMESUSPEND
                || event == PBT_APMRESUMECRITICAL
            {
                log::info!("lifecycle: WM_POWERBROADCAST resume (event={event})");
                report(ResumeSignal::ApmResume);
            } else if event == PBT_POWERSETTINGCHANGE {
                let power = console_display_state(lparam);
                let transition =
                    DISPLAY.with(|display| display.borrow_mut().observe(power, Instant::now()));
                if transition == DisplayTransition::Woke {
                    log::info!(
                        "lifecycle: console display returned to on after being off; treating it as a wake"
                    );
                    report(ResumeSignal::DisplayOn);
                }
            }
            return LRESULT(0);
        }
        if msg == WM_WTSSESSION_CHANGE {
            let event = wparam.0 as u32;
            if event == WTS_SESSION_UNLOCK {
                log::info!("lifecycle: WM_WTSSESSION_CHANGE unlock");
                report(ResumeSignal::SessionUnlock);
            }
            return LRESULT(0);
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    /// What a `PBT_POWERSETTINGCHANGE` reports, without deciding whether it is a
    /// wake.
    ///
    /// The payload is borrowed as a `POWERBROADCAST_SETTING`, whose `Data`
    /// tail is only `DataLength` bytes long, so the message guarantees
    /// `offset_of!(Data) + DataLength` bytes and nothing more. A `DataLength`
    /// of 0 means 20 of that struct's 24 bytes exist, and forming a
    /// `&POWERBROADCAST_SETTING` asserts all 24 are readable and that the
    /// address carries the struct's alignment. So each field is read from the
    /// raw pointer with `read_unaligned` instead, and the `Data` byte is
    /// touched only after the length says it is there.
    ///
    /// The decision itself — the GUID check, the length check, and what the
    /// byte means — lives in [`crate::platform::power_broadcast`], which
    /// compiles and is unit-tested on every platform. Only the unaligned reads
    /// stay here, because only this module knows the message is truncated.
    fn console_display_state(lparam: LPARAM) -> ConsoleDisplayPower {
        if lparam.0 == 0 {
            return ConsoleDisplayPower::NoData;
        }
        let base = lparam.0 as *const u8;
        let setting: [u8; 16] = unsafe { std::ptr::read_unaligned(base.cast()) };
        let data_length: u32 = unsafe {
            std::ptr::read_unaligned(
                base.add(std::mem::offset_of!(POWERBROADCAST_SETTING, DataLength))
                    .cast::<u32>(),
            )
        };
        // `Data` is a `[u8; 1]`, so read the byte rather than casting to a
        // `*const u32`: the array is only byte-aligned and the value is small.
        // Read only once the length says it is there; the message guarantees
        // nothing past it.
        let data = if data_length == CONSOLE_DISPLAY_STATE_DATA_LENGTH {
            Some(unsafe { *base.add(std::mem::offset_of!(POWERBROADCAST_SETTING, Data)) })
        } else {
            None
        };
        console_display_power(&setting, data_length, data)
    }

    /// Hands one wake signal to the recovery coordinator.
    ///
    /// The coordinator owns deduplication and the recovery steps, so this can be
    /// called once per message without a second full recovery per wake.
    fn report(signal: ResumeSignal) {
        #[cfg(test)]
        tests::record_reported(signal);
        if let Some(handle) = current_app_handle().get() {
            note_signal(handle, signal);
        }
    }

    fn current_app_handle() -> &'static OnceLock<AppHandle<tauri::Wry>> {
        static HANDLE: OnceLock<AppHandle<tauri::Wry>> = OnceLock::new();
        &HANDLE
    }

    /// Spawn the message-pump thread. Idempotent: a second call is a
    /// no-op (the `OnceLock` on `watcher_started` short-circuits).
    ///
    /// `app` is cloned into the thread and used to report three signals, which
    /// are not all resumes:
    ///
    /// * an APM resume (`PBT_APMRESUMEAUTOMATIC`, `PBT_APMRESUMESUSPEND` or
    ///   `PBT_APMRESUMECRITICAL`),
    /// * a session unlock (`WTS_SESSION_UNLOCK`),
    /// * the registered console-display setting returning to on after being off.
    ///
    /// The third is a fallback for the machines that report a sleep/wake
    /// *only* as the display coming back. It requires an observed display-off
    /// first, so a redundant "still on" cannot start a recovery, and an off
    /// shorter than [`crate::platform::power_broadcast::MIN_DISPLAY_OFF`] is a
    /// monitor blink rather than a wake. A machine that reports both an APM
    /// resume and the display-on change reports both, and
    /// [`crate::platform::resume`] folds them into one episode.
    ///
    /// The thread runs the hidden window's pump for the lifetime of the
    /// process.
    pub fn start_watcher(app: &tauri::AppHandle<tauri::Wry>) {
        if watcher_started().set(()).is_err() {
            return;
        }
        let _ = current_app_handle().set(app.clone());

        std::thread::Builder::new()
            .name("mausvoice-lifecycle".to_string())
            .spawn(worker_thread)
            .expect("spawn mausvoice-lifecycle thread");
    }

    fn worker_thread() {
        // Avoid an OS-generated console window popping up on the message
        // thread (e.g. if a panic prints to stderr in a debug build).
        // Best-effort: if no console exists, the call is a no-op.
        unsafe {
            let console = GetConsoleWindow();
            if console.0.is_null() {
                let handler: unsafe extern "system" fn(u32) -> BOOL = console_ctrl_handler;
                let _ = SetConsoleCtrlHandler(Some(handler), true);
            }
        }

        let class_name_w: Vec<u16> = LIFECYCLE_CLASS_NAME
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();

        let class_name = PCWSTR(class_name_w.as_ptr());

        let window_name_w: Vec<u16> = "mausVoice Lifecycle"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let window_name = PCWSTR(window_name_w.as_ptr());

        let wc = unsafe {
            WNDCLASSW {
                style: CS_OWNDC | CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(wndproc),
                hInstance: HINSTANCE(GetModuleHandleW(None).unwrap_or_default().0),
                lpszClassName: class_name,
                ..Default::default()
            }
        };

        let atom = unsafe { RegisterClassW(&wc) };
        if atom == 0 {
            log::error!("lifecycle: RegisterClassW failed");
            return;
        }

        let hwnd = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0),
                class_name,
                window_name,
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_DESKTOP),
                None,
                None,
                None,
            )
        };
        let hwnd = match hwnd {
            Ok(h) => h,
            Err(err) => {
                log::error!("lifecycle: CreateWindowExW failed: {err}");
                // Class is registered but no window exists. Without this
                // call the registration would leak for the lifetime of
                // the process; OnceLock then prevents a retry from
                // re-arming the watcher.
                let _ = unsafe { UnregisterClassW(class_name, None) };
                return;
            }
        };

        match unsafe {
            RegisterPowerSettingNotification(
                HANDLE(hwnd.0),
                &GUID_CONSOLE_DISPLAY_STATE,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            )
        } {
            Ok(handle) => store_power_handle(handle),
            Err(err) => log::error!("lifecycle: RegisterPowerSettingNotification failed: {err}"),
        }

        if let Err(err) = unsafe { WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) } {
            log::error!("lifecycle: WTSRegisterSessionNotification failed: {err}");
        }

        log::info!("lifecycle: lifecycle HWND registered, entering pump");

        let mut msg = MSG::default();
        loop {
            let r = unsafe { GetMessageW(&mut msg, Some(hwnd), 0, 0) };
            // r == 0 => WM_QUIT; r < 0 => error.
            if r.0 <= 0 {
                break;
            }
            unsafe {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }

        clear_power_handle();
        let _ = unsafe { WTSUnRegisterSessionNotification(hwnd) };
        let _ = unsafe { DestroyWindow(hwnd) };
        let _ = unsafe { UnregisterClassW(class_name, None) };
        log::info!("lifecycle: pump exiting");
    }

    /// Best-effort console control handler so a Ctrl-C in a debug build
    /// does not kill the message pump before the rest of the app gets a
    /// chance to clean up. Returning `BOOL(1)` tells the OS "I handled it,
    /// do not terminate the process".
    unsafe extern "system" fn console_ctrl_handler(event: u32) -> BOOL {
        if event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT {
            return BOOL(1);
        }
        BOOL(0)
    }

    #[cfg(test)]
    mod tests {
        use super::{
            console_display_state, DisplayPowerTracker, DISPLAY, GUID_CONSOLE_DISPLAY_STATE,
            PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMECRITICAL, PBT_APMRESUMESUSPEND,
            PBT_POWERSETTINGCHANGE, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK,
        };
        use crate::platform::power_broadcast::{
            console_display_state_guid_bytes, ConsoleDisplayPower, CONSOLE_DISPLAY_ON,
            MIN_DISPLAY_OFF,
        };
        use crate::platform::resume::test_support::all_ok;
        use crate::platform::resume::{
            run_episode, Admission, EpisodeStatus, EpisodeTracker, ResumeSignal,
        };
        use std::cell::RefCell;
        use std::time::{Duration, Instant};
        use windows::core::{GUID, PCWSTR};
        use windows::Win32::Foundation::{HANDLE, HINSTANCE, HWND, LPARAM, WPARAM};
        use windows::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows::Win32::System::Power::{
            RegisterPowerSettingNotification, UnregisterPowerSettingNotification,
            POWERBROADCAST_SETTING,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, RegisterClassW, SendMessageW, UnregisterClassW,
            HWND_DESKTOP, WINDOW_EX_STYLE, WINDOW_STYLE, WNDCLASSW, WS_EX_NOACTIVATE,
            WS_EX_TOOLWINDOW,
        };

        thread_local! {
            static REPORTED: RefCell<Vec<ResumeSignal>> = const { RefCell::new(Vec::new()) };
        }

        pub(super) fn record_reported(signal: ResumeSignal) {
            REPORTED.with(|reported| reported.borrow_mut().push(signal));
        }

        fn take_reported() -> Vec<ResumeSignal> {
            REPORTED.with(|reported| std::mem::take(&mut *reported.borrow_mut()))
        }

        const OTHER_SETTING: GUID = GUID::from_u128(0x00000000_0000_0000_0000_000000000000);

        fn lparam_of(setting: &POWERBROADCAST_SETTING) -> LPARAM {
            LPARAM(setting as *const POWERBROADCAST_SETTING as isize)
        }

        #[test]
        fn the_display_coming_back_on_is_read_as_on() {
            let setting = POWERBROADCAST_SETTING {
                PowerSetting: GUID_CONSOLE_DISPLAY_STATE,
                DataLength: std::mem::size_of::<u32>() as u32,
                Data: [CONSOLE_DISPLAY_ON as u8],
            };
            assert_eq!(
                console_display_state(lparam_of(&setting)),
                ConsoleDisplayPower::On,
            );
        }

        #[test]
        fn the_display_going_off_is_read_as_off() {
            let setting = POWERBROADCAST_SETTING {
                PowerSetting: GUID_CONSOLE_DISPLAY_STATE,
                DataLength: std::mem::size_of::<u32>() as u32,
                Data: [0],
            };
            assert_eq!(
                console_display_state(lparam_of(&setting)),
                ConsoleDisplayPower::Off,
            );
        }

        /// The reported length is what says how much data follows the fixed
        /// header, so a length that is not the one this watcher registered
        /// for is not a value it may read.
        #[test]
        fn a_zero_or_unexpected_data_length_carries_no_data() {
            for data_length in [0u32, 1, 2, 3, 5, 8] {
                let setting = POWERBROADCAST_SETTING {
                    PowerSetting: GUID_CONSOLE_DISPLAY_STATE,
                    DataLength: data_length,
                    Data: [CONSOLE_DISPLAY_ON as u8],
                };
                assert_eq!(
                    console_display_state(lparam_of(&setting)),
                    ConsoleDisplayPower::NoData,
                    "DataLength {data_length} is not the registered setting's width"
                );
            }
        }

        /// A message for a different registered setting carries the same
        /// header shape, and answering it with this setting's answer is how a
        /// resume gets emitted for an event that was never one.
        #[test]
        fn another_registered_setting_is_not_answered() {
            let setting = POWERBROADCAST_SETTING {
                PowerSetting: OTHER_SETTING,
                DataLength: std::mem::size_of::<u32>() as u32,
                Data: [CONSOLE_DISPLAY_ON as u8],
            };
            assert_eq!(
                console_display_state(lparam_of(&setting)),
                ConsoleDisplayPower::OtherSetting,
            );
        }

        #[test]
        fn a_null_pointer_carries_no_data() {
            assert_eq!(
                console_display_state(LPARAM(0)),
                ConsoleDisplayPower::NoData,
            );
        }

        fn payload(data: u8, declared_length: u32) -> Vec<u8> {
            let data_at = std::mem::offset_of!(POWERBROADCAST_SETTING, Data);
            let length_at = std::mem::offset_of!(POWERBROADCAST_SETTING, DataLength);
            let mut raw = vec![0u8; data_at + 1];
            raw[..16].copy_from_slice(&console_display_state_guid_bytes());
            raw[length_at..length_at + 4].copy_from_slice(&declared_length.to_ne_bytes());
            raw[data_at] = data;
            raw
        }

        /// A real window on the same class the watcher registers, so a message
        /// travels the path the OS uses rather than a direct call to the handler.
        struct TestWindow {
            class: Vec<u16>,
            hwnd: HWND,
        }

        impl TestWindow {
            fn create(class_name: &str) -> Self {
                let class: Vec<u16> = class_name
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(super::wndproc),
                    hInstance: HINSTANCE(unsafe { GetModuleHandleW(None).unwrap_or_default().0 }),
                    lpszClassName: PCWSTR(class.as_ptr()),
                    ..Default::default()
                };
                assert_ne!(unsafe { RegisterClassW(&wc) }, 0, "RegisterClassW failed");
                let name: Vec<u16> = "mausVoice lifecycle test"
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();
                let hwnd = unsafe {
                    CreateWindowExW(
                        WINDOW_EX_STYLE(WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0),
                        PCWSTR(class.as_ptr()),
                        PCWSTR(name.as_ptr()),
                        WINDOW_STYLE(0),
                        0,
                        0,
                        0,
                        0,
                        Some(HWND_DESKTOP),
                        None,
                        None,
                        None,
                    )
                }
                .expect("CreateWindowExW failed");
                Self { class, hwnd }
            }
        }

        impl Drop for TestWindow {
            fn drop(&mut self) {
                unsafe {
                    let _ = DestroyWindow(self.hwnd);
                    let _ = UnregisterClassW(PCWSTR(self.class.as_ptr()), None);
                }
            }
        }

        /// The payload arrives as bytes: unaligned, and only `DataLength` bytes
        /// long. Reading it through a `&POWERBROADCAST_SETTING` asserts an
        /// alignment and a total size the message does not promise.
        #[test]
        fn the_payload_is_read_from_unaligned_bytes() {
            for (data, expected) in [
                (0u8, ConsoleDisplayPower::Off),
                (CONSOLE_DISPLAY_ON as u8, ConsoleDisplayPower::On),
            ] {
                let payload = payload(data, std::mem::size_of::<u32>() as u32);
                let mut shifted = vec![0u8; payload.len() + 1];
                shifted[1..].copy_from_slice(&payload);
                let unaligned = &shifted[1..];
                assert_eq!(
                    console_display_state(LPARAM(unaligned.as_ptr() as isize)),
                    expected,
                );
            }
        }

        /// A message that declares no data has a header and nothing after it, so
        /// the byte past the declared length must never be read.
        #[test]
        fn a_message_that_declares_no_data_is_not_read_past_its_header() {
            let payload = payload(CONSOLE_DISPLAY_ON as u8, 0);
            let header_only = &payload[..std::mem::offset_of!(POWERBROADCAST_SETTING, Data)];
            assert_eq!(
                console_display_state(LPARAM(header_only.as_ptr() as isize)),
                ConsoleDisplayPower::NoData,
            );
        }

        /// The two subscriptions the pump arms, armed on the OS. A GUID the power
        /// manager rejects, or a device-notify flag that does not match the
        /// handle, leaves the watcher subscribed to nothing with only a log line
        /// to say so, and no message would ever arrive to reveal it.
        #[test]
        fn the_window_arms_the_display_subscription() {
            let window = TestWindow::create("MausVoiceLifecycleTestSubscribe");
            let handle = unsafe {
                RegisterPowerSettingNotification(
                    HANDLE(window.hwnd.0),
                    &GUID_CONSOLE_DISPLAY_STATE,
                    super::DEVICE_NOTIFY_WINDOW_HANDLE,
                )
            }
            .expect("the power manager rejected the console display subscription");
            assert_ne!(handle.0, 0, "registration returned an empty handle");
            assert!(
                unsafe { UnregisterPowerSettingNotification(handle) }.is_ok(),
                "the handle could not be released, so the watcher would leak its subscription"
            );
        }

        /// Every power event the pump handles, delivered through a real window:
        /// the OS routes the message to the handler, and the handler reports the
        /// signal the coordinator acts on. What a real suspend adds on top is the
        /// OS sending these messages, which no test can produce.
        #[test]
        fn the_pump_reports_each_power_event_it_receives() {
            let window = TestWindow::create("MausVoiceLifecycleTestPump");
            take_reported();

            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_POWERBROADCAST,
                    Some(WPARAM(PBT_APMRESUMEAUTOMATIC)),
                    None,
                );
            }
            assert_eq!(
                take_reported(),
                vec![ResumeSignal::ApmResume],
                "an APM resume did not reach the coordinator",
            );

            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_WTSSESSION_CHANGE,
                    Some(WPARAM(WTS_SESSION_UNLOCK as usize)),
                    None,
                );
            }
            assert_eq!(
                take_reported(),
                vec![ResumeSignal::SessionUnlock],
                "an unlock did not reach the coordinator",
            );
        }

        const WTS_SESSION_LOCK: u32 = 0x7;

        /// Windows sends both resume events for a wake a person or a device
        /// caused, `AUTOMATIC` and then `SUSPEND`. The coordinator collapses the
        /// pair into one episode, so both have to arrive and in that order.
        #[test]
        fn a_user_initiated_wake_reports_automatic_then_suspend() {
            let window = TestWindow::create("MausVoiceLifecycleTestResumePair");
            take_reported();

            for event in [PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND] {
                unsafe {
                    SendMessageW(window.hwnd, WM_POWERBROADCAST, Some(WPARAM(event)), None);
                }
            }

            assert_eq!(
                take_reported(),
                vec![ResumeSignal::ApmResume, ResumeSignal::ApmResume],
                "a wake that sends both resume events did not report both",
            );
        }

        /// The event a machine coming back from hibernation, or from a
        /// battery-critical shutdown, reports.
        #[test]
        fn a_critical_resume_is_reported() {
            let window = TestWindow::create("MausVoiceLifecycleTestCritical");
            take_reported();

            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_POWERBROADCAST,
                    Some(WPARAM(PBT_APMRESUMECRITICAL)),
                    None,
                );
            }

            assert_eq!(take_reported(), vec![ResumeSignal::ApmResume]);
        }

        /// Ten wakes in a row report ten signals. A pump that remembered the
        /// first wake, or one that coalesced repeats, would hide every wake after
        /// it, and a machine is suspended many times in a working day.
        #[test]
        fn every_wake_of_ten_is_reported() {
            let window = TestWindow::create("MausVoiceLifecycleTestRepeats");
            take_reported();

            for _ in 0..10 {
                unsafe {
                    SendMessageW(
                        window.hwnd,
                        WM_POWERBROADCAST,
                        Some(WPARAM(PBT_APMRESUMEAUTOMATIC)),
                        None,
                    );
                }
            }

            assert_eq!(take_reported().len(), 10, "a repeated wake was dropped");
        }

        /// A lock is not a resume. Restoring the session is what the recovery
        /// hangs off, and it reports once.
        #[test]
        fn a_lock_is_not_a_resume_and_its_unlock_is() {
            let window = TestWindow::create("MausVoiceLifecycleTestLock");
            take_reported();

            for event in [WTS_SESSION_LOCK, WTS_SESSION_UNLOCK] {
                unsafe {
                    SendMessageW(
                        window.hwnd,
                        WM_WTSSESSION_CHANGE,
                        Some(WPARAM(event as usize)),
                        None,
                    );
                }
            }

            assert_eq!(take_reported(), vec![ResumeSignal::SessionUnlock]);
        }

        /// The second display cycle has to report its own wake, so the tracker
        /// starts its off window from the new off rather than the first one.
        #[test]
        fn each_display_cycle_reports_its_own_wake() {
            let window = TestWindow::create("MausVoiceLifecycleTestTwoWakes");
            take_reported();
            DISPLAY.with(|display| *display.borrow_mut() = DisplayPowerTracker::default());
            let length = std::mem::size_of::<u32>() as u32;

            for cycle in 0..2 {
                let off = payload(0, length);
                unsafe {
                    SendMessageW(
                        window.hwnd,
                        WM_POWERBROADCAST,
                        Some(WPARAM(PBT_POWERSETTINGCHANGE)),
                        Some(LPARAM(off.as_ptr() as isize)),
                    );
                }
                assert!(
                    take_reported().is_empty(),
                    "cycle {cycle}: the display going off was reported as a wake",
                );

                std::thread::sleep(MIN_DISPLAY_OFF + Duration::from_millis(50));

                let on = payload(CONSOLE_DISPLAY_ON as u8, length);
                unsafe {
                    SendMessageW(
                        window.hwnd,
                        WM_POWERBROADCAST,
                        Some(WPARAM(PBT_POWERSETTINGCHANGE)),
                        Some(LPARAM(on.as_ptr() as isize)),
                    );
                }
                assert_eq!(
                    take_reported(),
                    vec![ResumeSignal::DisplayOn],
                    "cycle {cycle}: a display that was off for longer than the minimum did not report a wake",
                );
            }
        }

        /// A setting change with no payload is not a display report, and reading
        /// one would be a dereference of a null pointer.
        #[test]
        fn a_setting_change_with_no_payload_is_ignored() {
            let window = TestWindow::create("MausVoiceLifecycleTestNoPayload");
            take_reported();
            DISPLAY.with(|display| *display.borrow_mut() = DisplayPowerTracker::default());

            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_POWERBROADCAST,
                    Some(WPARAM(PBT_POWERSETTINGCHANGE)),
                    None,
                );
            }

            assert!(
                take_reported().is_empty(),
                "a setting change with no payload produced a wake",
            );
        }

        #[test]
        fn a_display_that_comes_back_after_an_off_is_a_wake_signal() {
            let window = TestWindow::create("MausVoiceLifecycleTestWake");
            take_reported();
            DISPLAY.with(|display| *display.borrow_mut() = DisplayPowerTracker::default());

            let off = payload(0, std::mem::size_of::<u32>() as u32);
            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_POWERBROADCAST,
                    Some(WPARAM(PBT_POWERSETTINGCHANGE)),
                    Some(LPARAM(off.as_ptr() as isize)),
                );
            }
            assert!(
                take_reported().is_empty(),
                "the display going off is not a wake",
            );

            std::thread::sleep(MIN_DISPLAY_OFF + Duration::from_millis(50));

            let on = payload(CONSOLE_DISPLAY_ON as u8, std::mem::size_of::<u32>() as u32);
            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_POWERBROADCAST,
                    Some(WPARAM(PBT_POWERSETTINGCHANGE)),
                    Some(LPARAM(on.as_ptr() as isize)),
                );
            }
            assert_eq!(
                take_reported(),
                vec![ResumeSignal::DisplayOn],
                "a display that was off for longer than the minimum did not report a wake",
            );
        }

        /// A display blink is not a wake, and a redundant "still on" is not one
        /// either. Both used to start a full recovery per message.
        #[test]
        fn a_display_that_blinks_is_not_a_wake_signal() {
            let window = TestWindow::create("MausVoiceLifecycleTestBlink");
            take_reported();
            DISPLAY.with(|display| *display.borrow_mut() = DisplayPowerTracker::default());

            for data in [0u8, CONSOLE_DISPLAY_ON as u8] {
                let payload = payload(data, std::mem::size_of::<u32>() as u32);
                unsafe {
                    SendMessageW(
                        window.hwnd,
                        WM_POWERBROADCAST,
                        Some(WPARAM(PBT_POWERSETTINGCHANGE)),
                        Some(LPARAM(payload.as_ptr() as isize)),
                    );
                }
            }
            assert!(take_reported().is_empty(), "a blink produced a wake signal",);
        }

        /// The whole chain, not just its two ends: a wake arrives as the three
        /// messages Windows sends, the real handler reports them, and the real
        /// coordinator folds them into one episode whose steps run in the fixed
        /// order. Only the three subsystems are fakes, because proving a hook, a
        /// capture stream and a pill process needs the machine that suspended.
        #[test]
        fn a_wake_from_the_pump_becomes_one_episode() {
            let window = TestWindow::create("MausVoiceLifecycleTestEpisode");
            take_reported();
            DISPLAY.with(|display| *display.borrow_mut() = DisplayPowerTracker::default());

            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_POWERBROADCAST,
                    Some(WPARAM(PBT_APMRESUMEAUTOMATIC)),
                    None,
                );
            }

            let off = payload(0, std::mem::size_of::<u32>() as u32);
            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_POWERBROADCAST,
                    Some(WPARAM(PBT_POWERSETTINGCHANGE)),
                    Some(LPARAM(off.as_ptr() as isize)),
                );
            }
            std::thread::sleep(MIN_DISPLAY_OFF + Duration::from_millis(50));
            let on = payload(CONSOLE_DISPLAY_ON as u8, std::mem::size_of::<u32>() as u32);
            unsafe {
                SendMessageW(
                    window.hwnd,
                    WM_POWERBROADCAST,
                    Some(WPARAM(PBT_POWERSETTINGCHANGE)),
                    Some(LPARAM(on.as_ptr() as isize)),
                );
                SendMessageW(
                    window.hwnd,
                    WM_WTSSESSION_CHANGE,
                    Some(WPARAM(WTS_SESSION_UNLOCK as usize)),
                    None,
                );
            }

            let signals = take_reported();
            assert_eq!(
                signals,
                vec![
                    ResumeSignal::ApmResume,
                    ResumeSignal::DisplayOn,
                    ResumeSignal::SessionUnlock
                ],
                "the wake did not reach the coordinator as the three signals it is",
            );

            // One instant, because the OS sends these within one wake and the
            // worker dequeues them inside the coalescing window.
            let arrived = Instant::now();
            let mut tracker = EpisodeTracker::default();
            let mut started: Vec<(u64, Vec<ResumeSignal>)> = Vec::new();
            for signal in &signals {
                match tracker.admit(*signal, arrived) {
                    Admission::Start(episode) => started.push((episode, vec![*signal])),
                    Admission::Coalesce => started
                        .last_mut()
                        .expect("a coalesced signal belongs to an episode")
                        .1
                        .push(*signal),
                }
            }
            assert_eq!(
                started.len(),
                1,
                "one wake started {} episodes",
                started.len()
            );

            let (episode, admitted) = &started[0];
            let effects = all_ok();
            let report = run_episode(&effects, *episode, admitted);
            assert_eq!(
                effects.recorded(),
                vec!["keyboard", "audio", "pill"],
                "the episode did not run the subsystems in the fixed order",
            );
            assert_eq!(report.status(), EpisodeStatus::Recovered);
            assert_eq!(report.signals, signals);
        }
    }
}

#[cfg(target_os = "windows")]
pub use imp::start_watcher;

/// Stub for non-Windows targets so callers can invoke this unconditionally
/// from platform-agnostic setup code.
#[cfg(not(target_os = "windows"))]
pub fn start_watcher(_app: &tauri::AppHandle<tauri::Wry>) {}
