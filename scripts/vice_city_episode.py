#!/usr/bin/env python3
"""Create local Vice City Live YouTube episodes and Shorts from private stock JSON.

Run: python scripts/vice_city_episode.py --count 3 --out-dir out/vice-city-live
Optional: --show-name "My Show" or VCL_SHOW_NAME="My Show".
Never uploads or posts. Requires ffmpeg, Pillow, Kokoro dependencies, and the existing neon set.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


def _render_deps():
    import numpy as np
    import soundfile as sf
    from scripts import quick_commercial as qc
    from scripts import vice_city_live as vcl
    return np, sf, qc, vcl


def _price_words(price):
    # Keep data/script validation importable without optional media-rendering dependencies.
    dollars, cents = divmod(int(round(float(price) * 100)), 100)
    def words(n):
        ones = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
        tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
        if n < 20: return ones[n]
        if n < 100: return tens[n // 10] + (" " + ones[n % 10] if n % 10 else "")
        if n < 1000: return ones[n // 100] + " hundred" + (" " + words(n % 100) if n % 100 else "")
        return words(n // 1000) + " thousand" + (" " + words(n % 1000) if n % 1000 else "")
    d = f"{words(dollars)} dollar{'s' if dollars != 1 else ''}" if dollars else ""
    c = f"{words(cents)} cent{'s' if cents != 1 else ''}" if cents else ""
    return f"{d} and {c}" if d and c else (d or c or "free")

DATA_STORE = ROOT / "data" / "store.json"
# Josh's own cold open (his host clip), played before every episode. Set VCL_INTRO_CLIP="" to skip it.
DEFAULT_INTRO_CLIP = Path.home() / "Downloads" / "vice-city-live-episode-video-for-clone-v3.mp4"


def intro_clip(cli_value=None, environ=None):
    """The episode starter clip, or None when it is switched off or missing."""
    env = os.environ if environ is None else environ
    value = cli_value if cli_value is not None else env.get("VCL_INTRO_CLIP", str(DEFAULT_INTRO_CLIP))
    return Path(value) if value and Path(value).is_file() else None


def prepend_intro(ffmpeg, clip, body, output):
    """Clip first, then the episode: both fitted to 1920x1080 at 24 fps with 24 kHz mono sound."""
    fit = "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p"
    snd = "aresample=24000,aformat=channel_layouts=mono"
    filters = f"[0:v]{fit}[v0];[0:a]{snd}[a0];[1:v]{fit}[v1];[1:a]{snd}[a1];[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]"
    subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(clip), "-i", str(body),
                    "-filter_complex", filters, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-crf", "20",
                    "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(output)], check=True)
DATA_INTAKE = ROOT / "data" / "intake-items.json"


def show_name(cli_value=None, environ=None):
    return (cli_value or (environ or os.environ).get("VCL_SHOW_NAME") or "Vice City Live").strip() or "Vice City Live"


def _first(*values):
    for value in values:
        if value is not None and str(value).strip():
            return value


def _image(value):
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return _first(value.get("url"), value.get("path"), value.get("src"))
    return None


def _normalize(row, source):
    if not isinstance(row, dict):
        return None
    if source == "store":
        p = row.get("payload") if isinstance(row.get("payload"), dict) else row
        data = p.get("input") if isinstance(p.get("input"), dict) else p
        title = _first(data.get("title"), data.get("itemTitle"), data.get("name"))
        price = _first(data.get("price"), data.get("selectedPrice"), p.get("price"))
        imgs = p.get("imageUrls") or data.get("imageUrls") or data.get("images")
        image = _image(imgs[0]) if isinstance(imgs, list) and imgs else _image(_first(data.get("image_url"), data.get("imageUrl"), data.get("image")))
        # Listing outputs are marketplace-specific titles; use only existing values.
        if not title and isinstance(p.get("outputs"), list) and p["outputs"]:
            first = p["outputs"][0]
            if isinstance(first, dict):
                title = first.get("title")
    else:
        data = row.get("draft") if isinstance(row.get("draft"), dict) else row
        price_data = row.get("price") if isinstance(row.get("price"), dict) else {}
        title = _first(data.get("title"), data.get("name"))
        price = _first(price_data.get("suggested"), data.get("price"), row.get("price") if not isinstance(row.get("price"), dict) else None)
        photos = row.get("photos") or []
        image = _image(photos[0]) if photos else _image(_first(data.get("image_url"), data.get("imageUrl"), data.get("image")))
    try:
        number = float(str(price).replace("$", "").replace(",", ""))
        if not __import__("math").isfinite(number) or number < 0:
            return None
    except (TypeError, ValueError):
        return None
    if not title or not str(title).strip() or not image:
        return None
    if not (str(image).startswith(("https://", "http://")) or Path(str(image)).is_file()):
        return None
    return {"title": str(title).strip(), "price": number, "image_url": str(image) if str(image).startswith(("https://", "http://")) else None,
            "image_path": str(image) if Path(str(image)).is_file() else None, "source": source}


def pick_items(store_data, intake_data, count=None):
    """Pick eligible real rows only; no fallback or synthetic data."""
    rows = []
    if isinstance(store_data, dict):
        listings = store_data.get("listings", {})
        rows.extend(listings.values() if isinstance(listings, dict) else listings if isinstance(listings, list) else [])
    elif isinstance(store_data, list):
        rows.extend(store_data)
    if isinstance(intake_data, list):
        rows.extend(intake_data)
    result = []
    seen = set()
    for row in rows:
        source = "intake" if isinstance(row, dict) and ("draft" in row or "photos" in row) else "store"
        item = _normalize(row, source)
        if item:
            key = (item["title"], item["price"], item["image_url"] or item["image_path"])
            if key not in seen:
                seen.add(key)
                result.append(item)
    return result[:count] if count is not None else result


def load_stock(count=None, store_path=DATA_STORE, intake_path=DATA_INTAKE):
    missing = [str(p) for p in (store_path, intake_path) if not Path(p).is_file()]
    if missing:
        raise FileNotFoundError("Required private stock file(s) missing: " + ", ".join(missing) + ". Provide data/store.json and data/intake-items.json; no stock is generated.")
    return pick_items(json.loads(Path(store_path).read_text(encoding="utf-8")), json.loads(Path(intake_path).read_text(encoding="utf-8")), count)


def item_script(item, show):
    return [f"Good evening, welcome to {show}.", f"Tonight's find: {item['title']}.",
            f"The real listed price is {_price_words(item['price'])}.", "Stay right here. Good night, everybody."]


def youtube_metadata(show, items):
    titles = [x["title"] for x in items]
    return {"title": f"{show} | Tonight's Finds", "description": f"A new episode of {show}, featuring: " + "; ".join(titles) + ".\n\nThis video uses AI-generated or synthetic voice and visuals. Remember to tick YouTube's altered or synthetic AI content box when uploading.",
            "tags": list(dict.fromkeys([show, "Vice City Live", "late night", "product showcase", "reseller finds"]))}


def _voice(text, voice):
    from scripts.voice_music_factory import generate_speech_array
    import numpy as np
    return np.asarray(generate_speech_array(text, voice=voice), dtype=np.float32)


def _frame(item, show, w, h, label):
    np, sf, qc, vcl = _render_deps()
    canvas = vcl.set_frame(w, h).convert("RGBA")
    scale = min(w, h) / 1080
    vcl.show_bug(canvas, scale, show_name=show)
    if item:
        pic = qc.load_image(item.get("image_url"), item.get("image_path"))
        vcl.product_card(canvas, pic, vcl.card_box(w, h))
        vcl.lower_third(canvas, label, item["title"], scale)
        if label == "THE PRICE":
            vcl.neon_text(canvas, f"${item['price']:,.2f}", (w // 2, int(h * .48)), int(72 * scale), vcl.PINK, anchor="mm")
    else:
        vcl.neon_text(canvas, show.upper(), (w // 2, h // 2), int(78 * scale), vcl.PINK, anchor="mm")
        vcl.lower_third(canvas, "TONIGHT", "Real finds. Real prices.", scale)
    return canvas.convert("RGB")


def _render_video(items, show, output, portrait=False):
    np, sf, qc, vcl = _render_deps()
    ffmpeg = qc.FFMPEG
    if not shutil.which(ffmpeg) and not Path(ffmpeg).is_file():
        raise RuntimeError("ffmpeg not found; set FFMPEG_PATH or install ffmpeg")
    w, h = (1080, 1920) if portrait else (1920, 1080)
    voice = vcl.HOST_VOICE
    clips = []
    # Intro, four short spoken lines per item, outro; each speech line has a deliberate pause.
    if not portrait:
        clips.append((None, f"Welcome to {show}. Let's see what we found tonight.", "INTRO"))
    for item in items:
        if portrait:
            lines = [f"Tonight on {show}.", item["title"] + ".", "The price is " + _price_words(item["price"]) + ".", "See you next time."]
            clips.append((item, " ".join(lines), "TONIGHT'S FIND"))
        else:
            lines = item_script(item, show)
            clips.extend((item, line, tag) for line, tag in zip(lines, ("WELCOME", "TONIGHT'S FIND", "THE PRICE", "SIGN-OFF")))
    if not portrait:
        clips.append((None, f"That's tonight on {show}. Thanks for staying up with us. Good night.", "OUTRO"))
    with tempfile.TemporaryDirectory(prefix="vcl_episode_") as temp:
        audio_parts, stills, durations = [], [], []
        sr = 24000
        for i, (item, text, label) in enumerate(clips):
            frame = _frame(item, show, w, h, label)
            png = os.path.join(temp, f"frame_{i:03d}.png")
            frame.save(png); stills.append(png)
            speech = _voice(text, voice)
            if len(speech) == 0:
                speech = np.zeros(1, dtype=np.float32)
            pause = np.zeros(int(sr * 0.48), dtype=np.float32)
            audio_parts.extend((speech, pause))
            durations.append(len(speech) / sr + 0.48)
        wav = os.path.join(temp, "voice.wav")
        sf.write(wav, np.concatenate(audio_parts), sr)
        inputs = []
        for path, seconds in zip(stills, durations):
            inputs.extend(["-loop", "1", "-t", "%.3f" % seconds, "-i", path])
        filters = "".join(f"[{i}:v]scale={w}:{h},setsar=1,format=yuv420p[v{i}];" for i in range(len(stills)))
        filters += "".join(f"[v{i}]" for i in range(len(stills))) + f"concat=n={len(stills)}:v=1:a=0[vout]"
        cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *inputs, "-i", wav, "-filter_complex", filters,
               "-map", "[vout]", "-map", f"{len(stills)}:a:0", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-shortest", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(output)]
        subprocess.run(cmd, check=True)


def render_episode(items, out_dir, show=None, intro=None):
    show = show_name(show)
    if not items:
        raise ValueError("No stock items have a title, real photo and price.")
    _, _, _, vcl = _render_deps()
    if not Path(vcl.SET_IMAGE).is_file():
        raise FileNotFoundError(f"Vice City Live neon set is missing: {vcl.SET_IMAGE}")
    out_dir = Path(out_dir); out_dir.mkdir(parents=True, exist_ok=True)
    episode = out_dir / "vice-city-live-episode.mp4"
    clip = intro_clip(intro)
    if clip:
        body = out_dir / "episode-body.mp4"
        _render_video(items, show, body)
        prepend_intro(_render_deps()[2].FFMPEG, clip, body, episode)
        body.unlink()
    else:
        _render_video(items, show, episode)
    for i, item in enumerate(items, 1):
        _render_video([item], show, out_dir / f"short-{i:02d}.mp4", portrait=True)
    (out_dir / "youtube.json").write_text(json.dumps(youtube_metadata(show, items), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return episode


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, help="maximum number of eligible real stock items")
    parser.add_argument("--show-name", help="overrides VCL_SHOW_NAME")
    parser.add_argument("--out-dir", default="out/vice-city-live")
    parser.add_argument("--intro-clip", help="episode starter clip; overrides VCL_INTRO_CLIP, empty string skips it")
    args = parser.parse_args(argv)
    try:
        items = load_stock(args.count)
        if args.count and len(items) < args.count:
            print(f"Note: only {len(items)} eligible real stock item(s) found.", file=sys.stderr)
        print(render_episode(items, args.out_dir, show_name(args.show_name), args.intro_clip))
    except (FileNotFoundError, ValueError, json.JSONDecodeError, RuntimeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
