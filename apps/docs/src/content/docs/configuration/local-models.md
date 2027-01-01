---
title: "Local model management"
description: "Download, validate, select, and remove the local speech models used by the transcription sidecar."
sidebar:
  order: 3
---

Choose **Settings → AI and processing → AI transcription → Local**. Opening this panel starts the relevant loopback sidecar, discovers devices, and validates each model file. Every model remains listed; use its **Download** button before selecting it. Progress includes percentage and bytes when the server supplies a total.

| UI label                   | ID                  | Displayed download |
| -------------------------- | ------------------- | -----------------: |
| Whisper Tiny               | `tiny`              |              77 MB |
| Whisper Base               | `base`              |             148 MB |
| Whisper Small              | `small`             |             488 MB |
| Whisper Medium             | `medium`            |            1.53 GB |
| Whisper Large v3 Turbo     | `turbo`             |              1.6 GB |
| Whisper Large v3           | `large`             |             3.1 GB |
| NVIDIA Canary 1B           | `canary-1b`         |            1.03 GB |
| NVIDIA Parakeet CTC 0.6B   | `parakeet-ctc-0.6b` |             613 MB |
| NVIDIA Parakeet TDT 0.6B   | `parakeet-tdt-0.6b` |             670 MB |
| SenseVoice (Multilingual)  | `sense-voice`       |             226 MB |

The table follows the order the panel lists models in, smallest Whisper file first and the NVIDIA and sherpa models after it.

The panel is one searchable catalogue. The search field filters the list as you type, and the header states how many models the current filter shows. Every row carries the same visible facts so two models can be compared without opening anything: the name and family mark, a one-line description or, on a machine the model is a poor fit for, a warning in its place, and two columns that rank speed and accuracy across the catalogue. The search also matches the model id, its family, the runtime that loads it, its displayed size, and the languages it covers, so `onnx` or `English` narrows the list even though those words are not printed in the row. Language labels are searched in the interface language, so the same query has to be typed in the language the app is set to. The speed and accuracy ranking is relative and comes from each model's documented strengths. It is not a benchmark, because the app ships no timing table for these models.

The right column prints either the file size or the state the sidecar reported, never both, and the words are `Checking`, `Verifying`, `Downloading...`, `Paused`, `Deleting...`, `Downloaded`, `Unchecked`, `Failed`, `Won't run` or `Check failed`. Only a model that is not installed shows its size in that column; an installed one shows `Downloaded`, and the row marks the selected model with a check after the name. A row offers only the action that applies in its state, so a downloading model offers pause and cancel instead of download, and an installed model offers delete. A failure keeps its raw backend message behind a **Details** disclosure rather than printing it in the row. If the sidecar cannot answer at all, the panel says the local models could not be read and offers a **Retry** button, instead of leaving every row on `Checking`.

See [Local speech models](./local-speech-models/) for a side-by-side of the Whisper and ONNX families and a walkthrough of pause, resume, and cancel during downloads.

The three NVIDIA models run through ONNX Runtime (Parakeet CTC/TDT 0.6B and Canary 1B). **SenseVoice** (`sense-voice`) is a sherpa-onnx multilingual INT8 bundle (`model.int8.onnx` + `tokens.txt`, ~226 MB). The six Whisper files run through whisper.cpp and come from the `ggerganov/whisper.cpp` Hugging Face repository. Each ONNX/sherpa model ships a primary graph plus companion files; the sidecar groups them under one download job and only marks the model ready once every artifact is present. Whisper files sit directly in `transcription-models/`, while ONNX artifacts live in per-model subdirectories. The public Hindi2Hinglish Apex checkpoint is a Transformers BF16 `model.safetensors`, not a whisper.cpp GGML `.bin`, so it is not offered in Local mode. All local model files are shared by the CPU and GPU sidecars, and upgrades migrate files from the previous app-data `models/` directory automatically.

A model is selectable only when its status says both downloaded and valid. Validation loads the model through its runtime (whisper.cpp for GGML, ONNX Runtime for Parakeet/Canary, sherpa-onnx for SenseVoice), so a corrupt or incompatible file is not treated as ready. The runtime also attempts to download an active missing model automatically, but doing that at dictation start can create a long, poorly timed wait; download and verify it in Settings first.

**Delete** removes the model file (or, for ONNX and sherpa-onnx models, the model's artifact directory). If the deleted model was selected, the app picks a replacement from its own preference order, which tries the low-latency CPU models before the Whisper sizes, so the replacement is not always the first valid row on screen. The row that becomes active shows as selected. If none remains, download one before the next dictation. Keep more free space than the displayed file size for partial downloads, companion artifacts, and filesystem overhead.

## Manual placement (advanced)

The Settings panel downloads every supported file and validates it before it is selectable. If the network blocks the built-in download, an air-gapped machine needs an offline archive, or a custom build must point at a private mirror, place the files directly under `transcription-models/` and restart the app. The runtime rescans the directory on launch and runs the same validation as a download, so a misplaced, truncated, or wrong-format file is not marked ready.

The parent directory is the Tauri app data directory. Production uses bundle id `com.mausinc.desktop`; the standard `pnpm dev:*` workflow uses `com.mausinc.desktop.local`, so normal development and release do not share files. The alternate `tauri.dev.conf.json` configuration instead uses `com.mausinc.desktop.dev`.

| OS      | `transcription-models/` parent                                                        |
| ------- | ------------------------------------------------------------------------------------- |
| macOS   | `~/Library/Application Support/com.mausinc.desktop/transcription-models/`             |
| Windows | `%APPDATA%\com.mausinc.desktop\transcription-models\` (resolve with `echo %APPDATA%`) |
| Linux   | `~/.local/share/com.mausinc.desktop/transcription-models/`                            |

Whisper files go straight into that directory. They are opened by their `ggml` filename rather than by the model ID, so the file must be named exactly as the table below shows; any other name is treated as missing.

| UI label               | ID       | Expected filename         |
| ---------------------- | -------- | ------------------------- |
| Whisper Tiny           | `tiny`   | `ggml-tiny.bin`           |
| Whisper Base           | `base`   | `ggml-base.bin`           |
| Whisper Small          | `small`  | `ggml-small.bin`          |
| Whisper Medium         | `medium` | `ggml-medium.bin`         |
| Whisper Large v3       | `large`  | `ggml-large-v3.bin`       |
| Whisper Large v3 Turbo | `turbo`  | `ggml-large-v3-turbo.bin` |

ONNX and sherpa-onnx models ship multiple artifacts, so each gets its own subdirectory named after the model ID. The sidecar marks the model ready only after the required graph, tokenizer or vocabulary, and other companion files are present together. For SenseVoice, place both `model.int8.onnx` and `tokens.txt` in `transcription-models/sense-voice/`. Downloading from the Settings panel handles this grouping; manual placement must keep every artifact in the same subdirectory, or validation will keep failing.

Sources: the `ggerganov/whisper.cpp` Hugging Face repository for Whisper files, published NVIDIA ONNX checkpoints for Parakeet and Canary, and the sherpa-onnx SenseVoice checkpoint. The model id, expected filename, and required artifacts are defined in `packages/rust_transcription/src/models.rs`. After placing files, open **Settings → AI and processing → AI transcription → Local** and confirm the row's status reads both downloaded and valid before selecting it for the next dictation.
