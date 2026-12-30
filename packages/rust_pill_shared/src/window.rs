//! The pill's four window modes and the sizes they ask the desktop for.
//!
//! All three backends lay out the same windows from the same `size` string, so
//! the table and the parser live here once. Each crate re-exports these names
//! from its own `constants` module, which leaves every call site unchanged.

pub const DICTATION_WINDOW_WIDTH: i32 = 200;
pub const DICTATION_WINDOW_HEIGHT: i32 = 86;
pub const WINDOW_W_COMPACT: i32 = 452;
pub const WINDOW_H_COMPACT: i32 = 144; // 14 + 120 + 10
pub const WINDOW_W_EXPANDED: i32 = 600;
pub const WINDOW_H_EXPANDED: i32 = 282; // 14 + 258 + 10
pub const WINDOW_W_TYPING: i32 = 600;
pub const WINDOW_H_TYPING: i32 = 362; // 14 + 338 + 10

/// The layout the pill is drawing, as named by the desktop's `size` message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WindowMode {
    #[default]
    Dictation,
    AssistantCompact,
    AssistantExpanded,
    AssistantTyping,
}

impl WindowMode {
    /// The `size` the desktop sends, never failing: an unknown name keeps the
    /// dictation window rather than dropping the message.
    pub fn from_size(s: &str) -> Self {
        match s {
            "assistant_compact" => Self::AssistantCompact,
            "assistant_expanded" => Self::AssistantExpanded,
            "assistant_typing" => Self::AssistantTyping,
            _ => Self::Dictation,
        }
    }

    pub fn dimensions(&self) -> (i32, i32) {
        match self {
            Self::Dictation => (DICTATION_WINDOW_WIDTH, DICTATION_WINDOW_HEIGHT),
            Self::AssistantCompact => (WINDOW_W_COMPACT, WINDOW_H_COMPACT),
            Self::AssistantExpanded => (WINDOW_W_EXPANDED, WINDOW_H_EXPANDED),
            Self::AssistantTyping => (WINDOW_W_TYPING, WINDOW_H_TYPING),
        }
    }
}

/// Axis-aligned rect containment. Hover pads the pill rect before testing it
/// and click dispatch tests the unpadded rect, so both callers share one edge
/// rule instead of repeating the comparison.
pub fn rect_contains(px: f64, py: f64, rx: f64, ry: f64, rw: f64, rh: f64) -> bool {
    px >= rx && px <= rx + rw && py >= ry && py <= ry + rh
}

/// [`rect_contains`] widened by `pad` on every edge. Only the anticipatory
/// hover zone may use this: a click that lands in the pad belongs to whatever
/// window is behind the pill, so click dispatch stays on the unpadded rect.
pub fn rect_contains_padded(
    px: f64,
    py: f64,
    rx: f64,
    ry: f64,
    rw: f64,
    rh: f64,
    pad: f64,
) -> bool {
    rect_contains(px, py, rx - pad, ry - pad, rw + 2.0 * pad, rh + 2.0 * pad)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unknown_size_falls_back_to_dictation() {
        assert_eq!(WindowMode::from_size("nonsense"), WindowMode::Dictation);
        assert_eq!(
            WindowMode::from_size("assistant_typing"),
            WindowMode::AssistantTyping
        );
        assert_eq!(WindowMode::default(), WindowMode::Dictation);
    }

    #[test]
    fn each_mode_reports_its_own_window() {
        assert_eq!(WindowMode::Dictation.dimensions(), (200, 86));
        assert_eq!(WindowMode::AssistantCompact.dimensions(), (452, 144));
        assert_eq!(WindowMode::AssistantExpanded.dimensions(), (600, 282));
        assert_eq!(WindowMode::AssistantTyping.dimensions(), (600, 362));
    }

    #[test]
    fn a_padded_rect_reaches_the_pad_and_the_unpadded_rect_does_not() {
        assert!(rect_contains(10.0, 10.0, 10.0, 10.0, 100.0, 50.0));
        assert!(!rect_contains(5.0, 10.0, 10.0, 10.0, 100.0, 50.0));
        assert!(rect_contains_padded(
            5.0, 10.0, 10.0, 10.0, 100.0, 50.0, 6.0
        ));
        assert!(!rect_contains_padded(
            3.0, 10.0, 10.0, 10.0, 100.0, 50.0, 6.0
        ));
    }
}
