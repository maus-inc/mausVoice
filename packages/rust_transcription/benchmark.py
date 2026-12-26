#!/usr/bin/env python3
"""Benchmark CPU vs GPU transcription using the rust_transcription sidecar."""

import argparse
import json
import os
import platform
import re
import signal
import struct
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

PACKAGE_DIR = Path(__file__).resolve().parent
DEFAULT_BINARY_DIR = PACKAGE_DIR / "target" / "release"
DEFAULT_MODELS_DIR = PACKAGE_DIR.parent.parent / "models"

CPU_PORT = 7771
GPU_PORT = 7772

# The shared URL validator lives under scripts/ (a sibling of packages/).
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from urlcheck import assert_http_url  # noqa: E402


def load_wav(path: Path) -> tuple[list[float], int]:
    """Load a WAV file into mono float samples and its sample rate."""
    with wave.open(str(path), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        sample_rate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())

    n_samples = len(raw) // sampwidth
    if sampwidth == 2:
        pcm = struct.unpack(f"<{n_samples}h", raw)
        samples = [s / 32767.0 for s in pcm]
    elif sampwidth == 4:
        pcm = struct.unpack(f"<{n_samples}i", raw)
        samples = [s / 2147483647.0 for s in pcm]
    else:
        raise ValueError(f"Unsupported sample width: {sampwidth}")

    if n_channels > 1:
        mono = []
        for i in range(0, len(samples), n_channels):
            mono.append(sum(samples[i : i + n_channels]) / n_channels)
        samples = mono

    return samples, sample_rate


def load_audio(path: Path) -> tuple[list[float], int]:
    """Load an audio file (WAV, or pydub-supported formats) into mono float samples and sample rate."""
    if path.suffix.lower() == ".wav":
        return load_wav(path)

    try:
        from pydub import AudioSegment
    except ImportError:
        sys.exit("pydub is required for non-WAV files: pip install pydub")

    seg = AudioSegment.from_file(str(path)).set_channels(1)
    raw = seg.raw_data
    n_samples = len(raw) // seg.sample_width
    pcm = struct.unpack(f"<{n_samples}h", raw)
    samples = [s / 32767.0 for s in pcm]
    return samples, seg.frame_rate


def wait_for_health(port: int, timeout: float = 15.0) -> dict:
    """Poll the sidecar /health endpoint until it responds or the timeout expires."""
    deadline = time.time() + timeout
    url = f"http://127.0.0.1:{port}/health"
    assert_http_url(url)
    while time.time() < deadline:
        try:
            with urlopen(url, timeout=2) as resp:  # nosec B310 -- loopback URL, scheme validated by assert_http_url
                return json.load(resp)
        except (URLError, OSError):
            time.sleep(0.2)
    raise TimeoutError(f"Sidecar on port {port} did not become healthy in {timeout}s")


def start_sidecar(
    binary: Path,
    port: int,
    models_dir: Path,
    extra_env: dict[str, str] | None = None,
    log_path: Path | None = None,
) -> subprocess.Popen:
    """Launch the sidecar binary with the given port and wait for it to become healthy."""
    env = {
        **os.environ,
        "RUST_TRANSCRIPTION_HOST": "127.0.0.1",
        "RUST_TRANSCRIPTION_PORT": str(port),
        "RUST_TRANSCRIPTION_MODELS_DIR": str(models_dir),
        **(extra_env or {}),
    }
    if log_path is not None:
        with open(log_path, "wb") as log_file:
            proc = subprocess.Popen(
                [str(binary)],
                env=env,
                stdout=log_file,
                stderr=subprocess.STDOUT,
            )
    else:
        proc = subprocess.Popen(
            [str(binary)],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    try:
        wait_for_health(port)
    except TimeoutError:
        proc.kill()
        proc.wait()
        raise
    return proc


def stop_sidecar(proc: subprocess.Popen):
    """Terminate the sidecar process gracefully, killing it if it does not exit in time."""
    proc.send_signal(signal.SIGTERM)
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


def transcribe(port: int, samples: list[float], sample_rate: int, model: str, device_id: str | None = None) -> dict:
    """POST audio samples to the sidecar transcription endpoint and return the result with round-trip time."""
    payload = json.dumps({
        "model": model,
        "samples": samples,
        "sampleRate": sample_rate,
        "language": "en",
        "initialPrompt": None,
        "deviceId": device_id,
    }).encode("utf-8")

    req = Request(
        f"http://127.0.0.1:{port}/v1/transcriptions",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    assert_http_url(req.full_url)

    start = time.time()
    with urlopen(req, timeout=600) as resp:  # nosec B310 -- loopback URL, scheme validated by assert_http_url
        result = json.load(resp)
    result["roundTripMs"] = round((time.time() - start) * 1000)
    return result


def run_benchmark(audio_path: Path, binary_dir: Path, models_dir: Path, model: str, modes: list[str]):
    """Run CPU/GPU transcription benchmarks over the given audio file and print a comparison."""
    print(f"Loading {audio_path.name}...")
    samples, sample_rate = load_audio(audio_path)
    duration = len(samples) / sample_rate
    print(f"  {len(samples)} samples, {sample_rate} Hz, {duration:.2f}s\n")

    results = []

    if "cpu" in modes:
        cpu_bin = binary_dir / "rust-transcription-cpu"
        if not cpu_bin.exists():
            sys.exit(f"CPU binary not found: {cpu_bin}\nBuild with: cargo build --release --bin rust-transcription-cpu")

        print("Starting CPU sidecar...")
        proc = start_sidecar(cpu_bin, CPU_PORT, models_dir)
        try:
            print("Transcribing (CPU)...")
            result = transcribe(CPU_PORT, samples, sample_rate, model)
            results.append(("CPU", "CPU", result))
            print(f"  {result['durationMs']}ms server / {result['roundTripMs']}ms round-trip")
            print(f"  Text: {result['text']}\n")
        finally:
            stop_sidecar(proc)

    if "gpu" in modes:
        gpu_bin = binary_dir / "rust-transcription-gpu"
        if not gpu_bin.exists():
            sys.exit(f"GPU binary not found: {gpu_bin}\nBuild with: cargo build --release --bin rust-transcription-gpu --features gpu")

        print("Starting GPU sidecar...")
        proc = start_sidecar(gpu_bin, GPU_PORT, models_dir)
        try:
            devices_url = f"http://127.0.0.1:{GPU_PORT}/v1/devices"
            assert_http_url(devices_url)
            with urlopen(devices_url, timeout=5) as devices_fh:  # nosec B310 -- loopback URL, scheme validated by assert_http_url
                devices_resp = json.load(devices_fh)
            devices = devices_resp["devices"]
            print(f"  Devices: {', '.join(d['name'] + ' (' + d['id'] + ')' for d in devices)}\n")

            for device in devices:
                print(f"Transcribing (GPU - {device['name']})...")
                result = transcribe(GPU_PORT, samples, sample_rate, model, device["id"])
                results.append(("GPU", f"{device['name']} ({device['id']})", result))
                print(f"  {result['durationMs']}ms server / {result['roundTripMs']}ms round-trip")
                print(f"  Text: {result['text']}\n")
        finally:
            stop_sidecar(proc)

    print("=" * 70)
    print(f"{'Mode':<6} {'Device':<30} {'Inference':>10} {'Round-trip':>11}  Text")
    print("-" * 70)
    for mode, device, result in results:
        text = result["text"][:40] + "..." if len(result["text"]) > 40 else result["text"]
        print(f"{mode:<6} {device:<30} {result['durationMs']:>8}ms {result['roundTripMs']:>9}ms  {text}")

    if len(results) >= 2:
        cpu_results = [r for r in results if r[0] == "CPU"]
        gpu_results = [r for r in results if r[0] == "GPU"]
        if cpu_results and gpu_results:
            cpu_ms = cpu_results[0][2]["durationMs"]
            best_gpu = min(r[2]["durationMs"] for r in gpu_results)
            print(f"\nGPU speedup: {cpu_ms / best_gpu:.2f}x ({cpu_ms}ms -> {best_gpu}ms)")


def system_info() -> dict:
    """Describe the machine the benchmark ran on, so results stay comparable."""
    info = {
        "platform": platform.platform(),
        "machine": platform.machine(),
        "processor": platform.processor(),
        "logicalCpus": os.cpu_count(),
    }
    try:
        cpuinfo = Path("/proc/cpuinfo").read_text(encoding="utf-8")
        model = re.search(r"^model name\s*:\s*(.+)$", cpuinfo, re.MULTILINE)
        if model:
            info["cpuModel"] = model.group(1).strip()
        cores = re.findall(
            r"^physical id\s*:\s*(\d+)[\s\S]*?^core id\s*:\s*(\d+)",
            cpuinfo,
            re.MULTILINE,
        )
        if cores:
            info["physicalCores"] = len(set(cores))
    except OSError:
        pass
    return info


def read_proc_metrics(pid: int) -> dict:
    """Read CPU ticks and peak resident memory for a process from procfs."""
    metrics = {}
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
        fields = stat.rsplit(")", 1)[1].split()
        metrics["cpuTicks"] = int(fields[11]) + int(fields[12])
    except (OSError, IndexError, ValueError):
        pass
    try:
        status = Path(f"/proc/{pid}/status").read_text(encoding="utf-8")
        peak = re.search(r"^VmHWM:\s+(\d+) kB", status, re.MULTILINE)
        if peak:
            metrics["peakRssKb"] = int(peak.group(1))
    except OSError:
        pass
    return metrics


def available_memory_kb() -> int | None:
    """Return MemAvailable in kB on Linux, or None when the host does not expose it."""
    try:
        meminfo = Path("/proc/meminfo").read_text(encoding="utf-8")
        match = re.search(r"^MemAvailable:\s+(\d+) kB", meminfo, re.MULTILINE)
        return int(match.group(1)) if match else None
    except OSError:
        return None


def thermal_info() -> dict:
    """Return thermal-zone temperatures and CPU frequencies where Linux exposes them."""
    result = {}
    try:
        temps = [
            int(path.read_text(encoding="utf-8").strip()) / 1000
            for path in Path("/sys/class/thermal").glob("thermal_zone*/temp")
        ]
        if temps:
            result["thermalMaxC"] = max(temps)
    except (OSError, ValueError):
        pass
    freqs = []
    for path in Path("/sys/devices/system/cpu").glob("cpu*/cpufreq/scaling_cur_freq"):
        try:
            freqs.append(int(path.read_text(encoding="utf-8").strip()) / 1000)
        except (OSError, ValueError):
            pass
    if freqs:
        result["cpuFreqMhz"] = {"min": min(freqs), "max": max(freqs)}
    return result


ANSI_ESCAPE = re.compile(r"\x1b\[[0-9;]*m")


def parse_timings(log_text: str) -> dict:
    """Extract the sidecar's stage timings and whisper's encoder/decoder split."""

    text = ANSI_ESCAPE.sub("", log_text)

    def number(pattern: str) -> float | None:
        match = re.search(pattern, text)
        return float(match.group(1)) if match else None

    def first_number(*patterns: str) -> float | None:
        for pattern in patterns:
            value = number(pattern)
            if value is not None:
                return value
        return None

    return {
        "logThreads": number(r"threads=(\d+)"),
        "deviceMs": number(r"device_ms=(\d+)"),
        "contextMs": number(r"context_ms=(\d+)"),
        "stateMs": number(r"state_ms=(\d+)"),
        "inferenceMs": number(r"inference_ms=(\d+)"),
        "encodeMs": first_number(r"encoder_ms=(\d+)", r"encode time\s*=\s*([\d.]+)\s*ms"),
        "decodeMs": first_number(r"decoder_ms=(\d+)", r"decode time\s*=\s*([\d.]+)\s*ms"),
        "whisperTotalMs": number(r"total time\s*=\s*([\d.]+)\s*ms"),
    }


def run_thread_sweep(
    audio_path: Path,
    binary_dir: Path,
    models_dir: Path,
    model: str,
    threads_list: list[int],
    json_path: Path | None,
) -> None:
    """Run the same audio and model once per inference thread count and record diagnostics."""
    cpu_bin = binary_dir / "rust-transcription-cpu"
    if not cpu_bin.exists():
        sys.exit(
            f"CPU binary not found: {cpu_bin}\n"
            "Build with: cargo build --release --bin rust-transcription-cpu"
        )

    print(f"Loading {audio_path.name}...")
    samples, sample_rate = load_audio(audio_path)
    duration = len(samples) / sample_rate
    print(f"  {len(samples)} samples, {sample_rate} Hz, {duration:.2f}s\n")

    results = []
    for threads in threads_list:
        fd, log_name = tempfile.mkstemp(prefix=f"transcription-{threads}t-", suffix=".log")
        os.close(fd)
        log_path = Path(log_name)
        print(f"Starting CPU sidecar with {threads} inference thread(s)...")
        proc = start_sidecar(
            cpu_bin,
            CPU_PORT,
            models_dir,
            extra_env={
                "RUST_TRANSCRIPTION_INFERENCE_THREADS": str(threads),
                "RUST_TRANSCRIPTION_PRINT_TIMINGS": "1",
            },
            log_path=log_path,
        )
        try:
            before = read_proc_metrics(proc.pid)
            available_before = available_memory_kb()
            started = time.time()
            response = transcribe(CPU_PORT, samples, sample_rate, model)
            wall_seconds = time.time() - started
            after = read_proc_metrics(proc.pid)
        finally:
            stop_sidecar(proc)

        log_text = ""
        for _ in range(30):
            log_text = log_path.read_text(encoding="utf-8", errors="replace")
            if "whisper inference finished" in log_text:
                break
            time.sleep(0.1)
        if os.environ.get("BENCHMARK_KEEP_LOG") != "1":
            log_path.unlink(missing_ok=True)
        timings = parse_timings(log_text)
        if timings["inferenceMs"] is None:
            timings["inferenceMs"] = response["durationMs"]
        cpu_seconds = None
        if "cpuTicks" in before and "cpuTicks" in after:
            ticks = after["cpuTicks"] - before["cpuTicks"]
            clock_ticks = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
            cpu_seconds = ticks / clock_ticks
        results.append(
            {
                "threads": threads,
                "wallMs": round(wall_seconds * 1000),
                "serverMs": response["durationMs"],
                "cpuPercent": (
                    round(cpu_seconds / wall_seconds * 100, 1)
                    if cpu_seconds is not None and wall_seconds > 0
                    else None
                ),
                "peakRssMb": (
                    round(after["peakRssKb"] / 1024, 1)
                    if "peakRssKb" in after
                    else None
                ),
                "availableMemoryMb": (
                    round(available_before / 1024, 1)
                    if available_before is not None
                    else None
                ),
                **timings,
            }
        )
        print(f"  server {response['durationMs']}ms, {timings['inferenceMs']}ms inference\n")

    report = {
        "system": system_info(),
        "thermal": thermal_info(),
        "audio": str(audio_path),
        "model": model,
        "results": results,
    }
    print("=" * 90)
    print(
        f"{'Threads':>7} {'Inference':>10} {'Encoder':>9} {'Decoder':>9} "
        f"{'CPU %':>7} {'Peak RSS':>9} {'Available':>10}"
    )
    print("-" * 90)
    for row in results:
        print(
            f"{row['threads']:>7} {row['inferenceMs'] or 0:>9.0f}ms "
            f"{row['encodeMs'] or 0:>8.0f}ms {row['decodeMs'] or 0:>8.0f}ms "
            f"{row['cpuPercent'] or 0:>6.1f}% {row['peakRssMb'] or 0:>8.1f}MB "
            f"{row['availableMemoryMb'] or 0:>9.1f}MB"
        )
    print("=" * 90)

    if json_path is not None:
        json_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(f"Wrote {json_path}")


def main():
    """Parse CLI arguments and run the benchmark."""
    parser = argparse.ArgumentParser(description="Benchmark CPU vs GPU transcription")
    parser.add_argument("audio", type=Path, help="Path to audio file (WAV, MP3, etc.)")
    parser.add_argument("--model", default="tiny", help="Whisper model name (default: tiny)")
    parser.add_argument("--binary-dir", type=Path, default=DEFAULT_BINARY_DIR, help="Directory containing sidecar binaries")
    parser.add_argument("--models-dir", type=Path, default=DEFAULT_MODELS_DIR, help="Directory containing downloaded model files")
    parser.add_argument("--mode", choices=["cpu", "gpu", "both"], default="both", help="Which mode(s) to benchmark (default: both)")
    parser.add_argument(
        "--threads",
        default=None,
        help="Comma-separated inference thread counts to sweep on CPU, for example 1,2,4",
    )
    parser.add_argument(
        "--json",
        type=Path,
        default=None,
        help="Write the thread sweep report to this JSON file",
    )
    args = parser.parse_args()

    if not args.audio.exists():
        sys.exit(f"Audio file not found: {args.audio}")

    if args.threads:
        try:
            threads_list = [int(value) for value in args.threads.split(",") if value.strip()]
        except ValueError:
            sys.exit(f"--threads expects comma-separated integers, got {args.threads!r}")
        if not threads_list:
            sys.exit("--threads needs at least one integer")
        run_thread_sweep(
            args.audio,
            args.binary_dir,
            args.models_dir,
            args.model,
            threads_list,
            args.json,
        )
        return

    modes = ["cpu", "gpu"] if args.mode == "both" else [args.mode]
    run_benchmark(args.audio, args.binary_dir, args.models_dir, args.model, modes)


if __name__ == "__main__":
    main()
