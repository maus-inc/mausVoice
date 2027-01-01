pub(crate) use rust_pill_shared::window::{
    DICTATION_WINDOW_HEIGHT, DICTATION_WINDOW_WIDTH, WINDOW_H_TYPING, WINDOW_W_TYPING,
};

// Shared pill metrics live in one place, so a size change lands once.
pub(crate) use rust_pill_shared::metrics::*;

// ── Dictation pill layout ──────────────────────────────────────────
pub(crate) const MARGIN_BOTTOM: i32 = 8;

pub(crate) const PILL_AREA_HEIGHT: f64 = 48.0;

/// Gap between the collapsed pill's bottom edge and the window's bottom edge.
/// Shared by the draw path and the restore clamp, so a restored pill sits
/// exactly where the idle clamp expects it.
pub(crate) const COLLAPSED_BOTTOM_INSET: f64 = 4.0;

// ── Tooltip (style selector) ──────────────────────────────────────
pub(crate) const TOOLTIP_HEIGHT: f64 = 32.0;
pub(crate) const TOOLTIP_RADIUS: f64 = 12.0;
pub(crate) const TOOLTIP_FIXED_WIDTH: f64 = 172.0;

// ── Waveform — the bands and the sampler are shared ───────────────
pub(crate) use rust_pill_shared::wave::{WaveFrame, WAVE_CONFIGS};

// ── Loading ──────────────────────────────────────────────────────
pub(crate) const LOADING_BAR_WIDTH_FRAC: f64 = rust_pill_shared::LOADING_BAR_WIDTH_FRAC;

// ── Assistant panel — matching AssistantModePanel.tsx ──────────────
pub(crate) use rust_pill_shared::panel::{
    HEADER_BUTTON_SIZE, KB_BUTTON_SIZE, PANEL_BG_ALPHA, PANEL_BORDER_ALPHA, PANEL_BOTTOM_MARGIN,
    PANEL_COMPACT_WIDTH, PANEL_CONTENT_SIDE_INSET, PANEL_EXPANDED_WIDTH, PANEL_HEADER_OFFSET_LEFT,
    PANEL_HEADER_OFFSET_RIGHT, PANEL_HEADER_OFFSET_TOP, PANEL_INPUT_HEIGHT, PANEL_RADIUS,
    PANEL_TOP_MARGIN, PANEL_TRANSCRIPT_TOP_OFFSET, PILL_BOTTOM_INSET, SCROLL_BOTTOM_PAD,
    SCROLL_TOP_PAD,
};

// ── Flash message / toast ────────────────────────────────────────
pub(crate) const FLASH_ACTION_RADIUS: f64 = 6.0;

// ── Flash blue border ─────────────────────────────────────────────
pub(crate) const FLASH_BLUE_COLOR: (f64, f64, f64) = (0.25, 0.6, 1.0);
pub(crate) const FLASH_BLUE_GLOW_COLOR: (f64, f64, f64) = (0.45, 0.75, 1.0);

/// How long to wait before retrying a drop whose panel was gone when it was
/// recorded. Short, because the frame loop is the retry and the drop is reported
/// exactly once.
pub(crate) const DROP_RETRY_SECONDS: f64 = 0.25;
