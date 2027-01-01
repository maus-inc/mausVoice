//! Wire types the desktop sends to every native pill.
//!
//! The three platforms read the same JSON stream and, before this module,
//! carried three copies of these definitions that had to be kept in lockstep
//! by hand. `PillPlacement` is Windows-only (only the Win32 pill anchors to a
//! screen edge), so it stays in that crate's own enum extension point.

use std::io::Write;

use serde::{Deserialize, Serialize};

use crate::restore::PositionReport;

/// Axis-aligned screen rectangle, top-left origin, y-down.
///
/// Each platform reports it in its own window-position space — physical pixels
/// on Windows and X11 Linux, points on macOS — and the pill `rect` and its
/// `monitor` are always in the same space, which is what the desktop's
/// composer anchoring relies on.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Visibility {
    #[default]
    Hidden,
    WhileActive,
    Persistent,
}

impl From<Visibility> for crate::PillVisibility {
    fn from(value: Visibility) -> Self {
        match value {
            Visibility::Hidden => Self::Hidden,
            Visibility::WhileActive => Self::WhileActive,
            Visibility::Persistent => Self::Persistent,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Idle,
    Recording,
    Loading,
    Paused,
}

crate::impl_recording_phase!(Phase);

/// Which monitor a reset-position re-homes the pill onto.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResetStrategy {
    #[default]
    Current,
    Cursor,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PillMessage {
    pub id: String,
    pub content: Option<String>,
    pub is_error: bool,
    pub is_tool_result: bool,
    pub tool_name: Option<String>,
    pub tool_description: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PillToolCall {
    #[allow(dead_code)]
    pub id: String,
    pub name: String,
    pub done: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PillStreaming {
    pub message_id: String,
    pub tool_calls: Vec<PillToolCall>,
    pub reasoning: String,
    pub is_streaming: bool,
}

/// Review-before-insert state: one finished transcript waiting for the user
/// to decide what happens to it. Reviews are queued by the desktop, so the
/// pill only ever holds the one it is currently showing.
#[derive(Debug, Clone, Deserialize)]
pub struct PillReview {
    pub id: String,
    pub text: String,
    /// Translated by the owning desktop webview. Older senders omit these,
    /// so each falls back to the English caption the pill used to hardcode.
    #[serde(default)]
    pub edit_label: Option<String>,
    #[serde(default)]
    pub insert_label: Option<String>,
    #[serde(default)]
    pub copy_label: Option<String>,
    #[serde(default)]
    pub cancel_label: Option<String>,
    /// The "Edit below, then press Enter to insert" hint above the row.
    #[serde(default)]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PillPermission {
    pub id: String,
    pub tool_name: String,
    pub description: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InMessage {
    Phase {
        phase: Phase,
        /// Monotonic sequence number from the host; messages older than the
        /// last applied phase are ignored so a rapid loading -> idle burst
        /// can never leave the pill on a stale phase.
        #[serde(default)]
        seq: u64,
    },
    Levels {
        levels: Vec<f32>,
    },
    StyleInfo {
        count: u32,
        name: String,
    },
    Visibility {
        visibility: Visibility,
    },
    WindowSize {
        size: String,
    },
    Toast {
        message: String,
        toast_type: Option<String>,
        duration: Option<f64>,
        action: Option<String>,
        action_label: Option<String>,
        #[serde(default)]
        reject_action: Option<String>,
        #[serde(default)]
        reject_action_label: Option<String>,
    },
    DismissToast,
    Fireworks {
        message: String,
    },
    Flame {
        message: String,
    },
    FlashBlue,
    /// Replay the long-press outline at the pill's current position. Visual
    /// only: no pointer, drag or long-press state is touched.
    Locate,
    BroadcastTranscript {
        text: String,
    },
    StageText {
        text: Option<String>,
    },
    /// A terminal dictation outcome the desktop wants the user to notice.
    ///
    /// Separate from `Toast` because a terminal outcome is not a transient
    /// notification: it carries no action, it is bounded to the outcome window,
    /// and it is numbered so a late message from an older recording cannot
    /// replace the outcome of a newer one. It is separate from `Phase` and from
    /// `StageText` so a terminal result never borrows the loading label.
    Outcome {
        text: String,
        /// "success", "info" or "error"; an unknown value reads as "info".
        #[serde(default)]
        tone: Option<String>,
        /// How long the outcome stays up, in milliseconds. The pill clamps it
        /// to the outcome window rather than trusting the sender.
        #[serde(default)]
        duration_ms: Option<u32>,
        /// Monotonic per-desktop counter; an outcome older than the last one
        /// applied is ignored.
        #[serde(default)]
        seq: u64,
    },
    AssistantState {
        active: bool,
        input_mode: String,
        compact: bool,
        conversation_id: Option<String>,
        user_prompt: Option<String>,
        messages: Vec<PillMessage>,
        streaming: Option<PillStreaming>,
        permissions: Vec<PillPermission>,
        /// Transcript awaiting a review decision, if any.
        ///
        /// Boxed: a review carries five localized captions, which makes this
        /// variant much larger than its neighbours. Boxing keeps the enum at
        /// the size of its largest other field, and a review arrives once per
        /// sync rather than once per frame.
        #[serde(default)]
        review: Option<Box<PillReview>>,
    },
    /// Clears the saved position; `strategy` picks which monitor the pill
    /// re-homes onto ("current" = the monitor it lives on, "cursor" = the
    /// monitor under the pointer).
    ResetPosition {
        #[serde(default)]
        strategy: ResetStrategy,
        /// The desktop's declaration id, echoed back on the report that
        /// answers it.
        #[serde(default)]
        ack: Option<u64>,
    },
    /// Drop the parked position but leave the window alone, so a request that
    /// follows a local-data clear cannot republish the wiped row. `ack` is the
    /// desktop's declaration id, echoed back on the report that answers it.
    ForgetPosition {
        #[serde(default)]
        ack: Option<u64>,
    },
    /// Screen edge the pill anchors to. Only the Win32 pill acts on it; the
    /// desktop sends it to every platform, so the others accept and ignore it
    /// rather than logging it as an unparseable message.
    PillPlacement {
        placement: String,
    },
    /// The user's loading indicator choice: `verbatim` (the sweeping bar and
    /// the stage text, the default), `circular` (the arc beside the stage
    /// text), `circular-only` (the arc alone), `text-only` (the stage text
    /// alone), or `line-only` (the sweeping bar alone). Every platform accepts
    /// it. An unknown value is read as `verbatim`, so a bad preference never
    /// hides the loading state.
    LoadingIndicator {
        style: String,
    },
    /// Whether the window-boundary deformation is on.
    ///
    /// On by default and sent by every platform. A pill that has not been told
    /// anything keeps the feature, so a desktop older than this message behaves as it
    /// did before. Off returns the pill to its pre-feature shape; the monitor-seam
    /// squish is a separate source and is unaffected.
    BoundaryDeformation {
        enabled: bool,
    },
    /// Ask the pill to re-publish its current geometry.
    ///
    /// The pill only emits `PositionChanged` when the user moves it, so a
    /// freshly started session has no geometry on the desktop side and
    /// windows anchored to the pill (the review composer) fall back to the
    /// OS-centred placement. The desktop asks for the geometry once the
    /// listener is live instead of waiting for the first drag.
    RequestPosition,
    Quit,
}

/// Messages the pill sends back to the desktop.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum OutMessage {
    Ready,
    Hover {
        hovered: bool,
    },
    Click,
    StyleSwitch {
        direction: String,
    },
    AgentTalk,
    AssistantClose,
    EnableTypeMode,
    TypedMessage {
        text: String,
    },
    OpenConversation {
        conversation_id: String,
    },
    ResolvePermission {
        permission_id: String,
        status: String,
        always_allow: bool,
    },
    CancelDictation,
    PauseDictation,
    ResumeDictation,
    ToastAction {
        action: String,
    },
    /// The user's decision on the transcript under review.
    /// `action` is one of "insert", "copy", "cancel", "open", "edit" -- the
    /// variants of the desktop's `PillReviewAction`.
    ///
    /// `text` carries what the entry holds for Insert, Copy, and Open. Open
    /// lets the desktop preserve the edited text before it settles the
    /// review; Cancel leaves it out.
    ReviewDecision {
        review_id: String,
        action: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    PositionChanged {
        /// Flattened so the desktop keeps reading `has_saved_position`, `rect`,
        /// `monitor`, `display_id` and `ack` as siblings on the wire. Every pill
        /// crate publishes a report rather than five loose fields, and the
        /// desktop parses that flat shape in `pill_process.rs`.
        #[serde(flatten)]
        report: PositionReport<Rect>,
    },
    /// Haptic/audio feedback request for the desktop process.
    /// `kind` values: "press", "deep", "release".
    HapticFeedback {
        kind: String,
    },
}

/// Writes one message to the desktop as a single JSON line on stdout.
///
/// Returns whether the bytes were actually handed to the pipe: a write to a
/// closed pipe is how the pill learns the desktop went away.
pub fn write_message(msg: &OutMessage) -> bool {
    let mut stdout = std::io::stdout().lock();
    if serde_json::to_writer(&mut stdout, msg).is_err() {
        return false;
    }
    if stdout.write_all(b"\n").is_err() {
        return false;
    }
    stdout.flush().is_ok()
}

/// Hands every record from `reader` to `sender`, then a final
/// [`InMessage::Quit`] once the stream ends or the receiver goes away.
///
/// The quit on end of stream is what bounds a pill's lifetime to its desktop's.
/// The desktop closes the pipe when it exits, so a pill reading stdin cannot
/// outlive the session whose clear ids it holds (issue #490).
fn pump_messages(reader: impl std::io::BufRead, sender: &std::sync::mpsc::Sender<InMessage>) {
    let mut reader = reader;
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match std::io::BufRead::read_until(&mut reader, b'\n', &mut buf) {
            Ok(0) => break,
            Ok(_) => {}
            // A signal during the blocking read is not the desktop closing the
            // pipe, and answering it with `Quit` would end the pill.
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
        // A bounded write that times out part way through a record leaves a
        // fragment, and that fragment can split a multi-byte character. The
        // writer re-frames the stream with a leading newline, so the reader sees
        // one unreadable line. Ending the session on it would answer the loss of
        // one record by ending the pill.
        let Ok(line) = std::str::from_utf8(&buf) else {
            eprintln!("[pill] bad message: not utf-8");
            continue;
        };
        let line = line.trim_end_matches(['\n', '\r']);
        if line.is_empty() {
            continue;
        }
        match serde_json::from_str::<InMessage>(line) {
            Ok(msg) => {
                if sender.send(msg).is_err() {
                    break;
                }
            }
            Err(e) => {
                eprintln!("[pill] bad message: {e}");
            }
        }
    }
    let _ = sender.send(InMessage::Quit);
}

/// Reads newline-delimited JSON from stdin on a background thread, handing
/// each decoded message to `sender` and a final [`InMessage::Quit`] when the
/// stream ends or the receiver goes away.
pub fn start_stdin_reader(sender: std::sync::mpsc::Sender<InMessage>) {
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        pump_messages(stdin.lock(), &sender);
    });
}

#[cfg(test)]
mod review_localization_tests {
    use super::{InMessage, PillReview};

    #[test]
    fn outcome_wire_message_accepts_an_optional_tone_and_duration() {
        // The desktop always sends text. Tone, duration and seq are optional so
        // an older desktop, and a newer one that leaves a field out, both parse.
        let minimal: InMessage =
            serde_json::from_str(r#"{"type":"outcome","text":"Saved for retry"}"#)
                .expect("parse a minimal outcome");
        match minimal {
            InMessage::Outcome {
                text,
                tone,
                duration_ms,
                seq,
            } => {
                assert_eq!(text, "Saved for retry");
                assert!(tone.is_none());
                assert!(duration_ms.is_none());
                assert_eq!(seq, 0);
            }
            _ => panic!("expected the outcome variant"),
        }

        let full: InMessage = serde_json::from_str(
            r#"{"type":"outcome","text":"Audio not saved","tone":"error","duration_ms":3000,"seq":12}"#,
        )
        .expect("parse a full outcome");
        match full {
            InMessage::Outcome {
                tone,
                duration_ms,
                seq,
                ..
            } => {
                assert_eq!(tone.as_deref(), Some("error"));
                assert_eq!(duration_ms, Some(3_000));
                assert_eq!(seq, 12);
            }
            _ => panic!("expected the outcome variant"),
        }
    }

    #[test]
    fn loading_indicator_wire_message_carries_the_style() {
        let msg: InMessage =
            serde_json::from_str(r#"{"type":"loading_indicator","style":"circular-only"}"#)
                .expect("parse the loading indicator message");
        match msg {
            InMessage::LoadingIndicator { style } => assert_eq!(style, "circular-only"),
            _ => panic!("expected the loading indicator variant"),
        }
    }

    #[test]
    fn review_edit_label_accepts_legacy_and_localized_payloads() {
        let legacy: PillReview = serde_json::from_str(r#"{"id":"r1","text":"draft"}"#).unwrap();
        assert!(legacy.edit_label.is_none());
        let localized: PillReview =
            serde_json::from_str(r#"{"id":"r1","text":"draft","edit_label":"Bearbeiten"}"#)
                .unwrap();
        assert_eq!(localized.edit_label.as_deref(), Some("Bearbeiten"));
        assert_eq!(localized.text, "draft");
    }

    /// Every caption the pill draws for a review has to arrive from the desktop
    /// locale. A sender that omits one must still parse, so the draw site can
    /// fall back rather than the pill refusing the whole review.
    #[test]
    fn review_captions_default_to_none_and_accept_every_locale() {
        let legacy: PillReview = serde_json::from_str(r#"{"id":"r1","text":"draft"}"#).unwrap();
        assert!(legacy.insert_label.is_none());
        assert!(legacy.copy_label.is_none());
        assert!(legacy.cancel_label.is_none());
        assert!(legacy.hint.is_none());

        let localized: PillReview = serde_json::from_str(
            r#"{
                "id":"r1",
                "text":"draft",
                "edit_label":"Bearbeiten",
                "insert_label":"Einfuegen",
                "copy_label":"Kopieren",
                "cancel_label":"Abbrechen",
                "hint":"Unten bearbeiten, dann Enter druecken"
            }"#,
        )
        .unwrap();
        assert_eq!(localized.edit_label.as_deref(), Some("Bearbeiten"));
        assert_eq!(localized.insert_label.as_deref(), Some("Einfuegen"));
        assert_eq!(localized.copy_label.as_deref(), Some("Kopieren"));
        assert_eq!(localized.cancel_label.as_deref(), Some("Abbrechen"));
        assert_eq!(
            localized.hint.as_deref(),
            Some("Unten bearbeiten, dann Enter druecken"),
        );
    }

    /// The review variant is boxed so a five-caption review does not inflate the
    /// whole message enum. This pins the wire shape, because a boxed field
    /// still deserializes from the same flat JSON object.
    #[test]
    fn the_boxed_review_variant_still_reads_a_flat_json_object() {
        #[derive(serde::Deserialize)]
        struct Wrapper {
            review: Option<Box<PillReview>>,
        }
        let parsed: Wrapper = serde_json::from_str(
            r#"{"review":{"id":"r1","text":"draft","insert_label":"Einfuegen"}}"#,
        )
        .unwrap();
        let review = parsed.review.expect("review should be present");
        assert_eq!(review.id, "r1");
        assert_eq!(review.insert_label.as_deref(), Some("Einfuegen"));
    }
}

#[cfg(test)]
mod stdin_reader_tests {
    use super::{pump_messages, InMessage};
    use std::io::Cursor;
    use std::sync::mpsc;

    /// The desktop closes the pill's stdin when it exits, and the reader has to
    /// answer that with `Quit`, because that message is what ends the pill
    /// process. A pill that outlived its desktop would hold clear ids from a
    /// session whose ids have restarted, which is the lifetime half of issue
    /// #490.
    #[test]
    fn the_reader_quits_when_the_desktop_closes_stdin() {
        let (sender, receiver) = mpsc::channel();
        pump_messages(Cursor::new(b"{\"type\":\"quit\"}\n"), &sender);
        drop(sender);
        let messages: Vec<InMessage> = receiver.try_iter().collect();
        assert_eq!(messages.len(), 2, "the record and the quit");
        assert!(matches!(messages[0], InMessage::Quit));
        assert!(matches!(messages[1], InMessage::Quit));
    }

    /// A signal can land while the reader is blocked on the pipe, and the
    /// interrupted read is not the desktop closing it. Ending the session there
    /// would kill the pill on a signal it survives.
    #[test]
    fn a_signal_during_a_read_does_not_end_the_session() {
        struct InterruptedOnce {
            interrupted: bool,
            data: Cursor<Vec<u8>>,
        }
        impl std::io::Read for InterruptedOnce {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if !self.interrupted {
                    self.interrupted = true;
                    return Err(std::io::Error::from(std::io::ErrorKind::Interrupted));
                }
                self.data.read(buf)
            }
        }
        impl std::io::BufRead for InterruptedOnce {
            fn fill_buf(&mut self) -> std::io::Result<&[u8]> {
                if !self.interrupted {
                    self.interrupted = true;
                    return Err(std::io::Error::from(std::io::ErrorKind::Interrupted));
                }
                self.data.fill_buf()
            }
            fn consume(&mut self, amount: usize) {
                self.data.consume(amount);
            }
        }

        let (sender, receiver) = mpsc::channel();
        let reader = InterruptedOnce {
            interrupted: false,
            data: Cursor::new(b"{\"type\":\"locate\"}\n".to_vec()),
        };
        pump_messages(reader, &sender);
        drop(sender);
        let messages: Vec<InMessage> = receiver.try_iter().collect();
        assert_eq!(messages.len(), 2, "the record and the quit");
        assert!(matches!(messages[0], InMessage::Locate));
        assert!(matches!(messages[1], InMessage::Quit));
    }

    /// A bounded write that times out part way through a record leaves a
    /// fragment, and that fragment can split a multi-byte character. The writer
    /// re-frames the stream with a leading newline, so the reader sees one
    /// unreadable line. Breaking on it would answer the loss of one record by
    /// ending the pill for the session.
    #[test]
    fn a_torn_line_does_not_end_the_session() {
        let (sender, receiver) = mpsc::channel();
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"{\"type\":\"to");
        bytes.extend_from_slice(&[0xE2, 0x82]);
        bytes.extend_from_slice(b"\n");
        bytes.extend_from_slice(b"{\"type\":\"locate\"}\n");
        pump_messages(Cursor::new(bytes), &sender);
        drop(sender);
        let messages: Vec<InMessage> = receiver.try_iter().collect();
        assert_eq!(messages.len(), 2, "the intact record and the quit");
        assert!(matches!(messages[0], InMessage::Locate));
        assert!(matches!(messages[1], InMessage::Quit));
    }
}

#[cfg(test)]
mod position_wire_tests {
    use super::{OutMessage, Rect};
    use crate::restore::PositionReport;

    /// The desktop parses `position_changed` as one flat object in
    /// `pill_process.rs`, reading `has_saved_position`, `rect`, `monitor`,
    /// `display_id` and `ack` as siblings. A report that nested under its own
    /// key, or dropped the display token, would still compile and still pass a
    /// round-trip through the pill, so this test pins the wire shape itself.
    #[test]
    fn position_changed_flattens_its_report() {
        let mut report = PositionReport::new(
            true,
            Some(Rect {
                x: 1.0,
                y: 2.0,
                width: 3.0,
                height: 4.0,
            }),
            None,
            Some(7),
        );
        report.ack = Some(9);
        let value = serde_json::to_value(OutMessage::PositionChanged { report }).unwrap();
        assert_eq!(value["type"], "position_changed");
        assert_eq!(value["has_saved_position"], true);
        assert_eq!(value["display_id"], 7);
        assert_eq!(value["ack"], 9);
        assert_eq!(value["rect"]["width"], 3.0);
        assert!(value.get("report").is_none());
        assert!(value.get("display").is_none());
    }

    /// An unstamped report must not put an `ack` on the wire, because the
    /// desktop reads a missing token as "retire nothing". The guard keeps the
    /// stamping case from leaving its recorded clear behind for this one.
    #[test]
    fn an_unstamped_report_omits_the_ack() {
        let _clear = crate::ipc::clear_applied_clear_for_test();
        let report = PositionReport::new(false, None, None, None);
        let value = serde_json::to_value(OutMessage::PositionChanged { report }).unwrap();
        assert!(value.get("ack").is_none());
        assert!(value.get("display_id").is_none());
        assert_eq!(value["has_saved_position"], false);
    }
}
