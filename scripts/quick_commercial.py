#!/usr/bin/env python3
"""
scripts/quick_commercial.py
Free, local 15s product commercial from ONE listing photo: no background removal, no paid APIs.

Look: a blurred, darkened copy of the product photo as backdrop, the real photo large and centered with a
soft shadow, slow zoom, big readable text, and a Kokoro voiceover (local TTS).
Four 3.75s beats: hook -> detail -> price -> call to action.

Usage:
  python scripts/quick_commercial.py --title "..." --price 19.99 --image-url https://i.ebayimg.com/.../s-l140.jpg \
      --condition "New" --out-dir out/commercials [--platform tiktok|instagram|facebook]
"""
import json
import argparse
import io
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request

import numpy as np
import soundfile as sf
from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

FFMPEG = os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg") or r"C:\Users\jjard\claude\viral-engine\ffmpeg_bin\ffmpeg.exe"
FONT = os.environ.get("COMMERCIAL_FONT") or (os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", "arialbd.ttf") if os.name == "nt" else "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
GOLD = (255, 215, 90)
BEAT_SECONDS = 3.75
FPS = 24
DEFAULT_MUSIC = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "music", "commercial_bed_15s.wav")
SIZES = {"tiktok": (1080, 1920, "Explore listing"),
         "instagram": (1080, 1920, "Explore listing"),
         "shorts": (1080, 1920, "Explore listing"),
         "3:4": (1080, 1440, "Explore listing"),
         "facebook": (1080, 1080, "Explore listing"),
         "reels": (1080, 1920, "Explore listing"),
         "youtube": (1920, 1080, "Explore listing"),
         "x": (1920, 1080, "Explore listing"),
         "linkedin": (1080, 1080, "View listing"),
         "threads": (1080, 1350, "Explore listing"),
         "pinterest": (1080, 1620, "Save and explore")}


def upgrade_ebay_url(url):
    """eBay thumbnails (s-l140) exist at s-l1600; other URLs pass through."""
    if re.search(r"i\.ebayimg\.com/.*/s-l\d+\.", url or ""):
        return re.sub(r"/s-l\d+\.", "/s-l1600.", url)
    return url


def trim_border(im, tol=18, pad=0.04):
    """Cut away plain white/flat margins (studio sheets, letterboxing) so the product fills the frame."""
    arr = np.asarray(im).astype(np.int16)
    corner = arr[0, 0]
    diff = np.abs(arr - corner).max(axis=2) > tol
    ys, xs = np.where(diff)
    if not len(xs):
        return im
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    if (x1 - x0) * (y1 - y0) > 0.85 * im.width * im.height:
        return im  # nothing worth trimming
    px, py = int((x1 - x0) * pad), int((y1 - y0) * pad)
    return im.crop((max(0, x0 - px), max(0, y0 - py), min(im.width, x1 + px), min(im.height, y1 + py)))


def load_image(url=None, path=None):
    if path:
        return trim_border(Image.open(path).convert("RGB"))
    req = urllib.request.Request(upgrade_ebay_url(url), headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return trim_border(Image.open(io.BytesIO(r.read())).convert("RGB"))


def close_up(im, frac=0.62):
    """Centre crop for the detail beat, so every beat is not the same shot."""
    w, h = int(im.width * frac), int(im.height * frac)
    l, t = (im.width - w) // 2, (im.height - h) // 2
    return im.crop((l, t, l + w, t + h))


_ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
         "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]


def number_words(n):
    """0..9999 in plain English, e.g. 51 -> 'fifty one', 1250 -> 'one thousand two hundred fifty'."""
    if n < 20:
        return _ONES[n]
    if n < 100:
        return _TENS[n // 10] + (" " + _ONES[n % 10] if n % 10 else "")
    if n < 1000:
        return _ONES[n // 100] + " hundred" + (" " + number_words(n % 100) if n % 100 else "")
    return number_words(n // 1000) + " thousand" + (" " + number_words(n % 1000) if n % 1000 else "")


def spoken_price(price):
    """10 -> 'ten dollars'; 10.51 -> 'ten dollars and fifty one cents'; 0.99 -> 'ninety nine cents'."""
    total_cents = int(round(float(price) * 100))
    dollars, cents = divmod(total_cents, 100)
    d = f"{number_words(dollars)} dollar{'' if dollars == 1 else 's'}" if dollars else ""
    c = f"{number_words(cents)} cent{'' if cents == 1 else 's'}" if cents else ""
    return f"{d} and {c}" if d and c else (d or c or "free")


def short_title(title, limit=48):
    title = re.sub(r"\s+", " ", re.sub(r"\b(brand new|new with tags|nwt|nib|nwot)\b[\s,-]*", "", title, flags=re.I)).strip(" -,")
    if len(title) <= limit:
        return title
    cut = title[:limit].rsplit(" ", 1)[0]
    return cut


def wrap(draw, text, font, max_w):
    lines, line = [], ""
    for word in text.split():
        test = f"{line} {word}".strip()
        if draw.textlength(test, font=font) <= max_w:
            line = test
        else:
            if line:
                lines.append(line)
            line = word
    return lines + ([line] if line else [])


def draw_text(canvas, text, y, size, color="white", max_w=None):
    w = canvas.width
    d = ImageDraw.Draw(canvas)
    font = ImageFont.truetype(FONT, size)
    for line in wrap(d, text, font, max_w or int(w * 0.88)):
        x = (w - d.textlength(line, font=font)) / 2
        d.text((x + 3, y + 4), line, font=font, fill=(0, 0, 0))
        d.text((x, y), line, font=font, fill=color)
        y += int(size * 1.22)
    return y


def backdrop(im, w, h):
    scale = max(w / im.width, h / im.height)
    bg = im.resize((int(im.width * scale) + 1, int(im.height * scale) + 1)).filter(ImageFilter.GaussianBlur(45))
    left, top = (bg.width - w) // 2, (bg.height - h) // 2
    bg = bg.crop((left, top, left + w, top + h))
    bg = Image.blend(bg, Image.new("RGB", (w, h), (8, 12, 24)), 0.72)
    vignette = Image.radial_gradient("L").resize((w, h))
    return Image.composite(Image.new("RGB", (w, h), (4, 6, 14)), bg, vignette.point(lambda v: int(v * 0.8)))


def place_product(canvas, im, top, max_w, max_h):
    scale = min(max_w / im.width, max_h / im.height)
    pic = im.resize((int(im.width * scale), int(im.height * scale)))
    x, y = (canvas.width - pic.width) // 2, top
    shadow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle((x + 8, y + 26, x + pic.width + 8, y + pic.height + 26), 36, fill=(0, 0, 0, 170))
    shadow = shadow.filter(ImageFilter.GaussianBlur(26))
    canvas.paste(shadow, (0, 0), shadow)
    mask = Image.new("L", pic.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, pic.width, pic.height), 32, fill=255)
    canvas.paste(pic, (x, y), mask)
    return y + pic.height


def build_beats(im, product, platform, script=None):
    """script: optional list of 4 {headline, voice} beats written for this site."""
    w, h, cta = SIZES[platform]
    sc = script if isinstance(script, list) and len(script) == 4 else None
    title = short_title(product["title"])
    price = product.get("price")
    price_txt = f"${float(price):,.2f}" if price not in (None, "") else None
    cond = (product.get("condition") or "").replace("_", " ").title()
    cond = None if cond.lower() in ("", "unknown") else cond
    s = h / 1920.0
    pic_h = int(h * 0.58)
    beats = []

    c = backdrop(im, w, h)
    top = int(150 * s)
    if sc:
        top = draw_text(c, sc[0]["headline"], top, int(70 * s), GOLD) + int(20 * s)
    y = draw_text(c, title, top, int(92 * s))
    place_product(c, im, int(max(y + 40 * s, 520 * s)), int(w * 0.9), pic_h)
    beats.append((c, sc[0]["voice"] if sc else f"{title}."))

    c = backdrop(im, w, h)
    y = draw_text(c, "Condition: " + cond if cond else (sc[1]["headline"] if sc else "Product details"), int(170 * s), int(70 * s), GOLD)
    end = place_product(c, close_up(im), int(max(y + 50 * s, 440 * s)), int(w * 0.9), pic_h)
    draw_text(c, sc[1]["headline"] if sc and cond else "See listing for details", end + int(70 * s), int(54 * s))
    beats.append((c, sc[1]["voice"] if sc else ("Condition: " + cond + ". " if cond else "") + "See listing for details."))

    c = backdrop(im, w, h)
    y = draw_text(c, price_txt or "Price not set", int(150 * s), int(120 * s), GOLD)
    place_product(c, im, int(max(y + 40 * s, 460 * s)), int(w * 0.9), pic_h)
    beats.append((c, f"Seller-set price: {spoken_price(price)}." if price_txt else "Price not set."))  # price voice is never AI-written

    c = backdrop(im, w, h)
    end = place_product(c, im, int(300 * s), int(w * 0.85), int(h * 0.42))
    y = draw_text(c, sc[3]["headline"] if sc else (f"Just {price_txt}" if price_txt else "Just listed"), end + int(90 * s), int(96 * s), GOLD)
    draw_text(c, cta, y + int(20 * s), int(64 * s))
    beats.append((c, sc[3]["voice"] if sc else "Explore the listing for details."))
    return beats


XFADE = 0.35


def xfade(segs, out):
    """Join beats with short crossfades. Every beat is held XFADE longer and beat i starts fading in at
    i * BEAT_SECONDS, so the total stays len(segs) * BEAT_SECONDS and the voice slots stay in sync."""
    if len(segs) == 1:
        shutil.copy(segs[0], out)
        return
    inputs, chain = [], []
    for i, seg in enumerate(segs):
        inputs += ["-i", seg]
        chain.append(f"[{i}:v]tpad=stop_mode=clone:stop_duration={XFADE}[p{i}]")
    prev = "[p0]"
    for i in range(1, len(segs)):
        chain.append(f"{prev}[p{i}]xfade=transition=fade:duration={XFADE}:offset={i * BEAT_SECONDS:.3f}[v{i}]")
        prev = f"[v{i}]"
    subprocess.run([FFMPEG, "-loglevel", "error", "-y", *inputs, "-filter_complex", ";".join(chain), "-map", prev,
                    "-t", f"{len(segs) * BEAT_SECONDS:.3f}", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", out],
                   check=True)


def make_voice(lines, pipeline_fn):
    """One 3.75s slot per beat, padded or trimmed, 24 kHz mono."""
    sr = 24000
    slot = int(BEAT_SECONDS * sr)
    parts = []
    for text in lines:
        arr = np.asarray(pipeline_fn(text), dtype=np.float32)
        parts.append(np.pad(arr[:slot], (0, max(0, slot - len(arr[:slot])))))
    return np.concatenate(parts), sr


def render(product, out_dir, platform="tiktok", speech=None, tag=None, music_path=None, script=None, style=None):
    w, h, _ = SIZES[platform]
    im = load_image(product.get("image_url"), product.get("image_path"))
    if style == "host":
        from scripts.vice_city_live import host_beats
        price = product.get("price")
        price_txt = f"${float(price):,.2f}" if price not in (None, "") else None
        beats = host_beats(im, {**product, "title": short_title(product["title"])}, w, h, script, price_txt)
        music_path = music_path if music_path != DEFAULT_MUSIC else None  # the show is voice only, like the clip
    else:
        beats = build_beats(im, product, platform, script)
    work = tempfile.mkdtemp(prefix="qc_")
    try:
        segs = []
        for i, (frame, _) in enumerate(beats):
            png, seg = os.path.join(work, f"b{i}.png"), os.path.join(work, f"s{i}.mp4")
            frame.save(png)
            zoom = "min(zoom+0.0006,1.07)" if i % 2 == 0 else "if(eq(on,1),1.07,max(zoom-0.0006,1.0))"
            subprocess.run([FFMPEG, "-loglevel", "error", "-y", "-loop", "1", "-i", png, "-vf",
                            f"zoompan=z='{zoom}':d=90:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={w}x{h}:fps={FPS},format=yuv420p",
                            "-t", str(BEAT_SECONDS), "-c:v", "libx264", "-crf", "18", seg], check=True)
            segs.append(seg)
        with open(os.path.join(work, "list.txt"), "w") as f:
            f.writelines(f"file '{s}'\n".replace("\\", "/") for s in segs)
        silent = os.path.join(work, "silent.mp4")
        xfade(segs, silent)
        os.makedirs(out_dir, exist_ok=True)
        name = tag or re.sub(r"[^a-z0-9]+", "-", product["title"].lower())[:40].strip("-")
        out = os.path.join(out_dir, f"{name}_{platform}{'_host' if style == 'host' else ''}.mp4")
        audio_inputs = ["-i", silent]
        filters = []
        audio_labels = []
        if speech is not None:
            wav = os.path.join(work, "voice.wav")
            audio, sr = make_voice([t for _, t in beats], speech)
            sf.write(wav, audio, sr)
            audio_inputs += ["-i", wav]
            filters.append("[1:a]volume=1.0[voice]")
            audio_labels.append("[voice]")
        chosen_music = music_path if style == "host" else (music_path or DEFAULT_MUSIC)
        if chosen_music and os.path.isfile(chosen_music):
            audio_inputs += ["-stream_loop", "-1", "-i", chosen_music]
            music_index = 2 if speech is not None else 1
            filters.append(f"[{music_index}:a]volume=0.18[music]")
            audio_labels.append("[music]")
        if audio_labels:
            total = BEAT_SECONDS * len(segs)
            filters.append("".join(audio_labels) + f"amix=inputs={len(audio_labels)}:duration=first:dropout_transition=1,"
                           f"afade=t=in:d=0.3,afade=t=out:st={max(0.0, total - 0.8):.2f}:d=0.8[aout]")
            subprocess.run([FFMPEG, "-loglevel", "error", "-y", *audio_inputs, "-filter_complex", ";".join(filters),
                            "-map", "0:v:0", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest", out], check=True)
        else:
            shutil.copy(silent, out)
        return out
    finally:
        shutil.rmtree(work, ignore_errors=True)


def load_script(path):
    if not path:
        return None
    with open(path, encoding="utf-8") as f:
        beats = json.load(f).get("beats")
    ok = isinstance(beats, list) and len(beats) == 4 and all(b.get("headline") and b.get("voice") for b in beats)
    return beats if ok else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--title", required=True)
    ap.add_argument("--price")
    ap.add_argument("--condition")
    ap.add_argument("--image-url")
    ap.add_argument("--image-path")
    ap.add_argument("--platform", default="tiktok", choices=list(SIZES))
    ap.add_argument("--out-dir", default="out/commercials")
    ap.add_argument("--music-path", default=DEFAULT_MUSIC)
    ap.add_argument("--style", choices=["quick", "host"], default="quick", help="host = Vice City Live late-night host segment")
    ap.add_argument("--no-voice", action="store_true")
    ap.add_argument("--script-json", help="path to a JSON file with 4 {headline, voice} beats for this site")
    ap.add_argument("--beat-seconds", type=float, help="seconds per beat (4 beats); sets total length per site")
    a = ap.parse_args()
    if a.beat_seconds:
        global BEAT_SECONDS
        BEAT_SECONDS = max(1.0, min(15.0, a.beat_seconds))
    speech = None
    if not a.no_voice:
        from scripts.voice_music_factory import generate_speech_array
        speech = generate_speech_array
        if a.style == "host":
            from scripts.vice_city_live import HOST_VOICE
            speech = lambda text: generate_speech_array(text, voice=HOST_VOICE)  # noqa: E731
    print(render({"title": a.title, "price": a.price, "condition": a.condition,
                  "image_url": a.image_url, "image_path": a.image_path}, a.out_dir, a.platform, speech, music_path=a.music_path,
                 script=load_script(a.script_json), style=a.style))


if __name__ == "__main__":
    main()
