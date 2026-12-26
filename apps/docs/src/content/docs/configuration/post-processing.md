---
title: "AI post-processing"
description: "Configure the optional rewrite stage without conflating it with speech recognition."
sidebar:
  order: 5
---

Open **Settings → AI and processing → AI post processing**. The mode selector offers **API**, **Local**, and **Off**.

With **API**, select a generative provider key and model where that provider supports model choice. mausVoice sends the raw transcript plus applicable style instructions and context to that endpoint and uses the returned text as the processed result.

With **Local**, the on-device writing engine styles every supported dictation, whatever its length. It makes no network request and never sends the transcript to a provider, even when a provider key is configured. Built-in styles and local profiles run in full. A prompt-only custom style has no deterministic local implementation, so Local mode returns the raw transcript and says the style needs a provider. The local rules are English-specific, so a dictation in another language is returned unchanged with the same kind of notice.

Each built-in writing style has a local profile you can adjust, and Verbatim stays unchanged. The options cover cleanup categories, grammar and spelling, register, concision, contractions, regional spelling, and paragraph behaviour. You can also create named local profiles that start from a built-in style. They appear in the same style picker as the built-ins, so Manual and Based on app mode select them the same way. A local profile has no prompt and is stored only on this computer. Selecting one runs it on this computer even while API is selected, because there is no prompt to send.

With **Off**, no generative rewrite runs on new transcripts. This is the deterministic choice for exact quotations, code-like content, provider isolation, or diagnosing speech-to-text quality.

Turning post-processing off does not turn styles off. Polished, Email, Chat, Formal, Prompt, Bullets, Concise, and Notes each run a fixed transform on this computer, with no network call. Local mode runs the fuller engine for the same styles and for local profiles. The settings page says so without listing them. These local versions tidy the text: they fix punctuation, filler words and paragraph breaks, and Email lifts a greeting and a sign-off. They do not rewrite a sentence the way a provider does. Custom and organization styles are prompts, so only a provider can apply them. With post-processing off, they take the raw transcript. **Fast styling for short dictations** is hidden in this state. It decides whether a short dictation skips the provider call, and there is no provider call left to skip.

Post-processing can improve punctuation and structure, but it can also omit, reinterpret, or invent text. Styles should explicitly preserve names, numbers, URLs, and uncertainty when those details matter. Always compare raw and processed history during setup.

When the styling model returns a list of edits and one of them cannot be applied to the transcript, the whole edit batch is discarded rather than inserted half-applied. The complete raw transcript stays in History, nothing is pasted, and a notification explains why. If the same History item fails this way three times, mausVoice retranscribes its audio once, with the same style and language as the failed run, and updates the existing History item instead of creating a second one.

A transcription provider and post-processing provider need not be the same. A Groq entry, for example, can participate in supported tasks, while Deepgram is exposed as the quick streaming transcription key. The active key in each task-specific dialog determines the route.
