---
title: "Built-in styles"
description: "Polished, Verbatim, Email, Chat, Formal, Prompt, Bullets, Concise, Notes, and the five local styles. What each does and when to use it."
sidebar:
  order: 8
---

mausVoice ships these built-in writing styles. Select one in the style picker before dictating, assign it per app, or bind it to a style hotkey. During History retranscription, choose a style in the Retranscribe dialog; the selected style and language are applied to the existing row. See [Transcription history](../history/) for the workflow and its overwrite warning.

## Current built-in styles

- **Polished** fixes grammar, punctuation, formatting, filler, false starts, repetitions, spoken symbols, dates, and lists while instructing the model to preserve meaning and word choice. This is the default.
- **Verbatim** disables post-processing for that dictation. Replacement rules and symbol conversion in the normal dictation pipeline can still apply, but no style prompt is sent to a generative model.
- **Email** formats dictated content as a complete email with greeting, body, closing, and signature.
- **Chat** keeps messages casual and concise, like typing in a chat app.
- **Formal** rewrites in a polished, professional register suitable for documents and correspondence.
- **Prompt** condenses rambling dictation into a concise one-to-three-sentence, intent-preserving prompt ready to paste into an AI assistant.
- **Bullets** turns separate ideas into a scannable bulleted list.
- **Concise** removes unnecessary words while preserving all important meaning.
- **Notes** organizes dictated content into compact notes, decisions, and next steps.

## Local styles

These five styles are styled by the on-device engine. They run on your computer at any dictation length, in Local mode and in API mode alike, and they never make a provider request.

- **Local standard** cleans up speech, spelling, grammar and punctuation, then formats the result as prose.
- **Local cleanup** fixes speech, spelling and grammar without changing your wording.
- **Local casual** cleans up a message and keeps it casual and short.
- **Local professional** cleans up the dictation in a professional register, expanding contractions.
- **Local custom** runs the cleanup, register and format options you choose in **Settings → AI and processing → AI post processing → Local**.

Each of these styles has its own options in the Local panel, and the panel's live preview shows what the selected style does to a sentence before you dictate with it. A local style is a promise about where the text goes, so selecting one sends no text to a post-processing provider even while API mode is selected. Transcription is a separate setting, and choosing a local style does not change where audio is transcribed. A prompt-only custom style is the one thing Local mode cannot run, because it needs a provider.

## Deprecated styles

Older installations may still show a deprecated built-in such as Light, Casual, Business, Punny, or Disabled when it remains referenced by user or app preferences. Deprecated styles stay visible only while something references them. New choices should use the current set or a custom style.

## Verbatim vs. turning post-processing off

Verbatim and globally turning **AI post processing** Off both avoid the generative rewrite, but their scope differs: Verbatim is a selectable style, so another app or the next manual selection can still use post-processing. The global Off setting disables rewriting for every style.

## Local styling for short dictations

Polished, Chat, Concise, Formal, and Prompt have deterministic local transforms. When post-processing is on and an English dictation is at most two sentences, about thirty words, and under two hundred characters, those transforms style it directly instead of calling the provider, so the result is instant and the post-processing step runs on the computer. The transform handles filler, false starts, repetitions, self-corrections, spoken symbols and domains, spoken dates, times, numbers, currency and percentages, and capitalizes day and month names. Longer dictations, and dictations in another language or in Auto-detect, still use the provider for these five styles, which is where grammar rewriting and restructuring happen. A local style is different: it always runs on the device, at any length, even while API mode is selected. Turn this off under **Settings → AI and processing → Fast styling for short dictations**.

## Output accuracy

Model output for Polished, Email, Chat, and custom styles is probabilistic. Compare Raw and final text in History before trusting a style with legal wording, code, names, dates, or quotations.
