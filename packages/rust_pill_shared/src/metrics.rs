//! Pill metrics the three backends draw from one place.
//!
//! Every value here was identical in the GTK, macOS and Windows `constants.rs`,
//! so a size or timing change lands once. Values that genuinely differ per
//! platform stay in that crate's own `constants.rs`.

pub const TAU: f64 = std::f64::consts::PI * 2.0;
pub const MIN_PILL_WIDTH: f64 = 48.0;
pub const MIN_PILL_HEIGHT: f64 = 6.0;
pub const EXPANDED_PILL_WIDTH: f64 = 120.0;
pub const EXPANDED_PILL_HEIGHT: f64 = 32.0;
pub const EXPANDED_RADIUS: f64 = 16.0;
pub const BORDER_ALPHA: f64 = 0.3;
pub const SPRING_STIFFNESS: f64 = 200.0;
pub const STROKE_WIDTH: f64 = 1.6;
pub const MIN_AMPLITUDE: f64 = 0.03;
pub const MAX_AMPLITUDE: f64 = 1.3;
pub const TOOLTIP_GAP: f64 = crate::placement::PLACEMENT_GAP;
pub const KB_BUTTON_GAP: f64 = 8.0;
pub const CANCEL_BUTTON_SIZE: f64 = 18.0;
pub const PERM_CARD_HEIGHT: f64 = 68.0;
pub const PERM_BUTTON_WIDTH: f64 = 80.0;
pub const PERM_BUTTON_HEIGHT: f64 = 26.0;
pub const PERM_BUTTON_GAP: f64 = 6.0;
pub const REVIEW_TITLE_HEIGHT: f64 = 20.0;
pub const REVIEW_LINE_HEIGHT: f64 = 20.0;
pub const REVIEW_ACTIONS_HEIGHT: f64 = 44.0;
pub const LOADING_SPEED: f64 = 0.015;
pub const SHIMMER_SPEED: f64 = 0.01;
pub const FLASH_RADIUS: f64 = 12.0;
pub const FLASH_ACTION_PADDING_H: f64 = 10.0;
pub const FLASH_BLUE_DURATION: f64 = 0.9;
pub const FLASH_BLUE_BORDER_WIDTH: f64 = 3.0;
pub const FLASH_BLUE_INSET: f64 = 2.0;
pub const TRANSCRIPT_FADE_DELAY: f64 = 3.0;
pub const TRANSCRIPT_FADE_SPEED: f64 = 6.0;
pub const TRANSCRIPT_RISE_SPEED: f64 = 12.0;
pub const TRANSCRIPT_GAP: f64 = 8.0;
pub const TRANSCRIPT_HEIGHT: f64 = 28.0;
pub const TRANSCRIPT_PADDING_H: f64 = 14.0;
pub const TRANSCRIPT_RADIUS: f64 = 10.0;
pub const TRANSCRIPT_FONT_SIZE: f64 = 12.0;
pub const TRANSCRIPT_MAX_WIDTH: f64 = 440.0;
