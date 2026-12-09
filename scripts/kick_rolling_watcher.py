#!/usr/bin/env python3
"""Multi-channel Kick rolling watcher.

Watches one or more Kick channels, starts rolling segmented recordings when
live, detects simple event signals, and saves rewind clips.

This is intentionally practical for the MVP:
- official Kick API can be added via KICK_APP_ACCESS_TOKEN
- fallback uses yt-dlp because Kick web/API often blocks unauthenticated calls
- ffmpeg records rolling 10s chunks with stream copy
- analyzer detects audio spikes and manual trigger marker files
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROLLING_ROOT = ROOT / "recordings" / "rolling"
RAW_EVENT_ROOT = ROOT / "clips" / "raw_events"
MARKER_ROOT = ROOT / "tmp" / "markers"
TMP_ROOT = ROOT / "tmp" / "watcher"


@dataclass
class SegmentScore:
    path: Path
    mean_volume: float | None = None
    max_volume: float | None = None
    size_bytes: int = 0
    triggered: bool = False
    reason: str = ""


@dataclass
class ChannelState:
    slug: str
    process: subprocess.Popen | None = None
    live_title: str = ""
    stream_url: str = ""
    rolling_dir: Path = field(default_factory=Path)
    seen_segments: set[Path] = field(default_factory=set)
    last_event_at: float = 0.0


def run_json(cmd: list[str], timeout: int = 30) -> dict | None:
    try:
        p = subprocess.run(cmd, text=True, capture_output=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if p.returncode != 0 or not p.stdout.strip():
        return None
    try:
        return json.loads(p.stdout)
    except json.JSONDecodeError:
        # yt-dlp sometimes outputs multiple JSON lines; use first valid line.
        for line in p.stdout.splitlines():
            try:
                return json.loads(line)
            except json.JSONDecodeError:
                continue
    return None


def ytdlp_info(slug: str) -> dict | None:
    url = f"https://kick.com/{slug}"
    return run_json(["yt-dlp", "-J", "--no-warnings", url], timeout=45)


def ytdlp_stream_url(slug: str) -> str | None:
    url = f"https://kick.com/{slug}"
    try:
        p = subprocess.run(
            ["yt-dlp", "-g", "-f", "b", "--no-warnings", url],
            text=True,
            capture_output=True,
            timeout=45,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if p.returncode != 0:
        return None
    lines = [line.strip() for line in p.stdout.splitlines() if line.strip().startswith("http")]
    return lines[0] if lines else None


def get_live_info(slug: str) -> tuple[bool | None, str, str]:
    """Return (is_live, title, stream_url)."""
    # Official Kick API support can be plugged in here once app token exists.
    # For now, yt-dlp is the reliable live metadata+HLS extractor on this machine.
    info = ytdlp_info(slug)
    if not isinstance(info, dict) or not info:
        return None, "", ""
    is_live = bool(info.get("is_live")) or info.get("live_status") == "is_live"
    if not is_live and info.get("is_live") is not False and info.get("live_status") not in {"not_live", "was_live", "post_live", "is_upcoming"}:
        return None, "", ""
    title = info.get("title") or slug
    stream_url = ""
    if is_live:
        stream_url = ytdlp_stream_url(slug) or ""
    return is_live, title, stream_url


def start_recorder(state: ChannelState, stream_url: str, segment_seconds: int) -> None:
    state.rolling_dir.mkdir(parents=True, exist_ok=True)
    pattern = str(state.rolling_dir / "seg_%Y%m%d_%H%M%S.mp4")
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "warning",
        "-i",
        stream_url,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-c",
        "copy",
        "-f",
        "segment",
        "-segment_time",
        str(segment_seconds),
        "-reset_timestamps",
        "1",
        "-strftime",
        "1",
        pattern,
    ]
    state.process = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True)
    state.stream_url = stream_url
    print(f"[{state.slug}] recorder started -> {state.rolling_dir}")


def stop_recorder(state: ChannelState) -> None:
    if state.process and state.process.poll() is None:
        state.process.terminate()
        try:
            state.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            state.process.kill()
            state.process.wait()
    state.process = None


def stable_segments(rolling_dir: Path, min_age_seconds: int = 4) -> list[Path]:
    now = time.time()
    out: list[Path] = []
    for p in sorted(rolling_dir.glob("seg_*.mp4")):
        try:
            if p.stat().st_size > 0 and now - p.stat().st_mtime >= min_age_seconds:
                out.append(p)
        except FileNotFoundError:
            pass
    return out


def completed_segments(state: ChannelState) -> list[Path]:
    files = sorted(state.rolling_dir.glob("seg_*.mp4"))
    if state.process is not None and state.process.poll() is None:
        files = files[:-1]  # The newest segment is still owned by FFmpeg.
    return [path for path in files if path.stat().st_size]


def prune_old_segments(rolling_dir: Path, keep_minutes: int) -> None:
    cutoff = time.time() - keep_minutes * 60
    for p in rolling_dir.glob("seg_*.mp4"):
        try:
            if p.stat().st_mtime < cutoff:
                p.unlink()
        except FileNotFoundError:
            pass


def parse_volume(stderr: str) -> tuple[float | None, float | None]:
    mean = None
    maxv = None
    for line in stderr.splitlines():
        if "mean_volume:" in line:
            try:
                mean = float(line.rsplit("mean_volume:", 1)[1].split(" dB", 1)[0].strip())
            except ValueError:
                pass
        if "max_volume:" in line:
            try:
                maxv = float(line.rsplit("max_volume:", 1)[1].split(" dB", 1)[0].strip())
            except ValueError:
                pass
    return mean, maxv


def score_segment(path: Path, mean_threshold: float, max_threshold: float, min_size_mb: float) -> SegmentScore:
    score = SegmentScore(path=path, size_bytes=path.stat().st_size)
    p = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-af", "volumedetect", "-f", "null", "-"],
        text=True,
        capture_output=True,
        timeout=45,
    )
    score.mean_volume, score.max_volume = parse_volume(p.stderr)
    reasons = []
    if score.mean_volume is not None and score.mean_volume >= mean_threshold:
        reasons.append(f"mean_volume {score.mean_volume:.1f}dB")
    if score.max_volume is not None and score.max_volume >= max_threshold:
        reasons.append(f"max_volume {score.max_volume:.1f}dB")
    if score.size_bytes >= min_size_mb * 1024 * 1024:
        reasons.append(f"large_segment {score.size_bytes / 1024 / 1024:.1f}MB")
    score.triggered = bool(reasons)
    score.reason = ", ".join(reasons)
    return score


def marker_triggered(slug: str) -> bool:
    marker = MARKER_ROOT / f"{slug}.trigger"
    if marker.exists():
        marker.unlink()
        return True
    return False


def concat_segments(slug: str, segments: list[Path], reason: str, post_seconds: int = 0) -> Path | None:
    if not segments:
        return None
    RAW_EVENT_ROOT.mkdir(parents=True, exist_ok=True)
    TMP_ROOT.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    list_file = TMP_ROOT / f"{slug}_{stamp}_concat.txt"
    out = RAW_EVENT_ROOT / f"{slug}_{stamp}_event.mp4"
    with list_file.open("w") as f:
        for seg in segments:
            f.write(f"file '{seg.resolve()}'\n")
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(list_file), "-c", "copy", str(out)],
        check=True,
    )
    meta = out.with_suffix(".json")
    pending = meta.with_suffix(".pending")
    pending.write_text(json.dumps({"slug": slug, "reason": reason, "postSeconds": post_seconds, "segments": [str(s) for s in segments]}, indent=2), encoding="utf-8")
    pending.replace(meta)
    print(f"[{slug}] saved event clip: {out} ({reason})")
    return out


def save_rewind_clip(state: ChannelState, pre_seconds: int, post_seconds: int, segment_seconds: int, reason: str) -> Path | None:
    # Wait for post-roll so the full moment includes aftermath.
    if post_seconds > 0:
        time.sleep(post_seconds)
    cutoff = time.time() - (pre_seconds + post_seconds + segment_seconds * 2)
    segs = [seg for seg in completed_segments(state) if seg.stat().st_mtime >= cutoff]
    count = max(1, (pre_seconds + post_seconds) // segment_seconds)
    chosen = segs[-count:]
    return concat_segments(state.slug, chosen, reason, post_seconds)


def watcher(args: argparse.Namespace) -> None:
    for d in [ROLLING_ROOT, RAW_EVENT_ROOT, MARKER_ROOT, TMP_ROOT]:
        d.mkdir(parents=True, exist_ok=True)

    states = {slug: ChannelState(slug=slug, rolling_dir=ROLLING_ROOT / slug) for slug in args.channels}
    for state in states.values():
        prune_old_segments(state.rolling_dir, args.buffer_minutes)
        state.seen_segments.update(stable_segments(state.rolling_dir, min_age_seconds=0))
    print("Watching channels:", ", ".join(states))
    print(f"Manual trigger example: touch {MARKER_ROOT}/deenthegreat.trigger")

    deadline = time.time() + args.run_seconds if args.run_seconds else None
    try:
        while True:
            if deadline and time.time() >= deadline:
                break
            for slug, state in states.items():
                proc_alive = state.process is not None and state.process.poll() is None
                if not proc_alive:
                    is_live, title, stream_url = get_live_info(slug)
                    if is_live and stream_url:
                        state.live_title = title
                        start_recorder(state, stream_url, args.segment_seconds)
                    else:
                        status = "status unavailable" if is_live is None else "live, playback unavailable" if is_live else "not live"
                        print(f"[{slug}] {status}")
                        continue

                prune_old_segments(state.rolling_dir, args.buffer_minutes)

                manual = marker_triggered(slug)
                if manual:
                    state.last_event_at = time.time()
                    saved = save_rewind_clip(state, args.pre_seconds, args.post_seconds, args.segment_seconds, "manual trigger")
                    if saved and args.once:
                        return
                    if not saved:
                        (MARKER_ROOT / f"{slug}.trigger").touch()
                        print(f"[{slug}] waiting for a completed segment")

                if args.manual_only:
                    continue

                finished = completed_segments(state)
                state.seen_segments.intersection_update(finished)
                for seg in finished:
                    if seg in state.seen_segments:
                        continue
                    state.seen_segments.add(seg)
                    score = score_segment(seg, args.mean_volume_threshold, args.max_volume_threshold, args.min_segment_mb)
                    print(
                        f"[{slug}] {seg.name} mean={score.mean_volume} max={score.max_volume} size={score.size_bytes/1024/1024:.1f}MB"
                    )
                    if score.triggered and time.time() - state.last_event_at >= args.event_cooldown:
                        state.last_event_at = time.time()
                        saved = save_rewind_clip(state, args.pre_seconds, args.post_seconds, args.segment_seconds, score.reason)
                        if saved and args.once:
                            return

            time.sleep(args.poll_seconds)

    finally:
        for state in states.values():
            stop_recorder(state)


def main() -> None:
    p = argparse.ArgumentParser(description="Watch Kick streams with rolling rewind buffers and event clipping.")
    p.add_argument("--channels", nargs="+", default=["deenthegreat"], help="Kick channel slugs to watch")
    p.add_argument("--segment-seconds", type=int, default=10)
    p.add_argument("--buffer-minutes", type=int, default=10)
    p.add_argument("--pre-seconds", type=int, default=90)
    p.add_argument("--post-seconds", type=int, default=30)
    p.add_argument("--poll-seconds", type=int, default=8)
    p.add_argument("--run-seconds", type=int, default=0, help="0 means run forever")
    p.add_argument("--event-cooldown", type=int, default=120)
    p.add_argument("--manual-only", action="store_true", help="Only save clips from marker files; disable automatic audio/size triggers")
    p.add_argument("--mean-volume-threshold", type=float, default=-22.0)
    p.add_argument("--max-volume-threshold", type=float, default=-3.0)
    p.add_argument("--min-segment-mb", type=float, default=18.0)
    p.add_argument("--session", type=Path, help="Isolate this capture session and its completed events")
    p.add_argument("--once", action="store_true", help="Stop after the first completed event")
    args = p.parse_args()
    if any(not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", slug) for slug in args.channels):
        p.error("Invalid Kick channel slug")
    if args.session:
        global ROLLING_ROOT, RAW_EVENT_ROOT, MARKER_ROOT, TMP_ROOT
        ROLLING_ROOT = args.session / "rolling"
        RAW_EVENT_ROOT = args.session / "events"
        MARKER_ROOT = args.session / "markers"
        TMP_ROOT = args.session / "tmp"
    try:
        watcher(args)
    except KeyboardInterrupt:
        print("Stopping watcher...")


if __name__ == "__main__":
    main()
