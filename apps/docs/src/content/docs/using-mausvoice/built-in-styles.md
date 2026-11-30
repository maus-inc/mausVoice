---
title: "Built-in styles"
description: "Polished, Verbatim, Email, Chat, Formal, Prompt, Bullets, Concise, and Notes. What each does and when to use it."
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
- **Local standard** runs the on-device engine as prose. It cleans speech, spelling, grammar and punctuation, then formats paragraphs.
- **Local cleanup** runs the on-device engine but keeps your wording. It does not apply concision or register rewrites.
- **Local casual** runs the on-device engine and formats a casual chat message.
- **Local professional** runs the on-device engine, expands contractions and rewrites casual wording in a professional register.
- **Local custom** runs the on-device engine with the options set in AI post processing settings.

## Deprecated styles

Older installations may still show a deprecated built-in such as Light, Casual, Business, Punny, or Disabled when it remains referenced by user or app preferences. Deprecated styles stay visible only while something references them. New choices should use the current set or a custom style.

## Verbatim vs. turning post-processing off

Verbatim and globally turning **AI post processing** Off both avoid the generative rewrite, but their scope differs: Verbatim is a selectable style, so another app or the next manual selection can still use post-processing. The global Off setting disables rewriting for every style.

## On-device styling

Every built-in style and every Local style runs on the computer with the local engine. In **Local** post-processing mode the engine handles any dictation length and no transcript leaves the machine. In **API** mode, Polished, Chat, Concise, Formal and Prompt still run locally for a short English dictation of at most two sentences, about thirty words and under two hundred characters, so the result is instant. Turn that shortcut off under **Settings → AI and processing → Fast styling for short dictations**.

The engine protects URLs, email addresses, file paths, code, identifiers, numbers, currencies, dates, acronyms, quoted text and your dictionary terms. It removes fillers, stutters and spoken corrections, fixes common spelling, grammar, article and punctuation mistakes, writes spoken numbers, dates, times, currency, percentages, symbols and emoji, and formats bullet, numbered, notes, email and chat output. It is conservative by design: an unsure correction is left out rather than guessed.

The local rules support English. A dictation in another language, or in Auto-detect, keeps the raw transcript instead of receiving English edits. The engine never invents content and never shortens a dictation by chunking it.

## Output accuracy

Model output for Polished, Email, Chat, and custom styles is probabilistic. Compare Raw and final text in History before trusting a style with legal wording, code, names, dates, or quotations.
