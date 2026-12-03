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

#[cfg(test)]
mod tests {
    use super::is_expected_text_field_hresult;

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
