# Voice activation: keyword-spotting engine evaluation (issue 415)

Status: partial. This record covers one open-vocabulary keyword spotter, run offline on
the sandbox CPU with one synthetic neural test voice. No real-speaker corpus was tested.
It does not decide the production engine on its own, and it does not replace the hardware
measurements the spec requires.

## What was tested

- Engine: sherpa-onnx 2.0.3 (Python), `KeywordSpotter`, CPU, 1 thread, 16 kHz input.
- Model: a streaming zipformer KWS export committed to
  `RegularRabbit05/clipcord-voicemodel` (Apache-2.0 repository). Its `tokens.txt` and
  `bpe.model` match the published sherpa gigaspeech KWS files byte-for-byte
  (SHA-256 `fd2ded40…` and `c8a2a0ff…`). Its encoder and decoder are not the published
  gigaspeech files, so this is a different, custom-trained export on the same tokenizer.
  Its training data is not documented, which is a licensing and provenance gap to close
  before any production use.
- Voice: one generic English neural voice (`en`, not a Nigerian accent). Nigerian English
  could not be auditioned in this environment, so no accent claim is made.
- Clips: 6 labelled clips, 5 positive and 1 negative (a non-trigger sentence).

## Results (default score 2.0, threshold 0.25)

| Phrase | Clips | Detected |
| --- | --- | --- |
| Hey Maus (isolated and in a sentence) | 2 | 0 |
| Stop listening (isolated and in a sentence) | 2 | 2 |
| Clip that (isolated) | 1 | 1 |
| Negative sentence | 1 | 0 false hits |

Sweep over score {1, 2, 3} and threshold {0.1, 0.25, 0.5}: "Hey Maus" was never detected
(0 of 2 at every setting). The best recall was 3 of 5 positives, at score 1 or 2 with
threshold 0.1 or 0.25, with 0 false hits on the single negative clip. With 1 negative
clip, the false-alarm rate cannot be estimated.

## Performance (sandbox CPU, 1 thread, not a device measurement)

Real-time factor 0.03 to 0.06 for decoding a clip after warm-up. Memory and CPU on a
laptop or phone are not measured.

## Decision impact

- The default wake phrase "Hey Maus" is not reliable on this model, so a
  keyword-spotter-only design with this model would ship a broken default. The
  shipped detector uses the loopback transcription sidecar with phrase matching, as
  recorded in `docs/decisions/voice-activation.md`. This evaluation does not change
  that decision, and the sidecar path has not been measured here.
- Any KWS engine that replaces or supplements it needs a labelled corpus with real
  speakers, including Nigerian English, and a false-activation run over hours of
  non-trigger speech. Neither exists in this environment.

## Not done

- No Nigerian English speakers. No consented recordings are in the repository.
- No long-session false-activation run.
- No CPU or memory measurements on target hardware.
- No comparison with the shipped sidecar detector on the same clips.
