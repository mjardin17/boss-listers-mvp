#!/usr/bin/env python3
"""
scripts/render_stock_background.py
Render the generic stock-commercial backgrounds (1080x1920 looping mp4s) from
the declarative spec produced by lib/stockCommercials.js, plus (Step 2) place a
real item photo into a background as a finished commercial.

Same house style as scripts/quick_commercial.py: PIL drawing + an ffmpeg
binary (FFMPEG_PATH, PATH, imageio-ffmpeg, or Joshua's viral-engine path).
Everything drawn here is original and generic: no brand names, logos,
characters or franchise art. The item photo, title and price come from the
caller's real listing data only.

Backgrounds:
  python scripts/render_stock_background.py --spec public/stock-commercials/spec.json \
      --out-dir public/stock-commercials/backgrounds --preview-dir public/stock-commercials/previews

Finished stock commercial (placement props JSON from lib/stockCommercialPlacement.js):
  python scripts/render_stock_background.py --commercial props.json --out out/commercial.mp4 \
      [--background public/stock-commercials/backgrounds/cards-holo-sweep-1.mp4]
"""
import argparse
import json
import math
import os
import random
import shutil
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W = 1080
H = 1920


def find_ffmpeg():
    env = os.environ.get("FFMPEG_PATH")
    if env and os.path.exists(env):
        return env
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        pass
    return r"C:\Users\jjard\claude\viral-engine\ffmpeg_bin\ffmpeg.exe"


def find_font(bold=True):
    candidates = []
    if bold:
        candidates += [
            os.environ.get("COMMERCIAL_FONT", ""),
            r"C:\Windows\Fonts\arialbd.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ]
    else:
        candidates += [
            r"C:\Windows\Fonts\arial.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ]
    for path in candidates:
        if path and os.path.exists(path):
            return path
    return None


def hex_rgb(value):
    value = str(value or "#000000").lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))


def seeded(seed_text):
    return random.Random(str(seed_text or "stock"))


def base_image(spec):
    palette = spec["palette"]
    deep = np.array(hex_rgb(palette["deep"]), dtype=np.float32)
    mid = np.array(hex_rgb(palette["mid"]), dtype=np.float32)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    t = ((yy / H) * 0.78 + (xx / W) * 0.52)[..., None]
    img = deep[None, None, :] * (1 - t) + mid[None, None, :] * t
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), "RGB").convert("RGBA")


def calm_layer(spec):
    """Soft dark ellipse over the safe area so the real photo always reads."""
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    sa = spec.get("safeArea") or {"x": 170, "y": 380, "width": 740, "height": 1000}
    cx = sa["x"] + sa["width"] / 2
    cy = sa["y"] + sa["height"] / 2
    rx = sa["width"] * 0.74
    ry = sa["height"] * 0.68
    deep = hex_rgb(spec["palette"]["deep"])
    draw.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=deep + (105,))
    return layer.filter(ImageFilter.GaussianBlur(46))


def slant_band(draw, cx, width, slant, color):
    draw.polygon(
        [(cx - width / 2, -40), (cx + width / 2, -40), (cx + width / 2 + slant, H + 40), (cx - width / 2 + slant, H + 40)],
        fill=color,
    )


def sparkle(draw, x, y, r, color):
    pts = []
    for i in range(8):
        ang = i * math.pi / 4
        rad = r if i % 2 == 0 else r * 0.32
        pts.append((x + math.cos(ang) * rad, y + math.sin(ang) * rad))
    draw.polygon(pts, fill=color)


def star_field(spec, count, seed_suffix=""):
    rand = seeded(f"{spec.get('id', 'stock')}{seed_suffix}")
    return [
        {
            "x": 40 + rand.random() * (W - 80),
            "y": 40 + rand.random() * (H - 80),
            "r": 5 + rand.random() * 13,
            "phase": rand.random() * math.pi * 2,
            "drift": 18 + rand.random() * 42,
        }
        for _ in range(count)
    ]


def static_halftone(spec):
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    accent = hex_rgb(spec["palette"]["accent"])
    accent2 = hex_rgb(spec["palette"]["accent2"])
    step = 62
    row = 0
    cy = 30.0
    while cy < H:
        cx = 30.0 + (step / 2 if row % 2 else 0)
        while cx < W:
            dist = math.hypot(cx - W / 2, cy - H * 0.44) / H
            r = max(1.5, (1 - dist) * 17)
            color = accent if row % 3 else accent2
            draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=color + (120,))
            cx += step
        cy += step
        row += 1
    return layer


def static_blobs(spec):
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    accent = hex_rgb(spec["palette"]["accent"])
    accent2 = hex_rgb(spec["palette"]["accent2"])
    draw.ellipse([W * 0.3 - 430, H * 0.3 - 560, W * 0.3 + 430, H * 0.3 + 560], fill=accent + (60,))
    draw.ellipse([W * 0.74 - 460, H * 0.68 - 580, W * 0.74 + 460, H * 0.68 + 580], fill=accent2 + (55,))
    slant_band(draw, W / 2, 300, 320, (255, 255, 255, 26))
    return layer.filter(ImageFilter.GaussianBlur(38))


class BackgroundRenderer:
    def __init__(self, spec):
        self.spec = spec
        self.palette = {k: hex_rgb(v) for k, v in spec["palette"].items()}
        self.base = base_image(spec)
        self.calm = calm_layer(spec)
        self.pattern = spec.get("pattern", "soft-shine")
        self.stars = star_field(spec, 26)
        self.halftone = static_halftone(spec) if self.pattern == "halftone-burst" else None
        self.blobs = static_blobs(spec) if self.pattern == "soft-shine" else None
        rand = seeded(f"{spec.get('id', 'stock')}-lines")
        self.streaks = [
            {"speed": 0.6 + rand.random() * 1.5, "y": rand.random() * H, "len": 120 + rand.random() * 420, "x0": rand.random() * (W + 600), "a": 80 + int(rand.random() * 130), "h": 5 + rand.random() * 9, "c": rand.random()}
            for _ in range(46)
        ]
        rand2 = seeded(f"{spec.get('id', 'stock')}-confetti")
        self.confetti = [
            {"x": rand2.random() * W, "y0": rand2.random() * H, "speed": 0.5 + rand2.random() * 1.1, "w": 9 + rand2.random() * 12, "h": 5 + rand2.random() * 8, "rot": rand2.random() * 180, "pa": 130 + int(rand2.random() * 100), "ci": rand2.random()}
            for _ in range(70)
        ]

    def _stars(self, draw, phase):
        for i, s in enumerate(self.stars):
            tw = 0.35 + 0.65 * abs(math.sin(phase * math.pi * 2 + s["phase"]))
            color_rgb = self.palette["accent"] if i % 2 else self.palette["accent2"]
            x = s["x"] + math.sin(phase * math.pi * 2 + s["phase"]) * s["drift"] * 0.4
            y = s["y"] + math.cos(phase * math.pi * 2 + s["phase"]) * s["drift"] * 0.4
            sparkle(draw, x, y, s["r"], color_rgb + (int(190 * tw),))

    def frame(self, t):
        spec = self.spec
        seconds = float(spec.get("seconds") or 10)
        phase = (t / seconds) % 1.0
        sway = math.sin(phase * math.pi * 2)
        sweep = 0.5 - 0.5 * math.cos(phase * math.pi * 2)
        pal = self.palette
        canvas = self.base.copy()
        if self.blobs is not None:
            canvas.alpha_composite(self.blobs)
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)
        pattern = self.pattern

        if pattern == "holo-sweep":
            x = -320 + sweep * (W + 640)
            slant_band(draw, x - 420, 520, 640, pal["accent"] + (118,))
            slant_band(draw, x - 140, 180, 640, (255, 255, 255, 150))
            slant_band(draw, x + 90, 70, 640, pal["accent2"] + (130,))
            self._stars(draw, phase)
        elif pattern == "sparkle-burst":
            cx, cy = W / 2, H * 0.46
            for i in range(18):
                ang = math.radians(i * 20 + phase * 24)
                ln = 1180 + (220 if i % 2 else 0)
                color = pal["accent"] if i % 2 else pal["accent2"]
                draw.line([(cx, cy), (cx + math.cos(ang) * ln, cy + math.sin(ang) * ln)], fill=color + (42,), width=10 if i % 2 else 5)
            r = 360 + sway * 36
            draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=pal["accent"] + (90,), width=3)
            r2 = 520 + sway * 44
            draw.ellipse([cx - r2, cy - r2, cx + r2, cy + r2], outline=pal["accent2"] + (56,), width=2)
            self._stars(draw, phase)
        elif pattern == "prism-shine":
            for i in range(6):
                color = pal["accent"] if i % 2 == 0 else pal["accent2"]
                alpha = int(26 + 20 * abs(math.sin(phase * math.pi * 2 + i * 1.3)))
                slant_band(draw, i * 190 - 60 + math.sin(phase * math.pi * 2 + i) * 14, 110, 520, color + (alpha,))
            slant_band(draw, -200 + sweep * (W + 400), 220, 520, (255, 255, 255, 52))
            self._stars(draw, phase)
        elif pattern == "halftone-burst":
            cx, cy = W / 2, H * 0.44
            for i in range(16):
                ang = math.radians(i * 22.5 + phase * 10)
                draw.line([(cx, cy), (cx + math.cos(ang) * 1250, cy + math.sin(ang) * 1250)], fill=(255, 255, 255, 18), width=16)
            canvas.alpha_composite(self.halftone)
        elif pattern == "pop-panels":
            panels = [
                (-140, 60, 420, 300, pal["accent"]), (780, 120, 440, 320, pal["accent2"]),
                (-180, 1420, 460, 340, pal["accent2"]), (760, 1500, 470, 330, pal["accent"]),
                (40, 300, 240, 170, (255, 255, 255)), (820, 1280, 240, 170, (255, 255, 255)),
            ]
            for (px, py, pw, ph, color) in panels:
                grow = int(sway * 8)
                draw.rounded_rectangle([px - grow, py - grow, px + pw + grow, py + ph + grow], radius=18, outline=color + (128,), width=10)
            self._stars(draw, phase)
        elif pattern == "burst-lines":
            cx, cy = W / 2, H * 0.44
            for i in range(36):
                ang = math.radians(i * 10 + phase * 14)
                ln = 520 + 420 * (0.5 + 0.5 * math.sin(phase * math.pi * 2 + i))
                color = pal["accent"] if i % 2 else pal["accent2"]
                draw.line([(cx, cy), (cx + math.cos(ang) * ln, cy + math.sin(ang) * ln)], fill=color + (70,), width=6)
            self._stars(draw, phase)
        elif pattern in ("speed-lines", "track-lights", "night-drive"):
            for s in self.streaks:
                x = ((s["x0"] + phase * s["speed"] * (W + 600)) % (W + 600)) - 300
                color = pal["accent"] if s["c"] < 0.66 else (pal["accent2"] if s["c"] < 0.83 else (255, 255, 255))
                draw.rounded_rectangle([x, s["y"], x + s["len"], s["y"] + s["h"]], radius=5, fill=color + (s["a"],))
            for i in range(12):
                x = 60 + i * 88
                on = math.sin(phase * math.pi * 2 + i * 0.9) > -0.2
                color = pal["accent"] if i % 2 else pal["accent2"]
                draw.ellipse([x - 13, H - 163, x + 13, H - 137], fill=color + (242 if on else 64,))
            if pattern == "track-lights":
                pts = []
                for k in range(41):
                    fx = k / 40
                    x = -60 + fx * (W + 120)
                    y = (H - 260) + math.sin(fx * math.pi * 1.6 + phase * 2) * 90 - fx * 60
                    pts.append((x, y))
                for k in range(len(pts) - 1):
                    if (k + int(phase * 28)) % 3 != 2:
                        draw.line([pts[k], pts[k + 1]], fill=pal["accent"] + (90,), width=12)
            if pattern == "night-drive":
                draw.rounded_rectangle([-80, H - 420, W + 80, H - 330], radius=45, fill=pal["accent"] + (72,))
                draw.rounded_rectangle([-80, H - 330, W + 80, H - 284], radius=23, fill=pal["accent2"] + (76,))
        elif pattern in ("spotlight-sweep", "spotlight-soft", "stage-lights"):
            def cone(apex_x, base_cx, color, alpha):
                draw.polygon([(apex_x, -40), (base_cx - 330, H + 60), (base_cx + 330, H + 60)], fill=color + (alpha,))

            if pattern == "spotlight-soft":
                cone(W / 2 + sway * 120, W / 2 + sway * 160, pal["accent"], 34)
                draw.ellipse([W / 2 + sway * 160 - 380, H - 250, W / 2 + sway * 160 + 380, H - 90], fill=pal["accent2"] + (46,))
            else:
                cone(90 + sway * 140, 330 + sway * 220, pal["accent"], 42)
                cone(W - 90 - sway * 140, W - 330 - sway * 220, pal["accent2"], 42)
                if pattern == "stage-lights":
                    cone(W / 2, W / 2 + sway * 90, (255, 255, 255), 26)
                draw.ellipse([W / 2 + sway * 120 - 430, H - 236, W / 2 + sway * 120 + 430, H - 64], fill=pal["accent"] + (42,))
            self._stars(draw, phase)
        elif pattern == "metallic-shine":
            for i in range(46):
                color = (255, 255, 255) if i % 2 else pal["accent2"]
                slant_band(draw, i * 26 - 40, 7, 80, color + (14,))
            x = -260 + sweep * (W + 520)
            slant_band(draw, x - 90, 170, 80, (255, 255, 255, 56))
            slant_band(draw, x + 110, 60, 80, pal["accent"] + (64,))
        elif pattern == "confetti-drop":
            for c in self.confetti:
                y = (c["y0"] + phase * c["speed"] * H) % H
                x = c["x"] + math.sin(phase * math.pi * 2 + c["y0"]) * 12
                color = pal["accent"] if c["ci"] < 0.34 else (pal["accent2"] if c["ci"] < 0.67 else (255, 255, 255))
                ang = math.radians(c["rot"] + phase * 160)
                dx, dy = math.cos(ang) * c["w"] / 2, math.sin(ang) * c["h"] / 2
                px, py = -dy, dx
                draw.polygon([(x - dx - px, y - dy - py), (x + dx - px, y + dy - py), (x + dx + px, y + dy + py), (x - dx + px, y - dy + py)], fill=color + (c["pa"],))
            self._stars(draw, phase)
        elif pattern == "soft-shine":
            slant_band(draw, -260 + sweep * (W + 520), 300, 520, (255, 255, 255, 26))
            self._stars(draw, phase)
        else:
            self._stars(draw, phase)

        canvas.alpha_composite(overlay)
        canvas.alpha_composite(self.calm)
        return canvas.convert("RGB")


def encode_mp4(frame_iter, frames, fps, out_path, ffmpeg, audio_path=None):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    cmd = [
        ffmpeg, "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(fps), "-i", "-",
    ]
    if audio_path and os.path.exists(audio_path):
        cmd += [
            "-i", audio_path,
            "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "20",
            "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
            "-shortest", "-movflags", "+faststart", out_path,
        ]
    else:
        cmd += [
            "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "20",
            "-movflags", "+faststart", out_path,
        ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        for img in frame_iter:
            proc.stdin.write(np.asarray(img, dtype=np.uint8).tobytes())
        proc.stdin.close()
    except BrokenPipeError:
        pass
    err = proc.stderr.read().decode("utf-8", "replace")[-2000:]
    code = proc.wait()
    if code != 0:
        raise RuntimeError(f"ffmpeg failed ({code}): {err}")
    if not os.path.exists(out_path) or os.path.getsize(out_path) < 1024:
        raise RuntimeError(f"render output missing or too small: {out_path}")
    return frames


def render_background(spec, out_path, preview_path=None, fps=24, max_frames=None):
    renderer = BackgroundRenderer(spec)
    seconds = float(spec.get("seconds") or 10)
    frames = int(round(seconds * fps))
    if max_frames:
        frames = min(frames, int(max_frames))
    preview_frame = int(seconds * fps * 0.3)

    def gen():
        for i in range(frames):
            img = renderer.frame(i / fps)
            if preview_path and i == preview_frame:
                img.save(preview_path)
            yield img

    encode_mp4(gen(), frames, fps, out_path, find_ffmpeg())
    if preview_path and not os.path.exists(preview_path):
        renderer.frame(seconds * 0.3).save(preview_path)
    return out_path


# ---------------------------------------------------------------------------
# Item placement (used by --commercial; props come from the JS draft builder)
# ---------------------------------------------------------------------------
def load_photo(source):
    import base64
    import io
    import urllib.request

    source = str(source or "").strip()
    if not source:
        raise ValueError("No photo supplied for the stock commercial")
    if source.startswith("data:"):
        header, b64 = source.split(",", 1)
        return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGBA")
    if source.startswith("http://") or source.startswith("https://"):
        req = urllib.request.Request(source, headers={"User-Agent": "BossListers stock commercial renderer"})
        with urllib.request.urlopen(req, timeout=30) as resp:  # noqa: S310 - seller's own listing photo
            return Image.open(io.BytesIO(resp.read())).convert("RGBA")
    path = source
    candidates = [path, path.lstrip("/"), os.path.join("public", path.lstrip("/"))]
    for candidate in candidates:
        if os.path.exists(candidate):
            path = candidate
            break
    return Image.open(path).convert("RGBA")


def fit_rect(photo_w, photo_h, safe):
    scale = min(safe["width"] / photo_w, safe["height"] / photo_h)
    w = max(1, round(photo_w * scale))
    h = max(1, round(photo_h * scale))
    x = safe["x"] + round((safe["width"] - w) / 2)
    y = safe["y"] + round((safe["height"] - h) / 2)
    return x, y, w, h


def wrap_lines(draw, text, font, max_width):
    words = str(text or "").split()
    lines, current = [], ""
    for word in words:
        trial = f"{current} {word}".strip()
        if draw.textlength(trial, font=font) <= max_width or not current:
            current = trial
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines[:3]


def draw_center_text(draw, text, font, y, color=(255, 255, 255), max_width=960, line_height=64):
    lines = wrap_lines(draw, text, font, max_width)
    for line in lines:
        w = draw.textlength(line, font=font)
        draw.text(((W - w) / 2, y), line, font=font, fill=color)
        y += line_height
    return y


def rounded_photo(photo, size, radius=18):
    resized = photo.resize(size, Image.LANCZOS)
    mask = Image.new("L", size, 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, size[0] - 1, size[1] - 1], radius=radius, fill=255)
    out = Image.new("RGBA", size, (0, 0, 0, 0))
    out.paste(resized, (0, 0), mask)
    return out


def fit_font(draw, text, size, max_width):
    """The bold font at this size, or smaller when the words would not fit."""
    path = find_font(True)
    while True:
        font = ImageFont.truetype(path, size) if path else ImageFont.load_default(size)
        if size <= 12 or draw.textlength(text, font=font) <= max_width:
            return font
        size -= 2


def draw_banner(frame, banner, t, total_seconds, accent, accent2):
    """Buy banner ribbon (same layer as BannerView in the Remotion comp)."""
    window = next((w for w in banner["windows"] if w["start"] <= t < w["end"]), None)
    if window is None:
        return
    shown = min(1.0, (t - window["start"]) / 0.3)
    if window["end"] < total_seconds:
        shown = min(shown, (window["end"] - t) / 0.3)
    shown = 1 - (1 - shown) ** 3
    box = banner["box"]
    w, h, ribbon_h = box["width"], box["height"], banner["ribbonHeight"]
    # accent2 -> white -> accent, then a moving diagonal shine
    ramp = np.linspace(0, 1, w)[:, None]
    white = np.array([255, 255, 255])
    left = np.array(accent2) * (1 - ramp * 2) + white * (ramp * 2)
    right = white * (2 - ramp * 2) + np.array(accent) * (ramp * 2 - 1)
    row = np.where(ramp < 0.5, left, right).clip(0, 255).astype(np.uint8)
    strip = Image.new("RGBA", (w, h), (11, 11, 18, 255))
    strip.paste(Image.fromarray(np.repeat(row[None], ribbon_h, axis=0), "RGB"), (0, 0))
    shine = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sx = (t % 1.6) / 1.6 * (w + 400) - 300
    ImageDraw.Draw(shine).polygon([(sx + 30, 0), (sx + 160, 0), (sx + 130, ribbon_h), (sx, ribbon_h)], fill=(255, 255, 255, 150))
    strip.alpha_composite(shine)
    draw = ImageDraw.Draw(strip)

    def line(text, size, center_y, color):
        draw.text((w / 2, center_y), text, font=fit_font(draw, text, size, w - 60), fill=color, anchor="mm")

    line(banner["text"], banner["textSize"], ribbon_h / 2, (20, 16, 10))
    if banner.get("contactLine"):
        line(banner["contactLine"], banner["contactSize"], (ribbon_h + h) / 2, (255, 255, 255))
    frame.paste(strip, (int(box["x"] + (shown - 1) * w), box["y"]))


def draw_captions(frame, captions, t):
    """Burned-in phone-readable timed captions (matches CaptionsOverlay in Remotion)."""
    if not isinstance(captions, dict):
        return
    cues = captions.get("cues") or []
    active = next((c for c in cues if float(c.get("start", 0)) <= t < float(c.get("end", 0))), None)
    if active is None:
        return
    lines = active.get("lines") or ([str(active.get("text") or "").strip()] if active.get("text") else [])
    lines = [str(ln).strip() for ln in lines if str(ln).strip()]
    if not lines:
        return

    style = captions.get("style") or {}
    font_size = max(36, min(84, int(style.get("fontSize") or 64)))
    y_center = max(180, min(1760, int(style.get("yCenter") or 1320)))
    fill_rgb = hex_rgb(style.get("fill") or "#ffffff")
    stroke_rgb = hex_rgb(style.get("stroke") or "#000000")

    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    max_text_w = W - 156
    # Fit font size so the longest line stays inside the 1080px phone frame.
    longest = max(lines, key=len)
    font = fit_font(od, longest, font_size, max_text_w)
    line_heights = []
    line_widths = []
    for ln in lines:
        bbox = od.textbbox((0, 0), ln, font=font, stroke_width=4)
        line_widths.append(bbox[2] - bbox[0])
        line_heights.append(max(font_size, bbox[3] - bbox[1]))

    line_gap = max(10, int(font_size * 0.22))
    content_h = sum(line_heights) + line_gap * (len(lines) - 1)
    pad_x, pad_y = 34, 22
    box_w = min(W - 88, max(line_widths) + pad_x * 2)
    box_h = content_h + pad_y * 2
    box_x = int((W - box_w) / 2)
    box_y = int(max(60, min(H - box_h - 60, y_center - box_h / 2)))

    od.rounded_rectangle([box_x, box_y, box_x + box_w, box_y + box_h], radius=22, fill=(8, 10, 18, 212))
    cursor_y = box_y + pad_y
    for idx, ln in enumerate(lines):
        cy = cursor_y + line_heights[idx] / 2
        od.text(
            (W / 2, cy),
            ln,
            font=font,
            fill=fill_rgb + (255,),
            anchor="mm",
            stroke_width=4,
            stroke_fill=stroke_rgb + (255,),
        )
        cursor_y += line_heights[idx] + line_gap

    frame.alpha_composite(overlay)


def render_commercial(props, out_path, background_path=None, fps=24, audio_path=None):
    """props: {background: spec, segments:[...], introText, outroText, segmentSeconds, totalSeconds,
    and optionally fontScale and motion (font size and speed picked on the Make video screen)}"""
    spec = props["background"]
    segments = props["segments"]
    if not segments:
        raise ValueError("Stock commercial needs at least one item segment")
    # Load every real photo first (fail before rendering anything).
    loaded = []
    for seg in segments:
        photo = load_photo(seg.get("photoUrl") or seg.get("imageUrl") or "")
        loaded.append(photo)

    motion = float(props.get("motion") or 1)
    font_scale = float(props.get("fontScale") or 1)

    def sized(value):
        return int(round(value * font_scale))

    def bold(size):
        return ImageFont.truetype(find_font(True), sized(size)) if find_font(True) else ImageFont.load_default(sized(size))

    # Sizes match the Remotion comp and the preview, so a draft looks as previewed.
    title_font, outro_font, pill_font = bold(56), bold(52), bold(38)
    intro_size = int(props.get("introSize") or sized(64))
    accent = hex_rgb(spec["palette"]["accent"])
    accent2 = hex_rgb(spec["palette"]["accent2"])

    bg_video_frames = None
    if background_path and os.path.exists(background_path):
        bg_video_frames = read_video_frames(background_path, fps)
    renderer = None if bg_video_frames else BackgroundRenderer(spec)

    total_seconds = float(props.get("totalSeconds") or (1.5 + len(segments) * float(props.get("segmentSeconds") or 3) + 1.5))
    segment_seconds = float(props.get("segmentSeconds") or 3)
    frames = int(round(total_seconds * fps))
    intro_frames = int(round(1.5 * fps))

    def gen():
        for i in range(frames):
            t = i / fps
            if bg_video_frames:
                bg = bg_video_frames[int(i * motion) % len(bg_video_frames)].convert("RGBA")
            else:
                bg = renderer.frame(t * motion).convert("RGBA")
            draw = ImageDraw.Draw(bg)

            seg_index = 0
            if i >= intro_frames:
                seg_index = min(len(loaded) - 1, int((i - intro_frames) / max(1, round(segment_seconds * fps))))
            seg = segments[seg_index]
            photo = loaded[seg_index]
            safe = seg.get("safeArea") or spec.get("safeArea")
            x, y, w, h = fit_rect(photo.width, photo.height, safe)
            # gentle sway, same in spirit as the Remotion comp
            tilt = math.radians(float(seg.get("tiltDegrees") or 0) + math.sin(t * 2.1 * motion) * 1.1)
            framed = rounded_photo(photo, (w, h))
            if abs(tilt) > 0.0001:
                framed = framed.rotate(math.degrees(tilt), expand=True, resample=Image.BICUBIC)
            # glow + shadow plate behind the frame
            shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            sd = ImageDraw.Draw(shadow)
            sd.rounded_rectangle([x - 10, y - 6, x + w + 10, y + h + 26], radius=30, fill=(0, 0, 0, 110))
            glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            gd = ImageDraw.Draw(glow)
            gd.rounded_rectangle([x - 16, y - 16, x + w + 16, y + h + 16], radius=36, outline=accent + (120,), width=6)
            bg.alpha_composite(shadow)
            bg.alpha_composite(glow)
            # gradient frame border: draw a light plate under the photo
            plate = Image.new("RGBA", (w + 20, h + 20), (0, 0, 0, 0))
            pd = ImageDraw.Draw(plate)
            pd.rounded_rectangle([0, 0, w + 19, h + 19], radius=26, fill=(255, 255, 255, 235))
            pd.rounded_rectangle([5, 5, w + 14, h + 14], radius=20, outline=accent + (255,), width=5)
            px = x - 10 + (framed.width - (w + 20)) // 2
            py = y - 10 + (framed.height - (h + 20)) // 2
            bg.alpha_composite(plate, (px, py))
            bg.alpha_composite(framed, (px + 10, py + 10))
            draw = ImageDraw.Draw(bg)

            if seg.get("badgeText"):
                text = str(seg["badgeText"])
                tw = draw.textlength(text, font=pill_font) + 48
                bx, by = x + w - tw + 30, y - 34
                draw.rounded_rectangle([bx, by, bx + tw, by + 24 + sized(38)], radius=31, fill=accent2 + (255,))
                draw.text((bx + 24, by + 12), text, font=pill_font, fill=(20, 16, 10))

            # title / price / shipping band (below the safe area)
            y_text = 1530
            y_text = draw_center_text(draw, seg.get("title") or "", title_font, y_text, max_width=960, line_height=sized(66))
            pill_parts = []
            if seg.get("priceText"):
                pill_parts.append(str(seg["priceText"]))
            if seg.get("shippingLine"):
                pill_parts.append(str(seg["shippingLine"]))
            if pill_parts:
                joined = "   ·   ".join(pill_parts)
                tw = draw.textlength(joined, font=pill_font)
                draw.rounded_rectangle([(W - tw) / 2 - 28, y_text + 6, (W + tw) / 2 + 28, y_text + 28 + sized(44)], radius=16, fill=accent2 + (255,) if seg.get("priceText") else (0, 0, 0, 0))
                color = (20, 16, 10) if seg.get("priceText") else accent
                draw.text(((W - tw) / 2, y_text + 16), joined, font=pill_font, fill=color)

            # intro / outro generic stock text
            if i < intro_frames and props.get("introText"):
                text = str(props["introText"]).upper()
                font = fit_font(draw, text, intro_size, W - 124)
                tw = draw.textlength(text, font=font)
                half = int(intro_size * 0.58) + 16
                draw.rounded_rectangle([(W - tw) / 2 - 42, 193 - half, (W + tw) / 2 + 42, 193 + half], radius=half, fill=accent + (255,))
                draw.text((W / 2, 193), text, font=font, fill=(20, 16, 10), anchor="mm")
            outro_start = frames - intro_frames
            if i >= outro_start and props.get("outroText"):
                overlay = Image.new("RGBA", (W, H), (0, 0, 0, 128))
                bg.alpha_composite(overlay)
                draw = ImageDraw.Draw(bg)
                text = str(props["outroText"])
                lines_high = len(wrap_lines(draw, text, outro_font, 840)) * sized(62)
                half = lines_high / 2 + 40
                draw.rounded_rectangle([60, 960 - half, W - 60, 960 + half], radius=28, outline=accent + (255,), width=4)
                draw_center_text(draw, text, outro_font, 960 - lines_high / 2, max_width=840, line_height=sized(62))
            if props.get("banner"):
                draw_banner(bg, props["banner"], t, total_seconds, accent, accent2)
            if props.get("captions"):
                draw_captions(bg, props["captions"], t)
            yield bg.convert("RGB")

    encode_mp4(gen(), frames, fps, out_path, find_ffmpeg(), audio_path=audio_path)
    return out_path


def read_video_frames(path, fps):
    ffmpeg = find_ffmpeg()
    frames = []
    # Count frames via ffprobe-free approach: decode at fps until EOF.
    cmd = [ffmpeg, "-i", path, "-vf", f"fps={fps}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    frame_bytes = W * H * 3
    while True:
        buf = proc.stdout.read(frame_bytes)
        if len(buf) < frame_bytes:
            break
        frames.append(Image.frombytes("RGB", (W, H), buf))
    proc.wait()
    return frames or None


def main():
    ap = argparse.ArgumentParser(description="Render stock commercial backgrounds / placements")
    ap.add_argument("--spec", help="Backgrounds spec JSON (from lib/stockCommercials.js)")
    ap.add_argument("--out-dir", help="Directory for background mp4s")
    ap.add_argument("--preview-dir", help="Directory for preview PNG stills")
    ap.add_argument("--only", help="Comma-separated background ids to render")
    ap.add_argument("--commercial", help="Placement props JSON for a finished commercial")
    ap.add_argument("--out", help="Output mp4 for --commercial")
    ap.add_argument("--background", help="Rendered background mp4 to reuse under --commercial")
    ap.add_argument("--audio", help="Optional WAV/MP3 voiceover track to mux into --commercial")
    ap.add_argument("--fps", type=int, default=24)
    ap.add_argument("--max-frames", type=int, default=0, help="Smoke-test cap per background")
    args = ap.parse_args()

    if args.commercial:
        with open(args.commercial, "r", encoding="utf-8") as fh:
            props = json.load(fh)
        if isinstance(props, dict) and "commercial" in props:
            props = props["commercial"]
        out = args.out or "out/stock-commercial.mp4"
        render_commercial(props, out, background_path=args.background, fps=args.fps, audio_path=args.audio)
        print(f"commercial written: {out}")
        return 0

    if not args.spec or not args.out_dir:
        ap.error("--spec and --out-dir are required for background rendering")
    with open(args.spec, "r", encoding="utf-8") as fh:
        spec_doc = json.load(fh)
    backgrounds = spec_doc["backgrounds"] if isinstance(spec_doc, dict) else spec_doc
    only = {s.strip() for s in (args.only or "").split(",") if s.strip()}
    os.makedirs(args.out_dir, exist_ok=True)
    if args.preview_dir:
        os.makedirs(args.preview_dir, exist_ok=True)
    for spec in backgrounds:
        if only and spec["id"] not in only:
            continue
        out_path = os.path.join(args.out_dir, f"{spec['id']}.mp4")
        preview_path = os.path.join(args.preview_dir, f"{spec['id']}.png") if args.preview_dir else None
        print(f"rendering {spec['id']} ({spec.get('pattern')}, {spec.get('seconds')}s) ...", flush=True)
        render_background(spec, out_path, preview_path=preview_path, fps=args.fps, max_frames=args.max_frames or None)
        size = os.path.getsize(out_path)
        print(f"  -> {out_path} ({size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
