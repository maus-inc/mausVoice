---
title: "Aldea, ElevenLabs, xAI, DeepSeek, Cerebras, and AssemblyAI"
description: "Use the remaining registered providers with their exact task, model, transport, and test behavior."
sidebar:
  order: 11
---

These providers use the standard one-key form, but support different tasks. Task filtering matters more than a successful key test.

## Transcription providers

### Aldea

Aldea is batch transcription only. mausVoice sends raw WAV bytes to `https://api.aldea.ai/v1/listen` with Bearer authentication, using 60-second segments, five-second overlaps, and batches of three concurrent calls. The selected dictation language is forwarded as a `language` query parameter (`zh`, `zh-CN`, `en`, etc.); selecting **Auto** omits the parameter so Aldea chooses. The dictionary prompt is still not forwarded. Its key test sends an empty body and treats either success or HTTP 400 as evidence that the endpoint was reached, so validate with real speech too.

### ElevenLabs

Normal dictation obtains a single-use token, opens the `scribe_v2_realtime` WebSocket, and sends base64 PCM16 audio with VAD commits. It reports committed segments for optional real-time output and waits up to six seconds for finalization. If streaming cannot start or confirm completion, mausVoice may recover through ElevenLabs' stored-audio batch route for the same take; it records a warning and does not switch providers.

Stored-clip/batch transcription uses the current `scribe_v2` model, with the same 60/5-second segmentation policy as other batch providers. The key test calls the ElevenLabs user endpoint, not either speech model. Both the key test, single-use-token request, and batch upload use the desktop HTTP transport rather than browser fetch.

### xAI

xAI uses its native STT WebSocket for normal dictation: it waits for the provider's ready event, sends raw PCM audio, and confirms completion on `transcript.done`. If the live route cannot start or confirm the full result, mausVoice can recover the same take through xAI's batch API and records a warning. The batch endpoint is the dedicated, model-less `/v1/stt` route, so mausVoice does not display or send the obsolete `grok-stt` model value. It posts multipart WAV audio in 60-second overlapping batches, enables text formatting, passes a specific language when selected, and appends the required file field last. **Test** lists xAI models, so make a real transcription after it passes. xAI also has speech-generation utilities in the shared package, but mausVoice's current provider registry advertises this key for transcription, not as a post-processing model.

### AssemblyAI

AssemblyAI uses its dedicated v3 streaming WebSocket, with the API key in the connection query. It streams PCM16 audio, can emit committed segments for real-time output, and waits up to two seconds for finalization. If streaming cannot start or confirm completion, mausVoice may recover through AssemblyAI's stored-audio batch route for the same take and records a warning rather than switching providers. The live session does not expose a model picker; model selection applies to stored-audio batch transcription.

AssemblyAI's test lists transcripts from `/v2/transcript`; it can succeed without exercising the streaming endpoint. Stored-audio **Retranscribe** uses an AssemblyAI batch implementation that uploads each 60-second segment to `/v2/upload`, creates a `/v2/transcript`, and polls until completion through the desktop HTTP transport. The batch route accepts an optional speech model. Selecting `universal-3-5-pro` sends `speech_models: ["universal-3-5-pro", "universal-2"]` so audio in a language outside the flagship's 18-language set still falls back; selecting `universal-2` sends it alone; leaving the field empty omits the parameter to use AssemblyAI's default. The legacy `best` and `nano` tiers are migrated to their current successors, and unknown model IDs are rejected up front rather than silently falling back.

### Soniox

Soniox uses a native realtime WebSocket with a short-lived token and streams PCM audio during recording. Final tokens are assembled into the transcript; provider endpoint-control markers are not included as spoken text. mausVoice currently has no Soniox batch route, so an unavailable or unconfirmed live session does not switch to another provider or submit a separate batch request. **Test** exercises the connection/readiness path, not a full transcription; verify with a short, non-sensitive dictation.

### Speechmatics

Speechmatics uses its Realtime WebSocket with a temporary JWT, sends PCM audio, and ends a take with the provider's `EndOfStream` / `EndOfTranscript` handshake. If the live route cannot start or confirm the complete result, mausVoice can attempt same-provider batch recovery from the retained recording and records a warning. It does not switch services. A successful connection test does not prove language, quota, or account entitlement for a full transcription.

## Generative providers

**DeepSeek** and **Cerebras** appear in post-processing and Assistant lists, not transcription. DeepSeek retired the old `deepseek-chat` and `deepseek-reasoner` aliases; mausVoice now defaults to `deepseek-v4-flash`, falls back to the current V4 Flash and Pro IDs, and queries `/models` for the account's live catalog. Cerebras defaults to `gpt-oss-120b`, uses its chat-completions endpoint, and also tests and discovers models by listing them. Its fallback contains the current public `gpt-oss-120b` and `gemma-4-31b` IDs. A model returned by either provider remains usable even when it was released after this mausVoice build.

All hosted routes send task data off-device and remain subject to provider billing, retention, model access, limits, and policies. Test with short non-sensitive content before relying on a route, and never include an API key in diagnostics.
