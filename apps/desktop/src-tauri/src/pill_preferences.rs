//! The pill's boundary and loading-indicator choices, kept for a pill that has
//! not started yet.
//!
//! The frontend pushes these once on mount. A pill that comes up after that push
//! would keep its defaults until the user changed the setting again, so every
//! pill start replays the last values the app asked for. Remembering a value does
//! not need a pill to be running, which is also why a change made with no pill
//! is a success: the value is applied when the pill starts.

use std::sync::Mutex;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PillPreferences {
    pub boundary_deformation: Option<bool>,
    pub loading_indicator: Option<String>,
}

impl PillPreferences {
    pub fn remember_boundary_deformation(&mut self, enabled: bool) {
        self.boundary_deformation = Some(enabled);
    }

    pub fn remember_loading_indicator(&mut self, style: &str) {
        self.loading_indicator = Some(style.to_string());
    }

    /// The pill's messages for the remembered choices, in the order they are sent.
    pub fn replay_messages(&self) -> Vec<String> {
        let mut messages = Vec::with_capacity(2);
        if let Some(enabled) = self.boundary_deformation {
            messages.push(boundary_deformation_message(enabled));
        }
        if let Some(style) = &self.loading_indicator {
            messages.push(loading_indicator_message(style));
        }
        messages
    }
}

/// The wire message for the boundary preference. Shared by every pill transport.
pub fn boundary_deformation_message(enabled: bool) -> String {
    serde_json::json!({ "type": "boundary_deformation", "enabled": enabled }).to_string()
}

/// The wire message for the loading-indicator style. Shared by every pill transport.
pub fn loading_indicator_message(style: &str) -> String {
    serde_json::json!({ "type": "loading_indicator", "style": style }).to_string()
}

static LAST_REQUESTED: Mutex<PillPreferences> = Mutex::new(PillPreferences {
    boundary_deformation: None,
    loading_indicator: None,
});

fn with_last_requested<T>(f: impl FnOnce(&mut PillPreferences) -> T) -> T {
    // A poisoned lock still holds the last values written, which are plain data.
    match LAST_REQUESTED.lock() {
        Ok(mut guard) => f(&mut guard),
        Err(poisoned) => f(&mut poisoned.into_inner()),
    }
}

pub fn remember_boundary_deformation(enabled: bool) {
    with_last_requested(|prefs| prefs.remember_boundary_deformation(enabled));
}

pub fn remember_loading_indicator(style: &str) {
    with_last_requested(|prefs| prefs.remember_loading_indicator(style));
}

/// A copy of the remembered choices, for a pill that is starting now.
pub fn snapshot() -> PillPreferences {
    with_last_requested(|prefs| prefs.clone())
}

static DELIVERY: Mutex<()> = Mutex::new(());

/// Runs one choice's remember-and-send, or one pill start's snapshot-and-replay, with
/// nothing else in between. Without this a choice can be remembered after a starting
/// pill took its snapshot but be sent before the replay's older value, leaving the pill
/// on the older value while the app holds the newer one.
pub fn with_delivery<T>(f: impl FnOnce() -> T) -> T {
    let _guard = match DELIVERY.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    f()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_waits_for_a_delivery_already_in_progress() {
        use std::sync::mpsc;
        use std::time::Duration;
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            with_delivery(|| {
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
            })
        });
        entered_rx.recv().unwrap();
        let (done_tx, done_rx) = mpsc::channel();
        std::thread::spawn(move || with_delivery(|| done_tx.send(()).unwrap()));
        assert!(
            done_rx.recv_timeout(Duration::from_millis(150)).is_err(),
            "a second delivery ran while the first was still in progress"
        );
        release_tx.send(()).unwrap();
        done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("the second delivery runs once the first returns");
    }

    #[test]
    fn nothing_is_replayed_until_the_app_has_asked_for_a_choice() {
        assert!(PillPreferences::default().replay_messages().is_empty());
    }

    #[test]
    fn a_pill_that_starts_late_receives_the_latest_boundary_choice() {
        let mut prefs = PillPreferences::default();
        prefs.remember_boundary_deformation(false);
        prefs.remember_boundary_deformation(true);
        assert_eq!(
            prefs.replay_messages(),
            vec![r#"{"enabled":true,"type":"boundary_deformation"}"#.to_string()]
        );
    }

    #[test]
    fn both_choices_replay_boundary_first_with_their_wire_shape() {
        let mut prefs = PillPreferences::default();
        prefs.remember_loading_indicator("circular-only");
        prefs.remember_boundary_deformation(false);
        assert_eq!(
            prefs.replay_messages(),
            vec![
                r#"{"enabled":false,"type":"boundary_deformation"}"#.to_string(),
                r#"{"style":"circular-only","type":"loading_indicator"}"#.to_string(),
            ]
        );
    }

    #[test]
    fn the_wire_messages_match_what_the_pill_reads() {
        // The pill matches on `type` and reads the value under the same key.
        assert_eq!(
            boundary_deformation_message(true),
            r#"{"enabled":true,"type":"boundary_deformation"}"#
        );
        assert_eq!(
            loading_indicator_message("text-only"),
            r#"{"style":"text-only","type":"loading_indicator"}"#
        );
    }
}
