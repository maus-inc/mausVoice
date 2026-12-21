---
title: "Onboarding walkthrough"
description: "Understand each first-run decision and how to revisit it later."
sidebar:
  order: 6
---

Onboarding guides you from first launch to a verified first dictation. You can go backward using **Back** or by selecting any completed step in the progress bar, skip optional steps, resume interrupted setup, and revisit every choice later in **Settings**.

## What onboarding covers

The desktop build initializes a local personal profile automatically. Legacy hosted login is retained in the tree but is not an active authentication path, and no mausVoice cloud account is required.

The reachable first-run flow is:

1. **Welcome.** Start setup from the local-first welcome screen. No email address, password, or hosted account is required.
2. **Name.** Enter a first name and optional last name for your local profile. Both fields are editable with keyboard, mouse, or touch.
3. **Processing.** Choose **On your device** (local models) or **Your own API key** (cloud providers) before entering any credentials.
   - In local mode, mausVoice inspects your device hardware and recommends a fitting model with explicit download, pause, resume, cancel, delete, and retry controls. Nothing downloads in the background without your action.
   - In API mode, existing saved keys are detected for reuse, and you can select any supported provider or open the quick Deepgram and Groq setup. Contextual disclosures note whether audio streams as you speak or uploads in chunks, and note when AI post-processing or Assistant Mode sends text to a cloud provider.
4. **API keys (conditional).** Shown when you pick API mode without a usable saved key, or when you open the quick Deepgram and Groq setup. Deepgram provides live streaming transcription; Groq provides batch transcription, AI post-processing, and Assistant Mode. You can keep existing keys or skip straight to the next step without a confirmation prompt when no unsaved input is entered.
5. **Permissions (macOS).** Dedicated **Microphone access** and **Accessibility** screens explain why each permission is needed, show the live grant state (including denied and restricted states), provide **Check again** and **Open System Settings** actions, and let you retry the keyboard listener if Accessibility is granted but global capture has not started. Windows and Linux proceed directly to the shortcut test because their permission models differ.
6. **Shortcut test.** Confirm that the hold-to-dictate shortcut responds, or record a new combination. Displays listener health warnings and retry controls when global capture is unavailable or running in compatibility mode, and notes that system-reserved keys cannot be captured.
7. **Microphone test.** Pick an input device and check that the waveform reacts to your voice. Shows signal detection, quiet-microphone hints, Bluetooth latency notes, missing-device warnings, and retry controls on capture errors.
8. **Practice dictation.** Try a real dictation inside the Message or Email practice tab. Typing manually does not mark this step verified; only a real completed dictation satisfies the check. You receive explicit feedback for empty, failed, cancelled, or model-not-ready states, and can select **Skip tutorial** cleanly (recorded separately from completion).

## Changing a decision later

Open **Settings** from the bottom of the left navigation. **Microphone**, **Hotkey shortcuts**, **AI transcription**, and **AI post processing** reopen each choice individually. Local model downloads are managed inside **AI transcription**.
