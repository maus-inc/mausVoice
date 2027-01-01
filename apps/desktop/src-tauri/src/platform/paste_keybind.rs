#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PasteKeystroke {
    CtrlV,
    CtrlShiftV,
    ShiftInsert,
}

pub fn parse_paste_keystroke(keybind: Option<&str>) -> PasteKeystroke {
    match keybind {
        Some("ctrl+v") => PasteKeystroke::CtrlV,
        Some("ctrl+shift+v") => PasteKeystroke::CtrlShiftV,
        _ => PasteKeystroke::ShiftInsert,
    }
}

impl PasteKeystroke {
    /// The label a user recognises for this paste method, used in the error
    /// shown when the gesture cannot be delivered.
    pub fn label(self) -> &'static str {
        match self {
            PasteKeystroke::CtrlV => "Ctrl+V",
            PasteKeystroke::CtrlShiftV => "Ctrl+Shift+V",
            PasteKeystroke::ShiftInsert => "Shift+Insert",
        }
    }
}

/// The label a user recognises for a paste method, used in the error shown when
/// a keystroke cannot be delivered. It reads from the same parse the injection
/// path uses, so the message never names a method the app did not try.
pub fn paste_keystroke_label(keybind: Option<&str>) -> &'static str {
    parse_paste_keystroke(keybind).label()
}

#[cfg(test)]
mod parse_tests {
    use super::*;

    #[test]
    fn default_is_shift_insert() {
        assert_eq!(parse_paste_keystroke(None), PasteKeystroke::ShiftInsert);
        assert_eq!(parse_paste_keystroke(Some("")), PasteKeystroke::ShiftInsert);
        assert_eq!(
            parse_paste_keystroke(Some("unknown")),
            PasteKeystroke::ShiftInsert
        );
    }

    #[test]
    fn ctrl_v_still_resolves_when_explicit() {
        assert_eq!(parse_paste_keystroke(Some("ctrl+v")), PasteKeystroke::CtrlV);
    }

    #[test]
    fn terminal_binding_resolves() {
        assert_eq!(
            parse_paste_keystroke(Some("ctrl+shift+v")),
            PasteKeystroke::CtrlShiftV
        );
    }

    #[test]
    fn shift_insert_is_explicit_and_default() {
        assert_eq!(
            parse_paste_keystroke(Some("shift+insert")),
            PasteKeystroke::ShiftInsert
        );
    }

    #[test]
    fn label_names_the_method_that_would_be_injected() {
        assert_eq!(paste_keystroke_label(None), "Shift+Insert");
        assert_eq!(paste_keystroke_label(Some("shift+insert")), "Shift+Insert");
        assert_eq!(paste_keystroke_label(Some("ctrl+v")), "Ctrl+V");
        assert_eq!(paste_keystroke_label(Some("ctrl+shift+v")), "Ctrl+Shift+V");
        assert_eq!(paste_keystroke_label(Some("unknown")), "Shift+Insert");
    }
}
