# Whisper thread benchmark for #435

Date: 2026-12-03
Issue: #435

## Environment

- Linux x86-64, AMD EPYC 9B14, 4 logical cores, 2 physical cores, about 13 GB available.
- whisper.cpp through whisper-rs 0.15.1, CPU backend, GGML Tiny and Base models.
- Release build of `rust-transcription-cpu`.
- `RUST_TRANSCRIPTION_INFERENCE_THREADS` set to 1, 2 and 4.
- `RUST_TRANSCRIPTION_PRINT_TIMINGS=1` enabled the stage timings.
- `RUST_TRANSCRIPTION_INFERENCE_TIMEOUT_MS=600000` for the 40.7 s clip so the
  default 75 s bound did not abort the benchmark. The bounded-return check used
  the default.

## Command

```bash
python3 packages/rust_transcription/benchmark.py \
  packages/rust_transcription/assets/audio.wav \
  --model tiny --threads 1,2,4 --json /tmp/bench-tiny-40s.json \
  --binary-dir packages/rust_transcription/target/release \
  --models-dir /path/to/ggml/models
```

The same command with `--model base` produced the Base row.

## Results on 40.7 s audio

| Model | Threads | Inference | Encoder | Decoder | CPU | Peak RSS |
| --- | --- | --- | --- | --- | --- | --- |
| Tiny | 1 | 4544 ms | 121 ms | 4422 ms | 82% | 278 MB |
| Tiny | 2 | 2522 ms | 71 ms | 2450 ms | 132% | 279 MB |
| Tiny | 4 | 2502 ms | 62 ms | 2440 ms | 244% | 278 MB |
| Base | 1 | 9496 ms | 128 ms | 9368 ms | 85% | 387 MB |
| Base | 2 | 5238 ms | 72 ms | 5165 ms | 158% | 387 MB |
| Base | 4 | 5775 ms | 63 ms | 5712 ms | 280% | 388 MB |

## Bounded return on a 2.8 s clip, default 75 s timeout

| Model | Threads | Inference | Encoder | Decoder | CPU | Peak RSS |
| --- | --- | --- | --- | --- | --- | --- |
| Tiny | 2 | 985 ms | 9 ms | 975 ms | 176% | 223 MB |
| Base | 2 | 2107 ms | 6 ms | 2101 ms | 187% | 335 MB |

Both models returned well inside the bound. No stall and no timeout.

## Reading

- Tiny improves from 4544 ms to 2522 ms at 2 threads and is flat at 4.
- Base improves from 9496 ms to 5238 ms at 2 threads and regresses to 5775 ms
  at 4. This host has 2 physical cores, so 4 threads oversubscribe it, which
  matches the issue's hypothesis about a 2-core AVX-only CPU.
- The encoder is 2 to 3 percent of inference for both models. The decoder
  dominates, so thread count matters most for decode.
- Peak RSS is about 278 MB for Tiny and 387 MB for Base.

## Windows hand-off

The reporter's i5-3337U Windows machine is the remaining runtime check. Run the
same command with `--threads 1,2,4` on Tiny and Base and attach the JSON. The
harness reports the encoder and decoder split from the first whisper progress
callback, so the Windows run gets the same fields.
