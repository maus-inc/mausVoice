---
title: "Provider overview"
description: "Match the current provider forms and dispatch routes to transcription, post-processing, and Assistant tasks."
sidebar:
  order: 1
---

mausVoice filters credentials by task. "Available for transcription" means audio can be routed there; "available for generation" means the shared text-generation path can power post-processing and the API-backed Assistant. It does not mean every model from that company supports both.

| Provider label    |             Transcription             |     Generation      | Required connection fields                              |
| ----------------- | :-----------------------------------: | :-----------------: | ------------------------------------------------------- |
| Groq              |              Yes, batch              |         Yes         | API key                                                 |
| OpenAI            |       Yes, Realtime or batch          |         Yes         | API key                                                 |
| Aldea             |              Yes, batch              |         No          | API key                                                 |
| AssemblyAI        |       Yes, live session and batch    |         No          | API key                                                 |
| ElevenLabs        |       Yes, live session and batch    |         No          | API key                                                 |
| Deepgram          |       Yes, live session and batch    |         No          | API key                                                 |
| Gladia            |       Yes, live session and batch    |         No          | API key                                                 |
| OpenRouter        |              Yes, batch              |         Yes         | API key                                                 |
| Ollama            |                  No                  |         Yes         | Base URL; optional key                                  |
| OpenAI Compatible | Batch; optional configured Realtime  |         Yes         | Base URL; optional key; `/v1` choice                    |
| Azure             |       Yes, live session and batch    | Yes as Azure OpenAI | Speech region or OpenAI endpoint, plus the matching key |
| DeepSeek          |                  No                  |         Yes         | API key                                                 |
| Gemini            |         Yes, Live or batch           |         Yes         | API key                                                 |
| Claude            |                  No                  |         Yes         | API key                                                 |
| Cerebras          |                  No                  |         Yes         | API key                                                 |
| Speaches          |       Realtime when supported; else batch |      No       | Base URL and transcription model                        |
| xAI Grok          |       Yes, live session and batch    |         No          | API key                                                 |
| Soniox            |           Yes, live session          |         No          | API key                                                 |
| Speechmatics      |       Yes, live session and batch    |         No          | API key                                                 |
| Custom WebSocket  |        Yes, configured streaming     |         No          | WebSocket URL, protocol config, optional API key         |

"Live session" describes microphone transport during recording. AssemblyAI, Deepgram, ElevenLabs, Gladia, xAI, and Speechmatics can emit committed segments into mausVoice's optional [real-time output](../using-mausvoice/real-time-output/). OpenAI, Gemini, and Speaches use their Realtime/Live routes only for supported model or endpoint selections; OpenAI-compatible streaming requires an explicit protocol configuration. Soniox streams recognized text but does not currently have a batch route in mausVoice. Live providers with a corresponding batch route, including Azure, can use same-provider recovery when a stream cannot confirm completion.

## Capability filter and dispatcher agreement

The capability filter and transcription dispatcher agree: every provider surfaced for transcription has an implemented route. Ollama is intentionally generative-only. mausVoice preserves its post-processing and Assistant capabilities but does not expose speech-to-text through it (stock Ollama has no transcription endpoint), so it is not offered under **AI transcription**. For providers with both live and batch routes, an unconfirmed stream may be recovered through the same provider's batch path; mausVoice does not silently switch services. A stale selection without a transcription route is treated as unselected and falls back to **Local** transcription with a warning instead of failing silently.

## Selection and tests

Each task stores its own mode, credential ID, and model field. Reusing one Groq, OpenAI, Gemini, or compatible credential does not couple those selections. Azure also changes its form and network API by task.

Integration tests are provider-specific smoke checks. Some list models; others submit a tiny generation, call an account endpoint, open a speech connection, or hit a health endpoint. A green result does not promise access to the chosen model, remaining quota, a supported language, real-time segments, or a particular provider privacy policy. Follow it with a short non-sensitive request in the actual task.

Choose **Local** instead of a provider record for bundled Whisper transcription. "Self-hosted" applies only to the endpoint you operate; review HTTP versus HTTPS, authentication, logs, and network exposure yourself.
