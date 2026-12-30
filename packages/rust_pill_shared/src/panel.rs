//! Assistant panel geometry, mirroring `AssistantModePanel.tsx`.
//!
//! The panel surface includes the pill area at the bottom: the pill sits inside
//! the panel, `PILL_BOTTOM_INSET` above the panel's bottom edge. All three
//! backends read these from here so a size change lands once.

pub const PANEL_COMPACT_WIDTH: f64 = 424.0;
pub const PANEL_COMPACT_HEIGHT: f64 = 120.0;
pub const PANEL_EXPANDED_WIDTH: f64 = 572.0;
pub const PANEL_EXPANDED_HEIGHT: f64 = 258.0;
pub const PANEL_TYPING_HEIGHT: f64 = 338.0;

pub const PANEL_RADIUS: f64 = 24.0;
pub const PANEL_BG_ALPHA: f64 = 0.96;
pub const PANEL_BORDER_ALPHA: f64 = 0.12;

pub const PANEL_INPUT_HEIGHT: f64 = 48.0;
pub const PANEL_HEADER_OFFSET_TOP: f64 = 10.0;
pub const PANEL_HEADER_OFFSET_LEFT: f64 = 10.0;
pub const PANEL_HEADER_OFFSET_RIGHT: f64 = 24.0;
pub const PANEL_CONTENT_SIDE_INSET: f64 = 24.0;
pub const PANEL_TRANSCRIPT_TOP_OFFSET: f64 = 56.0;
pub const HEADER_BUTTON_SIZE: f64 = 28.0;
pub const KB_BUTTON_SIZE: f64 = 32.0;
pub const SCROLL_TOP_PAD: f64 = 12.0;
pub const SCROLL_BOTTOM_PAD: f64 = 12.0;

pub const PILL_BOTTOM_INSET: f64 = 8.0;

/// Padding around the panel inside its window.
pub const PANEL_TOP_MARGIN: f64 = 14.0;
pub const PANEL_BOTTOM_MARGIN: f64 = 10.0;
