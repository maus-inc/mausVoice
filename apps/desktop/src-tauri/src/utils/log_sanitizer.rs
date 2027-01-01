use once_cell::sync::Lazy;
use regex::Regex;

struct SanitizeRule {
    pattern: Regex,
    replacement: &'static str,
}

static RULES: Lazy<Vec<SanitizeRule>> = Lazy::new(|| {
    vec![
        // Processed transcript: <full text until end of line>
        SanitizeRule {
            pattern: Regex::new(r"(?m)(Processed transcript:)\s*.+$").unwrap(),
            replacement: "$1 [REDACTED]",
        },
        // LLM raw output: <full text until end of line>
        SanitizeRule {
            pattern: Regex::new(r"(?m)(LLM raw output:)\s*.+$").unwrap(),
            replacement: "$1 [REDACTED]",
        },
        // [Azure Streaming] Timeout reached, finalizing with transcript: <text>
        SanitizeRule {
            pattern: Regex::new(r"(?m)(finalizing with transcript:)\s*.+$").unwrap(),
            replacement: "$1 [REDACTED]",
        },
        // [Azure Streaming] Recognition stopped, final transcript: <text>
        SanitizeRule {
            pattern: Regex::new(r"(?m)(final transcript:)\s*.+$").unwrap(),
            replacement: "$1 [REDACTED]",
        },
        // LLM prompt: <full text until end of line>
        SanitizeRule {
            pattern: Regex::new(r"(?m)(LLM prompt:)\s*.+$").unwrap(),
            replacement: "$1 [REDACTED]",
        },
        // Webhook payload: <full text until end of line>
        SanitizeRule {
            pattern: Regex::new(r"(?m)(Webhook payload:)\s*.+$").unwrap(),
            replacement: "$1 [REDACTED]",
        },
        // Webhook URL: <url>, optionally wrapped in quotes
        SanitizeRule {
            pattern: Regex::new(r#"(?m)(Webhook URL:)\s*["']?https?://[^\s"']+["']?"#).unwrap(),
            replacement: "$1 [REDACTED_URL]",
        },
        // Connector token/credential/secret/api key: <credential>, optionally
        // wrapped in quotes. A quoted value may contain whitespace
        // (`Connector token: "Bearer <redacted>"`), so match the complete
        // quoted value before falling back to a bare token. Each quote style
        // gets two arms. The first consumes escape sequences, so a
        // JSON-encoded credential whose value contains a quote
        // (`"tok\"en"`) is taken whole. The second covers a value whose
        // closing quote never arrived -- a truncated log line, or one ending
        // in a lone backslash -- and takes the rest of the line, escapes
        // included: a tail that is both escaped and truncated
        // (`"tok\"en\`) has no closing quote for the first arm to reach, and
        // an arm that stopped at the escaped quote instead left `en\` of the
        // credential in the log.
        SanitizeRule {
            pattern: Regex::new(
                r#"(?m)(Connector (?:token|credential|secret|api[_-]?key):)\s*("(?:[^"\\]|\\.)*"|"[^\r\n]*|'(?:[^'\\]|\\.)*'|'[^\r\n]*|[^\s"']+)"#,
            )
            .unwrap(),
            replacement: "$1 [REDACTED]",
        },
        // Meeting transcript: <full text until end of line>
        SanitizeRule {
            pattern: Regex::new(r"(?m)(Meeting transcript:)\s*.+$").unwrap(),
            replacement: "$1 [REDACTED]",
        },
        // Translation source/result/content: <full text until end of line>
        SanitizeRule {
            pattern: Regex::new(r"(?m)(Translation (?:source|result|content):)\s*.+$").unwrap(),
            replacement: "$1 [REDACTED]",
        },
    ]
});

/// Never copy bytes that cannot be inspected by the text sanitizer into a
/// support bundle. A marker at the original archive path makes the omission
/// visible to someone inspecting the bundle, without exposing any raw bytes.
pub fn sanitize_log_bytes_for_export(input: &[u8]) -> String {
    match std::str::from_utf8(input) {
        Ok(text) => sanitize_log_content(text),
        Err(_) => {
            "[Log omitted: file is not valid UTF-8 and could not be sanitized.]\n".to_string()
        }
    }
}

pub fn sanitize_log_content(input: &str) -> String {
    let mut result = input.to_string();
    for rule in RULES.iter() {
        result = rule
            .pattern
            .replace_all(&result, rule.replacement)
            .into_owned();
    }
    redact_labeled_blocks(&result)
}

/// Labels whose payload may span multiple log lines. The regex rules above
/// only redact the label's own line (`.+` never matches `\n`), so a payload
/// continued on following lines would leak. This pass redacts the label line
/// and every continuation line until the next timestamped log record. A bare
/// `[` is not enough: a multiline payload can itself contain lines starting
/// with `[` (for example a formatted JSON array).
///
/// A received-transcript payload is redacted as a block too: malformed or
/// truncated JSON and fields other than `preview` may also contain text. This
/// deliberately sacrifices per-record length metadata rather than trying to
/// infer that an arbitrary logged payload contains only safe fields.
const BLOCK_LABELS: &[&str] = &[
    "Received transcript:",
    "Processed transcript:",
    "LLM raw output:",
    "finalizing with transcript:",
    "final transcript:",
    "LLM prompt:",
    "Webhook payload:",
    "Meeting transcript:",
    "Translation source:",
    "Translation result:",
    "Translation content:",
];

/// Only a complete timestamp, level, and target envelope starts a new record.
/// Date-like text in a payload is still a continuation, not a redaction boundary.
static LOG_RECORD_PREFIX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^\[[0-9]{4}-[0-9]{2}-[0-9]{2}\]\[[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?\]\[(?:ERROR|WARN|INFO|DEBUG|TRACE)\]\[[^\]\r\n]+\](?:[ \t]|$)")
        .expect("valid log record prefix")
});

fn is_log_record_start(line: &str) -> bool {
    LOG_RECORD_PREFIX.is_match(line)
}

fn earliest_label(line: &str) -> Option<usize> {
    BLOCK_LABELS
        .iter()
        .filter_map(|label| line.find(label).map(|pos| pos + label.len()))
        .min()
}

/// Tracks how far a JSON-shaped payload that opened on a label line has got.
/// A transcript can carry any characters, so a payload that is still inside a
/// string or a nested value can contain a line shaped like a log record. Such a
/// line is payload text, not a new record: ending the block there would print
/// the rest of the payload verbatim.
#[derive(Default)]
struct JsonPayload {
    started: bool,
    depth: i32,
    in_string: bool,
    escaped: bool,
}

impl JsonPayload {
    fn feed(&mut self, text: &str) {
        for character in text.chars() {
            if !self.started {
                if character.is_whitespace() {
                    continue;
                }
                if character != '{' && character != '[' {
                    return;
                }
                self.started = true;
            }
            if self.in_string {
                if self.escaped {
                    self.escaped = false;
                } else if character == '\\' {
                    self.escaped = true;
                } else if character == '"' {
                    self.in_string = false;
                }
                continue;
            }
            match character {
                '"' => self.in_string = true,
                '{' | '[' => self.depth += 1,
                '}' | ']' => self.depth -= 1,
                _ => {}
            }
        }
    }

    fn is_open(&self) -> bool {
        self.started && (self.in_string || self.depth > 0)
    }
}

fn redact_labeled_blocks(input: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut in_block = false;
    let mut payload = JsonPayload::default();
    // Keep CR characters and the final empty segment so benign CRLF/trailing
    // newlines round-trip byte-for-byte. str::lines() intentionally drops both.
    for line in input.split('\n') {
        if let Some(end) = earliest_label(line) {
            out.push(format!("{} [REDACTED]", &line[..end]));
            in_block = true;
            payload = JsonPayload::default();
            payload.feed(&line[end..]);
        } else if in_block {
            if is_log_record_start(line) && !payload.is_open() {
                in_block = false;
                out.push(line.to_string());
            } else {
                payload.feed("\n");
                payload.feed(line);
                out.push("[REDACTED]".to_string());
            }
        } else {
            out.push(line.to_string());
        }
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_sanitizes_valid_utf8_log_bytes() {
        let input = b"Processed transcript: private dictation\n";
        let result = sanitize_log_bytes_for_export(input);
        assert!(!result.contains("private dictation"));
        assert!(result.contains("[REDACTED]"));
    }

    #[test]
    fn export_omits_entire_invalid_utf8_log_even_when_secret_is_valid_ascii() {
        let input = b"Processed transcript: private dictation\n\xff";
        let result = sanitize_log_bytes_for_export(input);
        assert!(!result.contains("private dictation"));
        assert!(result.contains("omitted"));
        assert!(result.contains("UTF-8"));
    }

    #[test]
    fn test_redacts_assemblyai_transcript_preview() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] [AssemblyAI] Received transcript: {"length":142,"preview":"Hello this is a private dictation about my medical..."}"#;
        let result = sanitize_log_content(input);
        assert!(result.contains("Received transcript: [REDACTED]"));
        assert!(!result.contains("Hello this is a private"));
        assert!(!result.contains("length"));
    }

    #[test]
    fn test_redacts_deepgram_transcript_preview() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] [Deepgram] Received transcript: {"length":85,"preview":"Meeting notes for the quarterly review with clien..."}"#;
        let result = sanitize_log_content(input);
        assert!(result.contains("Received transcript: [REDACTED]"));
        assert!(!result.contains("Meeting notes"));
    }

    #[test]
    fn test_redacts_elevenlabs_transcript_preview() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] [ElevenLabs] Received transcript: {"length":200,"preview":"Dear doctor, I am writing to inform you about my ..."}"#;
        let result = sanitize_log_content(input);
        assert!(result.contains("Received transcript: [REDACTED]"));
        assert!(!result.contains("Dear doctor"));
    }

    #[test]
    fn test_redacts_azure_transcript_preview() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] [Azure] Received transcript: {"length":50,"preview":"Some sensitive text here"}"#;
        let result = sanitize_log_content(input);
        assert!(result.contains("Received transcript: [REDACTED]"));
        assert!(!result.contains("Some sensitive text here"));
    }

    #[test]
    fn test_redacts_new_server_transcript_preview() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] [NewServer] Received transcript: {"rawLength":100,"processedLength":95,"preview":"Private conversation content that should not appea..."}"#;
        let result = sanitize_log_content(input);
        assert!(result.contains("Received transcript: [REDACTED]"));
        assert!(!result.contains("Private conversation"));
    }

    #[test]
    fn test_redacts_processed_transcript() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Processed transcript: This is the full processed transcript that the user dictated and it contains sensitive information.";
        let result = sanitize_log_content(input);
        assert!(result.contains("Processed transcript: [REDACTED]"));
        assert!(!result.contains("sensitive information"));
    }

    #[test]
    fn test_redacts_azure_streaming_timeout_transcript() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] [Azure Streaming] Timeout reached, finalizing with transcript: Hello this is my private medical information";
        let result = sanitize_log_content(input);
        assert!(result.contains("finalizing with transcript: [REDACTED]"));
        assert!(!result.contains("private medical"));
    }

    #[test]
    fn test_redacts_azure_streaming_final_transcript() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] [Azure Streaming] Recognition stopped, final transcript: This is highly confidential dictation content";
        let result = sanitize_log_content(input);
        assert!(result.contains("final transcript: [REDACTED]"));
        assert!(!result.contains("highly confidential"));
    }

    #[test]
    fn test_preserves_non_sensitive_log_lines() {
        let input = "[2024-01-15][14:30:45.123][INFO][webview] Transcript pasted successfully";
        let result = sanitize_log_content(input);
        assert_eq!(result, input);
    }

    #[test]
    fn test_preserves_benign_line_boundaries() {
        for input in [
            "",
            "connected\n",
            "connected\r\nstopped\r\n",
            "first\n\nlast\n",
        ] {
            assert_eq!(sanitize_log_content(input), input);
        }
    }

    #[test]
    fn test_preserves_timing_logs() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] [AssemblyAI] Transcript timing: {"durationMs":1234}"#;
        let result = sanitize_log_content(input);
        assert_eq!(result, input);
    }

    #[test]
    fn test_handles_multiline_log_content() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] [Deepgram] Received transcript: {"length":85,"preview":"Secret meeting notes..."}
[2024-01-15][14:30:46.000][INFO][webview] Transcript pasted successfully
[2024-01-15][14:30:47.000][DEBUG][webview] Processed transcript: Another secret transcript here"#;
        let result = sanitize_log_content(input);
        assert!(!result.contains("Secret meeting"));
        assert!(!result.contains("Another secret"));
        assert!(result.contains("Transcript pasted successfully"));
    }

    #[test]
    fn test_redacts_llm_raw_output() {
        let input = r#"[2026-03-07][10:25:32.892][DEBUG][webview:debug@http://localhost:1420/node_modules/.vite/deps/@tauri-apps_plugin-log.js:71:12] LLM raw output: {"processedTranscription":"Testing, one, two, three."}"#;
        let result = sanitize_log_content(input);
        assert!(result.contains("LLM raw output: [REDACTED]"));
        assert!(!result.contains("Testing, one, two, three"));
    }

    #[test]
    fn test_redacts_llm_prompt() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] LLM prompt: Summarize the following meeting notes about Q4 budget planning...";
        let result = sanitize_log_content(input);
        assert!(result.contains("LLM prompt: [REDACTED]"));
        assert!(!result.contains("Q4 budget planning"));
    }

    #[test]
    fn test_redacts_webhook_payload() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] Webhook payload: {"event":"meeting.completed","data":{"id":"abc123"}}"#;
        let result = sanitize_log_content(input);
        assert!(result.contains("Webhook payload: [REDACTED]"));
        assert!(!result.contains("abc123"));
    }

    #[test]
    fn test_redacts_webhook_url() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Webhook URL: https://example.com/webhook/secret-endpoint";
        let result = sanitize_log_content(input);
        assert!(result.contains("Webhook URL: [REDACTED_URL]"));
        assert!(!result.contains("example.com"));
    }

    #[test]
    fn test_redacts_connector_token() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Connector token: connector-token-fixture-9f3k2m";
        let result = sanitize_log_content(input);
        assert!(result.contains("Connector token: [REDACTED]"));
        assert!(!result.contains("connector-token-fixture"));
    }

    #[test]
    fn test_redacts_quoted_webhook_url() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Webhook URL: \"https://example.com/webhook/secret-endpoint\"";
        let result = sanitize_log_content(input);
        assert!(result.contains("Webhook URL: [REDACTED_URL]"));
        assert!(!result.contains("example.com"));
    }

    #[test]
    fn test_redacts_quoted_connector_token() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Connector token: \"connector-token-fixture-9f3k2m\"";
        let result = sanitize_log_content(input);
        assert!(result.contains("Connector token: [REDACTED]"));
        assert!(!result.contains("connector-token-fixture"));
    }

    #[test]
    fn test_redacts_connector_credential() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Connector credential: super_secret_value_12345";
        let result = sanitize_log_content(input);
        assert!(result.contains("Connector credential: [REDACTED]"));
        assert!(!result.contains("super_secret_value"));
    }

    #[test]
    fn test_redacts_meeting_transcript() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Meeting transcript: Alice said the project deadline is next Friday and Bob agreed to deliver the API by Wednesday.";
        let result = sanitize_log_content(input);
        assert!(result.contains("Meeting transcript: [REDACTED]"));
        assert!(!result.contains("Alice said"));
    }

    #[test]
    fn test_redacts_translation_source() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Translation source: Bonjour, comment allez-vous aujourd'hui?";
        let result = sanitize_log_content(input);
        assert!(result.contains("Translation source: [REDACTED]"));
        assert!(!result.contains("Bonjour"));
    }

    #[test]
    fn test_redacts_translation_result() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Translation result: Hello, how are you today?";
        let result = sanitize_log_content(input);
        assert!(result.contains("Translation result: [REDACTED]"));
        assert!(!result.contains("how are you"));
    }

    #[test]
    fn test_redacts_multiline_meeting_transcript_block() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Meeting transcript: Alice said the deadline moves\nsecond line of the same transcript with secrets\nthird line\n[2024-01-15][14:30:46.000][INFO][webview] Transcript pasted successfully";
        let result = sanitize_log_content(input);
        assert!(result.contains("Meeting transcript: [REDACTED]"));
        assert!(!result.contains("Alice said"));
        assert!(!result.contains("second line"));
        assert!(!result.contains("third line"));
        assert!(result.contains("Transcript pasted successfully"));
    }

    #[test]
    fn test_redacts_multiline_translation_block() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Translation source: Bonjour\ncontinued source text\n[2024-01-15][14:30:46.000][DEBUG][webview] Translation result: Hello\ncontinued result text";
        let result = sanitize_log_content(input);
        assert!(result.contains("Translation source: [REDACTED]"));
        assert!(result.contains("Translation result: [REDACTED]"));
        assert!(!result.contains("Bonjour"));
        assert!(!result.contains("continued source"));
        assert!(!result.contains("continued result"));
    }

    #[test]
    fn test_empty_input() {
        assert_eq!(sanitize_log_content(""), "");
    }

    #[test]
    fn test_preserves_transcript_metadata_without_content() {
        let input = "[2024-01-15][14:30:45.123][INFO][webview] Storing transcription record";
        let result = sanitize_log_content(input);
        assert_eq!(result, input);
    }

    #[test]
    fn test_redacts_quoted_connector_token_with_whitespace() {
        let input =
            "[2024-01-15][14:30:45.123][DEBUG][webview] Connector token: \"Bearer sample-value\"";
        let result = sanitize_log_content(input);
        assert!(result.contains("Connector token: [REDACTED]"));
        assert!(!result.contains("sample-value"));
    }

    // A credential is logged from a JSON payload whenever the connector is
    // configured, so its value arrives already escaped. The rule used to stop at
    // the first quote, which is the escape, and left the rest of the secret.
    #[test]
    fn test_redacts_escaped_quote_inside_a_quoted_connector_token() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Connector token: \"sec\\\"ret-fixture-7k2m\"";
        let result = sanitize_log_content(input);
        assert!(result.contains("Connector token: [REDACTED]"));
        assert!(!result.contains("ret-fixture-7k2m"), "got: {result}");
        assert!(!result.contains("sec"), "got: {result}");
    }

    // The escape-aware arm stops at the closing quote, so a value whose text
    // ends in a lone backslash has no closing quote for it to reach and the
    // alternative arm takes over. What must not survive either way is the
    // credential itself.
    #[test]
    fn test_redacts_a_quoted_token_whose_value_ends_in_a_backslash() {
        let input =
            "[2026-01-15][14:30:45.123][DEBUG][webview] Connector token: \"trailing-fixture-9k2m\\";
        let result = sanitize_log_content(input);
        assert!(!result.contains("trailing-fixture-9k2m"), "got: {result}");
    }

    // The hard case is a tail that is both escaped and truncated. The closed
    // arm has no closing quote to reach, and the unterminated arm used to
    // stop at the escaped quote, so it redacted `"tok\` and left `en\` in
    // the log. Both halves of the credential have to go.
    #[test]
    fn test_redacts_an_escaped_quote_in_a_truncated_quoted_token() {
        // The fixture text must not share a substring with the label it sits
        // behind, or `contains` reports the label rather than the leak.
        for (label, input) in [
            (
                "double quoted",
                "Connector token: \"head-fixture-9k2m\\\"tail-fixture-4j7x\\",
            ),
            (
                "single quoted",
                "Connector token: 'head-fixture-9k2m\\'tail-fixture-4j7x\\",
            ),
        ] {
            let line = format!("[2026-01-15][14:30:45.123][DEBUG][webview] {input}");
            let result = sanitize_log_content(&line);
            assert!(
                !result.contains("head-fixture"),
                "{label} leaked the head: {result}"
            );
            assert!(
                !result.contains("tail-fixture"),
                "{label} leaked the tail: {result}"
            );
            assert!(
                result.contains("Connector token: [REDACTED]"),
                "{label} did not report the redaction: {result}"
            );
        }
    }

    #[test]
    fn redacts_through_a_record_shaped_line_while_a_json_payload_is_open() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] [Deepgram] Received transcript: {\"length\": 85, \"preview\": \"private head\nprivate continuation\n[2024-01-15][14:30:46.000][INFO][webview] more private text";
        let result = sanitize_log_content(input);
        assert!(!result.contains("private head"));
        assert!(!result.contains("private continuation"));
        assert!(!result.contains("more private text"));
    }

    #[test]
    fn a_forged_record_line_inside_an_open_payload_stays_redacted() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Received transcript: {\"preview\": \"secret\n[2024-01-15][14:30:46.000][INFO][webview] still secret\nmore secret";
        let result = sanitize_log_content(input);
        assert!(!result.contains("secret"));
        assert!(!result.contains("still secret"));
        assert!(!result.contains("more secret"));
    }

    #[test]
    fn a_record_after_a_closed_json_payload_is_preserved() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Received transcript: {\"preview\": \"secret\"}\n[2024-01-15][14:30:46.000][INFO][webview] Safe record";
        let result = sanitize_log_content(input);
        assert!(!result.contains("secret"));
        assert!(result.contains("Safe record"));
    }

    #[test]
    fn a_plain_text_payload_still_ends_at_the_next_record() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Meeting transcript: private text\n[2024-01-15][14:30:46.000][INFO][webview] Safe record";
        let result = sanitize_log_content(input);
        assert!(!result.contains("private text"));
        assert!(result.contains("Safe record"));
    }

    #[test]
    fn redacts_other_fields_in_received_transcript_payload() {
        let input = r#"[2024-01-15][14:30:45.123][DEBUG][webview] Received transcript: {"length":30,"preview":"secret preview","text":"secret full text"}"#;
        let result = sanitize_log_content(input);
        assert!(!result.contains("secret preview"));
        assert!(!result.contains("secret full text"));
    }

    #[test]
    fn test_redacts_pretty_printed_transcript_preview() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] [Deepgram] Received transcript: {\n  \"length\": 85,\n  \"preview\": \"Secret meeting notes\ncontinued on the next line\"\n}";
        let result = sanitize_log_content(input);
        assert!(!result.contains("Secret meeting notes"));
        assert!(!result.contains("continued on the next line"));
        assert!(!result.contains("length"));
    }

    #[test]
    fn test_bracket_continuation_line_stays_redacted() {
        let input = "[2024-01-15][14:30:45.123][DEBUG][webview] Meeting transcript: first secret line\n[\"second\", \"array-like\"] payload line\n[2024-01-15][14:30:46.000][INFO][webview] Transcript pasted successfully";
        let result = sanitize_log_content(input);
        assert!(!result.contains("first secret line"));
        assert!(!result.contains("array-like"));
        assert!(result.contains("Transcript pasted successfully"));
    }

    #[test]
    fn date_like_continuations_do_not_end_redaction() {
        for continuation in [
            "[2024-01-15][secret payload]",
            "[2024-01-15][14:30:45.123] secret payload",
            "[2024-01-15][14:30:45.123][INFO] secret payload",
            "[2024-01-15][14:30:45.123][INFO][webview]secret payload",
        ] {
            let input = format!(
                "[2024-01-15][14:30:45.123][DEBUG][webview] Meeting transcript: private\n{continuation}\n[2024-01-15][14:30:46.000][INFO][webview] Safe metadata"
            );
            let result = sanitize_log_content(&input);
            assert!(!result.contains("secret payload"));
            assert!(!result.contains("private"));
            assert!(result.contains("Safe metadata"));
        }
    }
}
