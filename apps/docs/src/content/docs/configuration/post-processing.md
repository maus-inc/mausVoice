---
title: "AI post-processing"
description: "Configure the optional rewrite stage without conflating it with speech recognition."
sidebar:
  order: 5
---

Open **Settings → AI and processing → AI post processing**. The mode selector offers **API**, **Local** and **Off**.

With **API**, select a generative provider key and model where that provider supports model choice. mausVoice sends the raw transcript plus applicable style instructions and context to that endpoint and uses the returned text as the processed result.

With **Local**, no transcript text leaves the computer. The on-device engine runs for a supported style at any dictation length, not only the short window used in API mode. It removes fillers, stutters and spoken corrections, fixes common spelling, grammar and punctuation, writes spoken numbers, dates, currency, symbols and emoji, protects URLs, code, identifiers, numbers and dictionary terms, and formats prose, email, chat, bullets, numbered lists, notes or a prompt. Built-in and local styles all run this way. A custom prompt style needs a model, so Local mode leaves the transcript unchanged and says why. The rules currently support English and return the raw transcript for other languages rather than applying English rules to them.

With **Off**, no generative rewrite runs on new transcripts. Built-in and local styles still run the on-device engine. This is the deterministic choice for exact quotations, code-like content, provider isolation, or diagnosing speech-to-text quality. Custom prompt styles are left unchanged with a warning.

Turning post-processing off does not turn styles off. Polished, Email, Chat, Formal, Prompt, Bullets, Concise, Notes and the Local styles each run a fixed transform on this computer, with no network call. The local versions tidy the text: they fix punctuation, filler words and paragraph breaks, and Email lifts a greeting and a sign-off. They do not rewrite a sentence the way a provider does. Custom and organization styles are prompts, so only a provider can apply them. **Fast styling for short dictations** is hidden in Local and Off modes, because Local handles every length and Off has no provider call to skip. It decides whether a short dictation skips the provider call in API mode.

Local styles are real styles in the picker, so Manual mode and per-app assignments apply to them. The **Local custom** style takes its options from the profile editor in this dialog: format, register, concision, correction strictness, contractions, regional spelling, paragraph behaviour and the cleanup categories. These options live on this device and are not part of a provider prompt.

Post-processing can improve punctuation and structure, but it can also omit, reinterpret, or invent text. Styles should explicitly preserve names, numbers, URLs, and uncertainty when those details matter. Always compare raw and processed history during setup.

When the styling model returns a list of edits and one of them cannot be applied to the transcript, the whole edit batch is discarded rather than inserted half-applied. The complete raw transcript stays in History, nothing is pasted, and a notification explains why. If the same History item fails this way three times, mausVoice retranscribes its audio once, with the same style and language as the failed run, and updates the existing History item instead of creating a second one.

A transcription provider and post-processing provider need not be the same. A Groq entry, for example, can participate in supported tasks, while Deepgram is exposed as the quick streaming transcription key. The active key in each task-specific dialog determines the route.
