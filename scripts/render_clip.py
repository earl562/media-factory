#!/usr/bin/env python3
"""Render a local video moment into a vertical Kick-clips style Short."""

from __future__ import annotations

import argparse
import json
import subprocess
import tempfile
import textwrap
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
PROFILES = ROOT / "streamer_profiles.json"
W, H = 1080, 1920


def load_profile(name: str) -> dict:
    profiles = json.loads(PROFILES.read_text())
    if name not in profiles:
        known = ", ".join(sorted(profiles))
        raise SystemExit(f"Unknown streamer '{name}'. Known profiles: {known}")
    return profiles[name]


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    preferred = "/System/Library/Fonts/Supplemental/Arial Bold.ttf" if bold else "/System/Library/Fonts/Supplemental/Arial.ttf"
    if not Path(preferred).is_file():
        preferred = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
    return ImageFont.truetype(preferred, size=size)


def wrap_text(text: str, max_chars: int) -> str:
    return "\n".join(textwrap.wrap(text, width=max_chars, break_long_words=False)) or text


def text_bbox(draw: ImageDraw.ImageDraw, xy: tuple[int, int], text: str, fnt: ImageFont.FreeTypeFont, spacing: int = 8):
    return draw.multiline_textbbox(xy, text, font=fnt, spacing=spacing, align="center")


def make_overlay(path: Path, hook: str, caption: str, profile: dict) -> None:
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Top hook: white rounded rectangle, black bold text.
    hook_f = font(58, bold=True)
    hook_wrapped = wrap_text(hook, 28)
    bbox = text_bbox(d, (0, 0), hook_wrapped, hook_f, spacing=10)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    pad_x, pad_y = 26, 20
    x0 = (W - tw) // 2 - pad_x
    y0 = 180
    x1 = (W + tw) // 2 + pad_x
    y1 = y0 + th + 2 * pad_y
    d.rounded_rectangle((x0, y0, x1, y1), radius=18, fill=(255, 255, 255, 245))
    d.multiline_text((W // 2, y0 + pad_y), hook_wrapped, font=hook_f, fill=(0, 0, 0, 255), anchor="ma", align="center", spacing=10)

    # Faint center watermark like the reference clip pages.
    wm_f = font(42, bold=True)
    d.text((W // 2, 830), "LOCKIN", font=wm_f, fill=(255, 255, 255, 95), anchor="mm")

    # Lower subtitle/caption box. Leave empty for the reference KKLIPZ look.
    if caption:
        cap_f = font(36, bold=True)
        cap_wrapped = wrap_text(caption, 34)
        bbox = text_bbox(d, (0, 0), cap_wrapped, cap_f, spacing=8)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        cx0 = (W - tw) // 2 - 22
        cy0 = 1415
        cx1 = (W + tw) // 2 + 22
        cy1 = cy0 + th + 34
        d.rounded_rectangle((cx0, cy0, cx1, cy1), radius=14, fill=(0, 0, 0, 150))
        d.multiline_text((W // 2, cy0 + 17), cap_wrapped, font=cap_f, fill=(255, 255, 255, 255), anchor="ma", align="center", spacing=8)

    # Bottom Kick branding strip.
    d.rectangle((0, 1542, W, 1658), fill=(0, 0, 0, 235))
    kick_f = font(76, bold=True)
    source_f = font(28, bold=True)
    accent_hex = profile.get("accent_color", "00ff2a")
    accent = tuple(int(accent_hex[i : i + 2], 16) for i in (0, 2, 4)) + (255,)
    d.text((58, 1560), profile.get("brand_label", "KICK"), font=kick_f, fill=accent)
    source = profile.get("brand_text", profile.get("kick_url", "KICK.COM"))
    bbox = d.textbbox((0, 0), source, font=source_f)
    d.text((W - (bbox[2] - bbox[0]) - 58, 1591), source, font=source_f, fill=(255, 255, 255, 255))

    img.save(path)


def build_title(hook: str, profile: dict) -> str:
    tags = " ".join(profile.get("hashtags", []))
    return f"{hook} {tags}".strip()


def render(args: argparse.Namespace) -> None:
    profile = load_profile(args.streamer)
    inp = Path(args.input).expanduser().resolve()
    out = Path(args.output).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    if not inp.exists():
        raise SystemExit(f"Input video not found: {inp}")

    caption = args.caption or ""

    with tempfile.TemporaryDirectory(prefix="kick_clip_") as td:
        overlay = Path(td) / "overlay.png"
        make_overlay(overlay, args.hook, caption, profile)

        if args.style == "black-frame":
            filter_complex = (
                "color=c=black:s=1080x1920:r=60[bg];"
                "[0:v]scale=1080:900:force_original_aspect_ratio=decrease[fg];"
                "[bg][fg]overlay=(W-w)/2:520[base];"
                "[1:v]format=rgba[ov];"
                "[base][ov]overlay=0:0[vout]"
            )
        else:
            # KKLIPZ-style: blurred duplicate background, large foreground stream window.
            # Use nearly full width; the KICK/source bar is in the overlay near the lower
            # third, matching the reference Shorts more closely than a bottom-only footer.
            filter_complex = (
                "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,"
                "crop=1080:1920,boxblur=30:1,eq=brightness=-0.16:saturation=0.9[bg];"
                "[0:v]scale=1060:1380:force_original_aspect_ratio=decrease[fg];"
                "[bg][fg]overlay=(W-w)/2:(H-h)/2[base];"
                "[1:v]format=rgba[ov];"
                "[base][ov]overlay=0:0[vout]"
            )

        cmd = ["ffmpeg", "-y"]
        if args.start:
            cmd += ["-ss", args.start]
        cmd += ["-i", str(inp), "-loop", "1", "-i", str(overlay)]
        if args.duration:
            cmd += ["-t", str(args.duration)]
        cmd += [
            "-filter_complex",
            filter_complex,
            "-map",
            "[vout]",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-shortest",
            "-movflags",
            "+faststart",
            str(out),
        ]
        subprocess.run(cmd, check=True, stdin=subprocess.DEVNULL, timeout=args.ffmpeg_timeout)

    title_path = out.with_suffix(".txt")
    title_path.write_text(build_title(args.hook, profile) + "\n", encoding="utf-8")
    print(f"Rendered: {out}")
    print(f"Title/hashtags: {title_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Render a Kick stream moment as a vertical social clip.")
    parser.add_argument("--input", required=True, help="Input video path")
    parser.add_argument("--output", required=True, help="Output MP4 path")
    parser.add_argument("--streamer", default="deenthegreat", help="Streamer profile key from streamer_profiles.json")
    parser.add_argument("--hook", required=True, help="Top hook text")
    parser.add_argument("--style", choices=["kklipz", "black-frame"], default="kklipz", help="Visual layout style")
    parser.add_argument("--caption", default="", help="Optional subtitle/caption text over the video; source credit already appears in the KICK bar")
    parser.add_argument("--start", default="", help="Start timestamp, e.g. 01:23:14 or 83.5")
    parser.add_argument("--duration", default="45", help="Clip duration in seconds")
    parser.add_argument("--ffmpeg-timeout", type=float, default=None, help="Optional render timeout in seconds")
    render(parser.parse_args())


if __name__ == "__main__":
    main()
