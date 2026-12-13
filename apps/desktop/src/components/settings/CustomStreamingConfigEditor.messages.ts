import { defineMessages } from "react-intl";

/** Static descriptors keep every editor string extractable for the locale catalogs. */
export const customStreamingEditorMessages = defineMessages({
  invalidSavedConfig: {
    id: "the_saved_configuration_is_not_valid_json_correct_it_below_t",
    defaultMessage:
      "The saved configuration is not valid JSON. Correct it below to return to the structured editor.",
  },
  rawConfigLabel: {
    id: "streaming_configuration_json",
    defaultMessage: "Streaming configuration (JSON)",
  },
  invalidJson: {
    id: "enter_valid_json_before_saving_or_testing_this_provider",
    defaultMessage: "Enter valid JSON before saving or testing this provider.",
  },
  validJsonHelp: {
    id: "valid_json_data_only_credentials_belong_in_the_api_key_field",
    defaultMessage:
      "Valid JSON data only; credentials belong in the API key field.",
  },
  editorIntro: {
    id: "configure_the_connection_authentication_audio_event_mapping",
    defaultMessage:
      "Configure the connection, authentication, audio, event mapping, and finalization in sections. Payload editors accept JSON data, never code.",
  },
  connectionTitle: { id: "1_connection", defaultMessage: "1. Connection" },
  connectionDescription: {
    id: "secure_endpoint_query_parameters_headers_timeout_and_startup",
    defaultMessage:
      "Secure endpoint, query parameters, headers, timeout and startup retries.",
  },
  providerDisplayName: {
    id: "provider_display_name",
    defaultMessage: "Provider display name",
  },
  websocketUrl: { id: "websocket_url", defaultMessage: "WebSocket URL" },
  connectionTimeout: {
    id: "connection_timeout_ms",
    defaultMessage: "Connection timeout (ms)",
  },
  connectionTimeoutRange: {
    id: "1_000_to_60_000_ms",
    defaultMessage: "1,000 to 60,000 ms",
  },
  startupRetryAttempts: {
    id: "startup_retry_attempts",
    defaultMessage: "Startup retry attempts",
  },
  startupRetryHelp: {
    id: "0_to_5_retries_before_recording_setup_fails",
    defaultMessage: "0 to 5 retries before recording setup fails",
  },
  retryDelay: { id: "retry_delay_ms", defaultMessage: "Retry delay (ms)" },
  retryDelayHelp: {
    id: "100_to_10_000_ms_increases_with_each_retry",
    defaultMessage: "100 to 10,000 ms; increases with each retry",
  },
  queryParameters: {
    id: "non_secret_query_parameters",
    defaultMessage: "Non-secret query parameters",
  },
  customHeaders: {
    id: "non_secret_custom_headers",
    defaultMessage: "Non-secret custom headers",
  },
  authenticationTitle: {
    id: "2_authentication",
    defaultMessage: "2. Authentication",
  },
  authenticationDescription: {
    id: "the_secret_comes_from_this_provider_s_encrypted_api_key_fiel",
    defaultMessage:
      "The secret comes from this provider's encrypted API-key field.",
  },
  authenticationMethod: {
    id: "authentication_method",
    defaultMessage: "Authentication method",
  },
  noAuthentication: {
    id: "no_authentication",
    defaultMessage: "No authentication",
  },
  bearerAuthorization: {
    id: "bearer_authorization",
    defaultMessage: "Bearer authorization",
  },
  namedApiKeyHeader: {
    id: "named_api_key_header",
    defaultMessage: "Named API-key header",
  },
  queryParameterToken: {
    id: "query_parameter_token",
    defaultMessage: "Query-parameter token",
  },
  websocketSubprotocolToken: {
    id: "websocket_subprotocol_token",
    defaultMessage: "WebSocket subprotocol token",
  },
  shortLivedTokenExchange: {
    id: "short_lived_token_exchange",
    defaultMessage: "Short-lived token exchange",
  },
  authenticationHeaderName: {
    id: "authentication_header_name",
    defaultMessage: "Authentication header name",
  },
  authenticationQueryParameter: {
    id: "authentication_query_parameter",
    defaultMessage: "Authentication query parameter",
  },
  subprotocolPrefix: {
    id: "subprotocol_prefix",
    defaultMessage: "Subprotocol prefix",
  },
  apiKeyAppendHelp: {
    id: "the_api_key_is_encrypted_at_rest_and_decrypted_for_the_webso",
    defaultMessage:
      "The API key is encrypted at rest and decrypted for the WebSocket subprotocol; it is not shown in settings.",
  },
  tokenExchangeWarning: {
    id: "the_saved_api_key_is_sent_as_bearer_authorization_to_this_ht",
    defaultMessage:
      "The saved API key is sent as Bearer authorization to this HTTPS token endpoint, and its response token is sent only to the configured WebSocket endpoint using the selected target.",
  },
  tokenEndpoint: {
    id: "token_endpoint_https",
    defaultMessage: "Token endpoint (HTTPS)",
  },
  tokenResponsePath: {
    id: "token_response_json_path",
    defaultMessage: "Token response JSON path",
  },
  tokenRequestPayload: {
    id: "token_request_json_payload",
    defaultMessage: "Token request JSON payload",
  },
  websocketTokenTarget: {
    id: "websocket_token_target",
    defaultMessage: "WebSocket token target",
  },
  namedHeader: { id: "named_header", defaultMessage: "Named header" },
  queryParameter: { id: "query_parameter", defaultMessage: "Query parameter" },
  tokenHeaderName: {
    id: "token_header_name",
    defaultMessage: "Token header name",
  },
  tokenQueryParameter: {
    id: "token_query_parameter",
    defaultMessage: "Token query parameter",
  },
  tokenSubprotocolPrefix: {
    id: "token_subprotocol_prefix",
    defaultMessage: "Token subprotocol prefix",
  },
  tokenRequestTimeout: {
    id: "token_request_timeout_ms",
    defaultMessage: "Token request timeout (ms)",
  },
  tokenRequestTimeoutRange: {
    id: "1_000_to_60_000_ms",
    defaultMessage: "1,000 to 60,000 ms",
  },
  tokenPrivacyNotice: {
    id: "the_api_key_is_kept_in_encrypted_key_storage_then_sent_using",
    defaultMessage:
      "The API key is kept in encrypted key storage, then sent using the selected authentication method. Query authentication puts it in the WebSocket URL; subprotocol authentication sends it in the handshake. Credentials are not copied into the static configuration or application logs.",
  },
  modelAudioTitle: {
    id: "3_model_and_audio",
    defaultMessage: "3. Model and audio",
  },
  modelAudioDescription: {
    id: "model_hints_and_supported_audio_formats_are_sent_to_the_conf",
    defaultMessage:
      "Model hints and supported audio formats are sent to the configured service.",
  },
  modelIdentifier: {
    id: "model_identifier",
    defaultMessage: "Model identifier",
  },
  languageHint: { id: "language_hint", defaultMessage: "Language hint" },
  languageHintHelp: {
    id: "use_the_provider_s_language_code_or_auto_if_supported",
    defaultMessage: "Use the provider's language code, or auto if supported.",
  },
  transcriptionPrompt: {
    id: "transcription_prompt",
    defaultMessage: "Transcription prompt",
  },
  commaSeparatedKeywords: {
    id: "keywords_comma_separated",
    defaultMessage: "Keywords (comma separated)",
  },
  audioSampleRate: {
    id: "audio_sample_rate_hz",
    defaultMessage: "Audio sample rate (Hz)",
  },
  audioSampleRateHelp: {
    id: "8_000_to_48_000_hz_audio_is_resampled_before_transmission",
    defaultMessage:
      "8,000 to 48,000 Hz; audio is resampled before transmission.",
  },
  audioFrameMode: {
    id: "audio_frame_mode",
    defaultMessage: "Audio frame mode",
  },
  binaryWebsocketFrames: {
    id: "binary_websocket_frames",
    defaultMessage: "Binary WebSocket frames",
  },
  base64AudioJson: {
    id: "base64_audio_in_json",
    defaultMessage: "Base64 audio in JSON",
  },
  audioEncoding: { id: "audio_encoding", defaultMessage: "Audio encoding" },
  littleEndianPcm16: {
    id: "little_endian_pcm16",
    defaultMessage: "Little-endian PCM16",
  },
  wavWrappedPcm16: {
    id: "wav_wrapped_pcm16",
    defaultMessage: "WAV-wrapped PCM16",
  },
  audioChunkDuration: {
    id: "audio_chunk_duration_ms",
    defaultMessage: "Audio chunk duration (ms)",
  },
  audioChunkDurationRange: {
    id: "20_to_1_000_ms",
    defaultMessage: "20 to 1,000 ms",
  },
  audioMessageType: {
    id: "audio_message_type",
    defaultMessage: "Audio message type",
  },
  base64AudioJsonPath: {
    id: "json_field_path_for_base64_audio",
    defaultMessage: "JSON field path for base64 audio",
  },
  initializationTitle: {
    id: "4_session_initialization",
    defaultMessage: "4. Session initialization",
  },
  initializationDescription: {
    id: "optional_json_sent_after_the_websocket_is_connected_an_empty",
    defaultMessage:
      "Optional JSON sent after the WebSocket is connected; an empty object sends nothing.",
  },
  initializationPayload: {
    id: "initialization_payload",
    defaultMessage: "Initialization payload",
  },
  audioTransmissionTitle: {
    id: "5_audio_transmission",
    defaultMessage: "5. Audio transmission",
  },
  audioTransmissionDescription: {
    id: "configure_an_optional_keepalive_message_audio_queues_are_bou",
    defaultMessage:
      "Configure an optional keepalive message. Audio queues are bounded to protect microphone capture.",
  },
  keepalive: { id: "keepalive", defaultMessage: "Keepalive" },
  disabled: { id: "disabled", defaultMessage: "Disabled" },
  websocketPing: { id: "websocket_ping", defaultMessage: "WebSocket ping" },
  textMessage: { id: "text_message", defaultMessage: "Text message" },
  jsonMessage: { id: "json_message", defaultMessage: "JSON message" },
  keepaliveInterval: {
    id: "keepalive_interval_ms",
    defaultMessage: "Keepalive interval (ms)",
  },
  keepaliveIntervalRange: {
    id: "5_000_to_300_000_ms",
    defaultMessage: "5,000 to 300,000 ms",
  },
  keepalivePayload: {
    id: "keepalive_payload",
    defaultMessage: "Keepalive payload",
  },
  transcriptMappingTitle: {
    id: "6_transcript_mapping",
    defaultMessage: "6. Transcript mapping",
  },
  transcriptMappingDescription: {
    id: "map_provider_events_to_interim_final_error_and_completion_se",
    defaultMessage:
      "Map provider events to interim, final, error and completion semantics.",
  },
  eventTypeJsonPath: {
    id: "event_type_json_path",
    defaultMessage: "Event type JSON path",
  },
  readyEventValue: {
    id: "ready_event_value",
    defaultMessage: "Ready event value",
  },
  interimEventValue: {
    id: "interim_event_value",
    defaultMessage: "Interim event value",
  },
  interimTextJsonPath: {
    id: "interim_text_json_path",
    defaultMessage: "Interim text JSON path",
  },
  finalEventValue: {
    id: "final_event_value",
    defaultMessage: "Final event value",
  },
  finalTextJsonPath: {
    id: "final_text_json_path",
    defaultMessage: "Final text JSON path",
  },
  finalTextHandling: {
    id: "final_text_handling",
    defaultMessage: "Final text handling",
  },
  appendFinalizedSegments: {
    id: "append_finalized_segments",
    defaultMessage: "Append finalized segments",
  },
  replaceTranscript: {
    id: "replace_the_transcript",
    defaultMessage: "Replace the transcript",
  },
  optionalSegmentIdJsonPath: {
    id: "optional_segment_id_json_path",
    defaultMessage: "Optional segment ID JSON path",
  },
  optionalTimestampJsonPath: {
    id: "optional_timestamp_json_path",
    defaultMessage: "Optional timestamp JSON path",
  },
  completionEventValue: {
    id: "completion_event_value",
    defaultMessage: "Completion event value",
  },
  errorEventValue: {
    id: "error_event_value",
    defaultMessage: "Error event value",
  },
  errorMessageJsonPath: {
    id: "error_message_json_path",
    defaultMessage: "Error message JSON path",
  },
  finalizationTitle: {
    id: "7_finalization",
    defaultMessage: "7. Finalization",
  },
  finalizationDescription: {
    id: "send_an_optional_stop_message_and_wait_for_the_configured_co",
    defaultMessage:
      "Send an optional stop message and wait for the configured completion event or timeout.",
  },
  finalizationPayload: {
    id: "finalization_payload_null_sends_nothing",
    defaultMessage: "Finalization payload (null sends nothing)",
  },
  finalizationCompletionEvent: {
    id: "finalization_completion_event",
    defaultMessage: "Finalization completion event",
  },
  finalizationTimeout: {
    id: "finalization_timeout_ms",
    defaultMessage: "Finalization timeout (ms)",
  },
  finalizationTimeoutRange: {
    id: "1_000_to_120_000_ms",
    defaultMessage: "1,000 to 120,000 ms",
  },
});

export const customStreamingEditorMessagesByCopy = new Map(
  Object.values(customStreamingEditorMessages).map((message) => [
    message.defaultMessage,
    message,
  ]),
);
