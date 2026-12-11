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
        images = [_image(v) for v in imgs] if isinstance(imgs, list) else []
        images = [v for v in images if v]
        if not images:
            one = _image(_first(data.get("image_url"), data.get("imageUrl"), data.get("image")))
            images = [one] if one else []
        image = images[0] if images else None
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
        images = [_image(v) for v in photos] if isinstance(photos, list) else []
        images = [v for v in images if v]
        if not images:
            one = _image(_first(data.get("image_url"), data.get("imageUrl"), data.get("image")))
            images = [one] if one else []
        image = images[0] if images else None
    try:
        number = float(str(price).replace("$", "").replace(",", ""))
        if not __import__("math").isfinite(number) or number < 0:
            return None
    except (TypeError, ValueError):
        return None
    if not title or not str(title).strip() or not image:
        return None
    images = [v for v in images if str(v).startswith(("https://", "http://")) or Path(str(v)).is_file()]
    if not images:
        return None
    return {"title": str(title).strip(), "price": number,
            "images": [{"image_url": str(v) if str(v).startswith(("https://", "http://")) else None,
                        "image_path": str(v) if Path(str(v)).is_file() else None} for v in images],
            "image_url": str(image) if str(image).startswith(("https://", "http://")) else None,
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


LESSONS_FILE = Path(__file__).with_name("vice_city_lessons.json")
EPISODE_LOG = Path("out/vice-city-live/episode-log.json")
DEFAULT_LESSONS = {"priorities": ["price said in the first 5 seconds of each item", "lines under 12 words", "hook line first"], "ratings": []}


def read_lessons(path=LESSONS_FILE):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return {**DEFAULT_LESSONS, **data}
    except (OSError, json.JSONDecodeError):
        return dict(DEFAULT_LESSONS)


def item_script(item, show, lessons_path=LESSONS_FILE):
    lessons = read_lessons(lessons_path)
    priorities = " ".join(lessons.get("priorities", [])).lower()
    title = item["title"].strip().rstrip(".")
    hook = "Here's tonight's find." if "hook line first" in priorities else f"Tonight on {show}."
    price = f"Price: {_price_words(item['price'])}."
    title_words = title.split()
    title_lines = []
    max_words = 11 if "lines under 12 words" in priorities else max(1, len(title_words))
    for start in range(0, len(title_words), max_words):
        title_lines.append(" ".join(title_words[start:start + max_words]) + ("." if start + max_words >= len(title_words) else ""))
    close = "Stay with us. Good night."
    return [hook, price, *title_lines, close]


def episode_log(items, scripts, item_durations, total_seconds, intro_seconds=0.0, opening_silent_seconds=1.5):
    elapsed = intro_seconds + opening_silent_seconds
    first_price = None
    log_items = []
    for item, lines, duration in zip(items, scripts, item_durations):
        # Price is the second short line; estimate its onset using its preceding line's speech duration.
        onset = elapsed + min(2.0, max(0.0, len(lines[0].split()) * 0.28))
        if first_price is None:
            first_price = onset
        log_items.append({"title": item["title"], "price": item["price"], "photos": [p.get("image_url") or p.get("image_path") for p in item.get("images", [])],
                          "script_lines": lines, "line_word_counts": [len(line.split()) for line in lines], "line_char_counts": [len(line) for line in lines], "length_seconds": round(duration, 2), "seconds_until_price": round(onset - elapsed, 2)})
        elapsed += duration
    return {"items": log_items, "total_length_seconds": round(total_seconds, 2), "seconds_until_first_price": round(first_price or 0, 2)}


def record_rating(rating, log_path=EPISODE_LOG, lessons_path=LESSONS_FILE):
    rating = int(rating)
    if rating < 1 or rating > 5:
        raise ValueError("Rating must be an integer from 1 to 5")
    log = json.loads(Path(log_path).read_text(encoding="utf-8"))
    lessons = read_lessons(lessons_path)
    lessons.setdefault("ratings", []).append({"rating": rating, "total_length_seconds": log.get("total_length_seconds"), "item_count": len(log.get("items", []))})
    Path(lessons_path).write_text(json.dumps(lessons, indent=2, ensure_ascii=False) + "\\n", encoding="utf-8")
    return lessons


def youtube_metadata(show, items):
    titles = [x["title"] for x in items]
    return {"title": f"{show} | Tonight's Finds", "description": f"A new episode of {show}, featuring: " + "; ".join(titles) + ".\n\nThis video uses AI-generated or synthetic voice and visuals. Remember to tick YouTube's altered or synthetic AI content box when uploading.",
            "tags": list(dict.fromkeys([show, "Vice City Live", "late night", "product showcase", "reseller finds"]))}


def _voice(text, voice):
    from scripts.voice_music_factory import generate_speech_array
    import numpy as np
    return np.asarray(generate_speech_array(text, voice=voice), dtype=np.float32)


def _frame(item, show, w, h, label, photo=None):
    np, sf, qc, vcl = _render_deps()
    from PIL import Image, ImageFilter
    set_img = vcl.set_frame(w, h).convert("RGB")
    # The neon set remains only as a dark, blurred backdrop; never show the host behind item narration.
    bg = set_img.filter(ImageFilter.GaussianBlur(max(18, min(w, h) // 22)))
    bg = Image.blend(bg, Image.new("RGB", (w, h), (6, 4, 18)), 0.58).convert("RGBA")
    if item:
        # Preserve the blurred neon room around the edges but mask the host silhouette entirely.
        from PIL import ImageDraw
        draw = ImageDraw.Draw(bg)
        draw.ellipse((int(w*.23), int(h*.10), int(w*.72), int(h*.92)), fill=(6, 4, 18, 255))
    if item and photo:
        pic = qc.load_image(photo.get("image_url"), photo.get("image_path"))
        max_w, max_h = int(w * .90), int(h * .69)
        scale = min(max_w / pic.width, max_h / pic.height)
        pic = pic.resize((max(1, int(pic.width * scale)), max(1, int(pic.height * scale))), Image.Resampling.LANCZOS)
        x, y = (w-pic.width)//2, int(h*.08) + max(0, (int(h*.70)-pic.height)//2)
        bg.paste(pic, (x, y))
        vcl.show_bug(bg, min(w,h)/1080, show_name=show)
        vcl.lower_third(bg, label, item["title"], min(w,h)/1080)
        if label == "THE PRICE":
            vcl.neon_text(bg, f"${item['price']:,.2f}", (w//2, int(h*.78)), int(min(w,h)*.075), vcl.PINK, anchor="mm")
    return bg.convert("RGB")


def _render_video(items, show, output, portrait=False, with_intro=True):
    np, sf, qc, vcl = _render_deps()
    ffmpeg = qc.FFMPEG
    if not shutil.which(ffmpeg) and not Path(ffmpeg).is_file():
        raise RuntimeError("ffmpeg not found; set FFMPEG_PATH or install ffmpeg")
    w, h = (1080, 1920) if portrait else (1920, 1080)
    sr, pause_s, host_beat = 24000, .35, 1.5
    voice = vcl.HOST_VOICE
    scripts = [item_script(item, show) for item in items]
    with tempfile.TemporaryDirectory(prefix="vcl_episode_") as temp:
        audio = [np.zeros(int(sr*host_beat), np.float32)]
        scenes = []
        # Silent host/set beat directly after the intro clip (or at the episode open).
        opening = vcl.set_frame(w,h).convert("RGB")
        vcl.show_bug(opening, min(w,h)/1080, show_name=show)
        opening_path = os.path.join(temp, "opening-silent.png")
        opening.save(opening_path)
        scenes.append((opening_path, host_beat, False))
        item_durations = []
        scripts_used = []
        for index, (item, lines) in enumerate(zip(items, scripts)):
            lines_audio = [_voice(line, voice) for line in lines]
            duration = sum(len(a)/sr + pause_s for a in lines_audio)
            item_durations.append(duration)
            scripts_used.append(lines)
            photos = item.get("images") or [{"image_url": item.get("image_url"), "image_path": item.get("image_path")}]
            for line_index, (line, spoken) in enumerate(zip(lines, lines_audio)):
                line_duration = len(spoken)/sr + pause_s
                audio.append(np.concatenate((spoken, np.zeros(int(sr*pause_s), np.float32))))
                each = max(.1, line_duration / max(1,len(photos)))
                label = "THE PRICE" if line.startswith("Price:") else "TONIGHT'S FIND"
                for pidx, photo in enumerate(photos):
                    frame = _frame(item, show, w, h, label, photo)
                    still = os.path.join(temp, f"item{index}_{line_index}_{pidx}.png")
                    frame.save(still)
                    scenes.append((still, each, True))
            if index < len(items)-1 or not portrait:
                # Silent short host/set beat between items and the closing beat. No narration in this shot.
                host = vcl.set_frame(w,h).convert("RGB")
                host = host.filter(__import__("PIL.ImageFilter", fromlist=["GaussianBlur"]).GaussianBlur(0))
                vcl.show_bug(host, min(w,h)/1080, show_name=show)
                still = os.path.join(temp, f"silent{index}.png")
                host.save(still)
                scenes.append((still, host_beat, False))
                audio.append(np.zeros(int(sr*host_beat), np.float32))
        wav = os.path.join(temp, "voice.wav")
        all_audio = np.concatenate(audio) if audio else np.zeros(1, np.float32)
        sf.write(wav, all_audio, sr)
        video_inputs, filters = [], []
        for i,(still,duration,is_item) in enumerate(scenes):
            video_inputs += ["-loop","1","-t",f"{duration:.3f}","-i",still]
            filters.append(f"[{i}:v]scale={w}:{h},zoompan=z='min(zoom+0.00025,1.035)':d=1:s={w}x{h}:fps=24,setsar=1,format=yuv420p[v{i}]")
        filters.append("".join(f"[v{i}]" for i in range(len(scenes)))+f"concat=n={len(scenes)}:v=1:a=0[vout]")
        cmd=[ffmpeg,"-hide_banner","-loglevel","error","-y",*video_inputs,"-i",wav,"-filter_complex",";".join(filters),"-map","[vout]","-map",f"{len(scenes)}:a:0","-c:v","libx264","-preset","medium","-crf","20","-c:a","aac","-b:a","160k","-shortest","-pix_fmt","yuv420p","-movflags","+faststart",str(output)]
        subprocess.run(cmd,check=True)
        return item_durations, scripts_used, len(all_audio)/sr

def _media_duration(path):
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return 0.0
    result = subprocess.run([ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(path)], capture_output=True, text=True)
    try:
        return max(0.0, float(result.stdout.strip())) if result.returncode == 0 else 0.0
    except ValueError:
        return 0.0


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
        durations, scripts, body_seconds = _render_video(items, show, body)
        prepend_intro(_render_deps()[2].FFMPEG, clip, body, episode)
        intro_seconds = _media_duration(clip)
        body.unlink()
    else:
        durations, scripts, body_seconds = _render_video(items, show, episode)
        intro_seconds = 0.0
    for i, item in enumerate(items, 1):
        _render_video([item], show, out_dir / f"short-{i:02d}.mp4", portrait=True)
    (out_dir / "youtube.json").write_text(json.dumps(youtube_metadata(show, items), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    log = episode_log(items, scripts, durations, body_seconds + intro_seconds, intro_seconds=intro_seconds)
    log["intro_length_seconds"] = round(intro_seconds, 2)
    log["show_name"] = show
    (out_dir / "episode-log.json").write_text(json.dumps(log, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return episode


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, help="maximum number of eligible real stock items")
    parser.add_argument("--show-name", help="overrides VCL_SHOW_NAME")
    parser.add_argument("--out-dir", default="out/vice-city-live")
    parser.add_argument("--intro-clip", help="episode starter clip; overrides VCL_INTRO_CLIP, empty string skips it")
    parser.add_argument("--rate", type=int, choices=range(1, 6), help="record your 1-5 rating of the last episode in the lessons file")
    args = parser.parse_args(argv)
    if args.rate is not None:
        log_path = Path(args.out_dir) / "episode-log.json"
        try:
            record_rating(args.rate, log_path=log_path)
            print(f"Saved rating {args.rate}/5 to {LESSONS_FILE}")
        except (FileNotFoundError, json.JSONDecodeError, ValueError) as exc:
            parser.error(f"Could not rate last episode: {exc}")
        return
    try:
        items = load_stock(args.count)
        if args.count and len(items) < args.count:
            print(f"Note: only {len(items)} eligible real stock item(s) found.", file=sys.stderr)
        print(render_episode(items, args.out_dir, show_name(args.show_name), args.intro_clip))
    except (FileNotFoundError, ValueError, json.JSONDecodeError, RuntimeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
