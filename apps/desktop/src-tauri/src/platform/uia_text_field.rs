/// Whether a UI Automation HRESULT means text-field metadata is simply
/// unavailable for this focus target rather than an unexpected COM failure.
///
/// `windows-rs` maps `S_OK` with a null interface out-pointer to
/// `windows::core::Error::empty()` (HRESULT zero), so that value is expected
/// too. These well-known HRESULTs cover missing/unsupported TextPattern
/// providers and elements that disappear between accessibility calls.
pub const fn is_expected_text_field_hresult(code: i32) -> bool {
    let code = code as u32;
    code == 0 // S_OK/null interface, or an absent focused element
        || code == 0x8000_4002 // E_NOINTERFACE
        || code == 0x8004_0200 // UIA_E_ELEMENTNOTENABLED
        || code == 0x8004_0201 // UIA_E_ELEMENTNOTAVAILABLE
        || code == 0x8004_0204 // UIA_E_NOTSUPPORTED
}

/// What the caller should do with a UI Automation error.
///
/// Kept as a value rather than a branch inside the Windows-only caller so the
/// "an unsupported TextPattern is not an application failure" decision can be
/// tested on every platform, with no live desktop to query.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextFieldErrorDisposition {
    /// Missing or unsupported metadata: return the empty shape, log nothing.
    EmptyMetadata,
    /// An unexpected COM failure: log it, then still return the empty shape.
    UnexpectedFailure,
}

/// Classify a UI Automation HRESULT for the text-metadata caller.
pub const fn text_field_error_disposition(code: i32) -> TextFieldErrorDisposition {
    if is_expected_text_field_hresult(code) {
        TextFieldErrorDisposition::EmptyMetadata
    } else {
        TextFieldErrorDisposition::UnexpectedFailure
    }
}

#[cfg(test)]
mod tests {
    use super::{
        is_expected_text_field_hresult, text_field_error_disposition, TextFieldErrorDisposition,
    };

    #[test]
    fn treats_success_with_a_null_pattern_as_empty_metadata() {
        // `windows-rs::Type::from_abi(null)` reports Error::empty(), which
        // preserves S_OK as HRESULT(0) while representing it as a Rust error.
        assert!(is_expected_text_field_hresult(0));
    }

    #[test]
    fn treats_expected_uia_pattern_and_element_conditions_as_empty_metadata() {
        for code in [
            0x8000_4002_u32 as i32, // E_NOINTERFACE
            0x8004_0200_u32 as i32, // UIA_E_ELEMENTNOTENABLED
            0x8004_0201_u32 as i32, // UIA_E_ELEMENTNOTAVAILABLE
            0x8004_0204_u32 as i32, // UIA_E_NOTSUPPORTED
        ] {
            assert!(is_expected_text_field_hresult(code), "{code:#010x}");
        }
    }

    #[test]
    fn a_control_without_a_text_pattern_is_empty_metadata_and_logs_nothing() {
        // This is the branch a real "control without TextPattern" query takes:
        // `GetCurrentPattern` returns E_NOINTERFACE, which the caller maps to
        // the empty shape with no `log::error!`. Asserting the disposition
        // rather than the HRESULT alone is what pins "without logging".
        for code in [
            0x8000_4002_u32 as i32, // E_NOINTERFACE: no TextPattern on the control
            0x8004_0204_u32 as i32, // UIA_E_NOTSUPPORTED: provider refuses the pattern
        ] {
            assert_eq!(
                text_field_error_disposition(code),
                TextFieldErrorDisposition::EmptyMetadata,
                "{code:#010x} must not be logged as an application failure"
            );
        }
    }

    #[test]
    fn an_unexpected_com_failure_is_logged_before_the_empty_shape_is_returned() {
        for code in [
            0x8000_4005_u32 as i32, // E_FAIL
            0x8013_1505_u32 as i32, // UIA_E_TIMEOUT
        ] {
            assert_eq!(
                text_field_error_disposition(code),
                TextFieldErrorDisposition::UnexpectedFailure,
                "{code:#010x} must stay diagnosable"
            );
        }
    }

    #[test]
    fn leaves_unexpected_com_failures_diagnosable() {
        for code in [
            0x8000_4005_u32 as i32, // E_FAIL
            0x8007_0057_u32 as i32, // E_INVALIDARG
            0x8013_1505_u32 as i32, // UIA_E_TIMEOUT
        ] {
            assert!(!is_expected_text_field_hresult(code), "{code:#010x}");
        }
    }
}
