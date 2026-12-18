#!/usr/bin/env python3
"""
BossListers Commercial Cutter Engine
Generates verified 15s, 24fps, H.264 commercial videos for TikTok (9:16), Instagram (9:16), and Facebook (1:1).
Enforces strict 4-beat structure, Ken Burns drift motion, clean floating white text with shadow (no boxes/panels/pills),
and a 6-point verification gate.
"""

import os
import sys
import json
import math
import shutil
import tempfile
import subprocess
import re
from urllib.parse import urlparse
# Pillow, Kokoro TTS, NumPy, and SoundFile are optional until a render is requested.
# Narration is generated locally only; no paid speech service is called.

FFMPEG_PATH = os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg") or r"C:\Users\jjard\claude\viral-engine\ffmpeg_bin\ffmpeg.exe"
FFPROBE_PATH = os.environ.get("FFPROBE_PATH") or shutil.which("ffprobe") or r"C:\Users\jjard\claude\viral-engine\ffmpeg_bin\ffprobe.exe"
FONT_PATH = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", "arialbd.ttf")
DEFAULT_MUSIC_PROMPT = "upbeat cheerful commercial background music, no vocals"
FOLLOWER_FPS = 24
FOLLOWER_DURATION_SECONDS = 18
FOLLOWER_WIDTH = 1080
FOLLOWER_HEIGHT = 1920
MUSIC_LIBRARY_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "music", "library")
MUSIC_LIBRARY_MANIFEST = os.path.join(MUSIC_LIBRARY_DIR, "manifest.json")

TOTAL_FRAMES = 360  # 15.0s at 24fps
FPS = 24
BEAT_FRAMES = 90    # 3.75s per beat

PLATFORM_SPECS = {
    "tiktok": {
        "width": 1080,
        "height": 1920,
        "aspect": "9:16",
        "cta": "Shop now on TikTok Shop",
        "suffix": "_tiktok_9_16.mp4"
    },
    "instagram": {
        "width": 1080,
        "height": 1920,
        "aspect": "9:16",
        "cta": "Shop now on Instagram",
        "suffix": "_instagram_9_16.mp4"
    },
    "facebook": {
        "width": 1080,
        "height": 1080,
        "aspect": "1:1",
        "cta": "Find it on Facebook Marketplace",
        "suffix": "_facebook_1_1.mp4"
    }
}


def draw_floating_text(draw, text, pos, font, fill=(255, 255, 255), shadow_color=(0, 0, 0), shadow_offsets=None):
    """
    Renders clean floating white text with deep drop shadow.
    STRICT RULE: NO boxes, panels, or pills behind text, ever.
    """
    x, y = pos
    if shadow_offsets is None:
        shadow_offsets = [(4, 4), (4, -4), (-4, 4), (-4, -4), (0, 5), (5, 0), (0, -5), (-5, 0), (6, 6)]
    # Rich drop shadow for floating separation
    for ox, oy in shadow_offsets:
        draw.text((x + ox, y + oy), text, font=font, fill=shadow_color, anchor="mm")
    # Crisp white text
    draw.text((x, y), text, font=font, fill=fill, anchor="mm")


def load_turntable_frames(gif_path, max_frames=30):
    """Extracts turntable frames as RGBA Pillow images."""
    try:
        from PIL import Image
    except ImportError:
        return []
    frames = []
    if not gif_path or not os.path.exists(gif_path):
        return frames
    try:
        im = Image.open(gif_path)
        step = max(1, im.n_frames // max_frames)
        for i in range(0, im.n_frames, step):
            im.seek(i)
            frame = im.convert("RGBA")
            frames.append(frame.copy())
            if len(frames) >= max_frames:
                break
    except Exception as e:
        print(f"Warning loading turntable GIF: {e}", file=sys.stderr)
    return frames


def render_commercial_video(platform_key, title, brand, condition, price, free_shipping, stills, turntable_path, output_path):
    """
    Renders a single 15.0s, 24fps, H.264 commercial for a specific platform using clean frame sequences.
    """
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError as exc:
        raise RuntimeError("Commercial rendering requires Pillow. Install requirements-card-brain.txt.") from exc
    spec = PLATFORM_SPECS[platform_key]
    W, H = spec["width"], spec["height"]
    cta_text = spec["cta"]

    # Fonts sized proportionally
    title_font_size = int(W * 0.056)
    sub_font_size = int(W * 0.044)
    price_font_size = int(W * 0.092)
    cta_font_size = int(W * 0.050)

    try:
        font_title = ImageFont.truetype(FONT_PATH, title_font_size)
        font_sub = ImageFont.truetype(FONT_PATH, sub_font_size)
        font_price = ImageFont.truetype(FONT_PATH, price_font_size)
        font_cta = ImageFont.truetype(FONT_PATH, cta_font_size)
    except Exception:
        font_title = ImageFont.load_default()
        font_sub = ImageFont.load_default()
        font_price = ImageFont.load_default()
        font_cta = ImageFont.load_default()

    # Load stills
    loaded_stills = []
    for s_path in stills:
        if os.path.exists(s_path):
            try:
                loaded_stills.append(Image.open(s_path).convert("RGBA"))
            except Exception as e:
                print(f"Warning loading still {s_path}: {e}", file=sys.stderr)
    
    if not loaded_stills:
        raise ValueError(f"No valid stills found to render commercial. Provided: {stills}")

    tt_frames = load_turntable_frames(turntable_path) if turntable_path else []

    still_beat1 = loaded_stills[0]
    still_beat2 = loaded_stills[1 % len(loaded_stills)]
    still_beat3 = loaded_stills[2 % len(loaded_stills)]
    still_beat4 = loaded_stills[0]

    # Pre-render studio gradient background
    bg_grad = Image.new("RGB", (W, H))
    bg_draw = ImageDraw.Draw(bg_grad)
    for y in range(H):
        ratio = y / float(H)
        r = int(22 - ratio * 13)
        g = int(28 - ratio * 16)
        b = int(36 - ratio * 20)
        bg_draw.line([(0, y), (W, y)], fill=(r, g, b))

    # Working temp directory for frames
    temp_dir = tempfile.mkdtemp(prefix=f"comm_{platform_key}_")

    try:
        for f_idx in range(TOTAL_FRAMES):
            beat_idx = f_idx // BEAT_FRAMES      # 0, 1, 2, 3
            beat_prog = (f_idx % BEAT_FRAMES) / float(BEAT_FRAMES) # 0.0 to 1.0

            frame = bg_grad.copy()
            draw = ImageDraw.Draw(frame)

            # Ken Burns drift and asset selection per beat
            if beat_idx == 0:
                current_still = still_beat1
                zoom = 1.00 + 0.08 * beat_prog
                pan_x = 0
                pan_y = int(-12 * beat_prog)
            elif beat_idx == 1:
                if tt_frames:
                    tt_idx = int(beat_prog * len(tt_frames)) % len(tt_frames)
                    current_still = tt_frames[tt_idx]
                    zoom = 1.04
                    pan_x = 0
                    pan_y = 0
                else:
                    current_still = still_beat2
                    zoom = 1.08 - 0.06 * beat_prog
                    pan_x = int(12 * math.sin(beat_prog * math.pi))
                    pan_y = 0
            elif beat_idx == 2:
                current_still = still_beat3
                zoom = 1.02 + 0.08 * beat_prog
                pan_x = int(-12 * math.sin(beat_prog * math.pi))
                pan_y = int(8 * beat_prog)
            else: # Beat 4
                current_still = still_beat4
                zoom = 1.05 + 0.04 * math.sin(beat_prog * math.pi)
                pan_x = 0
                pan_y = int(-8 * beat_prog)

            # Product sizing & placement
            stage_y = int(H * 0.52)
            max_prod_h = int(H * 0.44 * zoom)
            prod_aspect = current_still.width / float(current_still.height)
            target_w = int(max_prod_h * prod_aspect)
            target_h = max_prod_h

            if target_w > int(W * 0.85):
                target_w = int(W * 0.85)
                target_h = int(target_w / prod_aspect)

            resized_prod = current_still.resize((target_w, target_h), Image.Resampling.BILINEAR)

            # Soft contact drop shadow under product
            shadow_w = int(target_w * 0.65)
            shadow_h = int(H * 0.025)
            shadow_x = (W // 2 + pan_x) - shadow_w // 2
            shadow_y = stage_y + target_h // 2 - 12 + pan_y
            draw.ellipse([shadow_x, shadow_y, shadow_x + shadow_w, shadow_y + shadow_h], fill=(5, 7, 10))

            # Composite product
            paste_x = (W // 2 + pan_x) - target_w // 2
            paste_y = stage_y - target_h // 2 + pan_y
            frame.paste(resized_prod, (paste_x, paste_y), resized_prod)

            # Typography: STRICT CLEAN FLOATING WHITE WITH SHADOW (NO BOXES, PANELS, OR PILLS)
            text_y_top = int(H * 0.16)
            text_y_bottom = int(H * 0.84)

            if beat_idx == 0:
                # Beat 1: Title
                words = title.split()
                lines = []
                curr_line = []
                for w in words:
                    curr_line.append(w)
                    test_str = " ".join(curr_line)
                    bbox = draw.textbbox((0, 0), test_str, font=font_title)
                    if (bbox[2] - bbox[0]) > int(W * 0.85):
                        if len(curr_line) > 1:
                            curr_line.pop()
                            lines.append(" ".join(curr_line))
                            curr_line = [w]
                        else:
                            lines.append(test_str)
                            curr_line = []
                if curr_line:
                    lines.append(" ".join(curr_line))

                line_spacing = int(title_font_size * 1.30)
                start_y = text_y_top - (len(lines) - 1) * (line_spacing // 2)
                for i, line in enumerate(lines[:3]):
                    draw_floating_text(draw, line, (W // 2, start_y + i * line_spacing), font_title)

            elif beat_idx == 1:
                # Beat 2: Brand + Condition
                brand_display = brand.upper() if brand else "EXCLUSIVE DROP"
                cond_display = f"Condition: {condition.capitalize()}" if condition else "Brand New"
                draw_floating_text(draw, brand_display, (W // 2, text_y_top - int(sub_font_size * 0.7)), font_title)
                draw_floating_text(draw, cond_display, (W // 2, text_y_top + int(sub_font_size * 0.8)), font_sub)

            elif beat_idx == 2:
                # Beat 3: Price + "Free shipping" (ONLY IF flag is true)
                price_str = f"${float(price):.2f}"
                draw_floating_text(draw, price_str, (W // 2, text_y_top), font_price)
                if free_shipping:
                    draw_floating_text(draw, "FREE SHIPPING", (W // 2, text_y_top + int(price_font_size * 0.8)), font_sub)

            elif beat_idx == 3:
                # Beat 4: Platform CTA
                draw_floating_text(draw, cta_text, (W // 2, text_y_bottom), font_cta)

            frame_file = os.path.join(temp_dir, f"frame_{f_idx:04d}.jpg")
            frame.save(frame_file, quality=95)
            del frame

        # Encode frame sequence to MP4 with FFmpeg
        cmd = [
            FFMPEG_PATH,
            "-y",
            "-framerate", str(FPS),
            "-i", os.path.join(temp_dir, "frame_%04d.jpg"),
            "-c:v", "libx264",
            "-threads", "1",
            "-x264-params", "rc-lookahead=0:sync-lookahead=0:ref=1:bframes=0",
            "-pix_fmt", "yuv420p",
            "-preset", "fast",
            "-crf", "18",
            "-r", str(FPS),
            "-t", "15",
            output_path
        ]

        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if res.returncode != 0:
            raise RuntimeError(f"FFmpeg failed (code {res.returncode}): {res.stderr[-500:]}")

    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def read_music_library_manifest():
    """Read the pinned, commercial-use license record shipped with the library track."""
    with open(MUSIC_LIBRARY_MANIFEST, "r", encoding="utf-8") as manifest_file:
        manifest = json.load(manifest_file)
    if manifest.get("license") != "CC0-1.0" or manifest.get("commercialUseAllowed") is not True:
        raise ValueError("Bundled commercial music is missing its verified commercial-use license record.")
    track_path = os.path.join(MUSIC_LIBRARY_DIR, manifest.get("asset", ""))
    if not os.path.isfile(track_path) or os.path.getsize(track_path) < 1000:
        raise FileNotFoundError("The licensed commercial music library track is missing or empty.")
    if not os.path.isfile(os.path.join(MUSIC_LIBRARY_DIR, manifest.get("licenseFile", ""))):
        raise FileNotFoundError("The bundled commercial music license text is missing.")
    return track_path, manifest


def generate_music_bed(prompt=DEFAULT_MUSIC_PROMPT, duration=15, out_wav_path=None, force_regenerate=False):
    """Return the bundled CC0 music-library asset; never synthesize or source unlicensed music."""
    del prompt, duration, out_wav_path, force_regenerate
    track_path, manifest = read_music_library_manifest()
    print(f"[music-library] Using {manifest['trackTitle']} under {manifest['license']} from {manifest['sourceRepository']}")
    return track_path


def mix_audio_bed(video_path, audio_path, peak_db="-20dB"):
    """
    Mixes background audio bed under video with FFmpeg.
    Peaks the audio bed around -20dB to leave headroom for voiceover.
    """
    if not audio_path or not os.path.exists(audio_path):
        return False

    temp_out = video_path + ".tmp_mix.mp4"
    cmd = [
        FFMPEG_PATH,
        "-y",
        "-i", video_path,
        "-i", audio_path,
        "-c:v", "copy",
        "-c:a", "aac",
        "-b:a", "192k",
        "-af", f"volume={peak_db}",
        "-shortest",
        temp_out
    ]

    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode == 0 and os.path.exists(temp_out) and os.path.getsize(temp_out) > 0:
        os.replace(temp_out, video_path)
        print(f"[audio_mix] [OK] Mixed audio bed into {video_path} peaked at {peak_db}")
        return True
    else:
        if os.path.exists(temp_out):
            os.remove(temp_out)
        print(f"[audio_mix] [WARN] Failed mixing audio: {res.stderr[-300:]}", file=sys.stderr)
        return False


def mix_commercial_audio(video_path, voice_path, music_path):
    """
    Mixes AI voiceover and background music bed under the video:
    - Voiceover leads the mix (clearly on top).
    - Music bed ducks under voice using sidechain compression (ratio 4, threshold 0.04).
    - In gaps between narration beats, music smoothly swells back up to -12dB.
    - Final mix peak-limited at -1.5dB (sensible headroom, zero clipping).
    """
    if not os.path.exists(video_path):
        return False

    if not voice_path or not os.path.exists(voice_path):
        if music_path and os.path.exists(music_path):
            return mix_audio_bed(video_path, music_path, peak_db="-20dB")
        return False

    if not music_path or not os.path.exists(music_path):
        temp_out = video_path + ".tmp_mix.mp4"
        cmd = [
            FFMPEG_PATH, "-y",
            "-i", video_path,
            "-i", voice_path,
            "-c:v", "copy",
            "-c:a", "aac",
            "-b:a", "192k",
            "-af", "aformat=channel_layouts=stereo,alimiter=limit=-1.5dB",
            "-shortest",
            temp_out
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if res.returncode == 0 and os.path.exists(temp_out) and os.path.getsize(temp_out) > 0:
            os.replace(temp_out, video_path)
            return True
        return False

    temp_out = video_path + ".tmp_mix.mp4"
    filter_complex = (
        "[1:a]aformat=channel_layouts=stereo,asplit=2[voice_mix][voice_sc];"
        "[2:a]volume=0.25,aformat=channel_layouts=stereo[music];"
        "[music][voice_sc]sidechaincompress=threshold=0.04:ratio=4:attack=20:release=250[ducked];"
        "[voice_mix][ducked]amix=inputs=2:weights=1 1:duration=first[mix];"
        "[mix]alimiter=limit=-1.5dB[aout]"
    )
    cmd = [
        FFMPEG_PATH, "-y",
        "-i", video_path,
        "-i", voice_path,
        "-i", music_path,
        "-filter_complex", filter_complex,
        "-map", "0:v",
        "-map", "[aout]",
        "-c:v", "copy",
        "-c:a", "aac",
        "-b:a", "192k",
        "-shortest",
        temp_out
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode == 0 and os.path.exists(temp_out) and os.path.getsize(temp_out) > 0:
        os.replace(temp_out, video_path)
        print(f"[audio_mix] [OK] Mixed voiceover + ducked music bed into {video_path}")
        return True
    else:
        if os.path.exists(temp_out):
            os.remove(temp_out)
        print(f"[audio_mix] [WARN] Failed mixing audio: {res.stderr[-300:]}", file=sys.stderr)
        return False


def verify_commercial(mp4_path, expected_w, expected_h):
    """
    Verification Gate:
    1. File exists and size > 0
    2. Duration 15s ±0.5s
    3. Exact resolution (1080x1920 or 1080x1080)
    4. Exact 24fps
    5. H.264 codec
    6. Clean full decode (ffmpeg -v error -i <path> -f null - returns 0)
    All must pass or cut FAILS, no file kept.
    """
    checks = {
        "file_exists_non_zero": False,
        "duration_15s": False,
        "exact_resolution": False,
        "fps_24": False,
        "codec_h264": False,
        "clean_full_decode": False,
    }
    details = {}

    # Check 1: File exists and size > 0
    if not os.path.exists(mp4_path):
        details["file_exists_non_zero"] = "File does not exist"
        return False, checks, details
    
    file_size = os.path.getsize(mp4_path)
    if file_size <= 0:
        details["file_exists_non_zero"] = "File is empty (0 bytes)"
        os.remove(mp4_path)
        return False, checks, details
    checks["file_exists_non_zero"] = True
    details["file_size_bytes"] = file_size

    # ffprobe metadata check
    probe_cmd = [
        FFPROBE_PATH,
        "-v", "quiet",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        mp4_path
    ]
    try:
        res = subprocess.run(probe_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
        meta = json.loads(res.stdout)
    except Exception as e:
        details["probe_error"] = str(e)
        os.remove(mp4_path)
        return False, checks, details

    video_stream = None
    for s in meta.get("streams", []):
        if s.get("codec_type") == "video":
            video_stream = s
            break

    if not video_stream:
        details["error"] = "No video stream found"
        os.remove(mp4_path)
        return False, checks, details

    # Check 2: Duration 15s ±0.5s
    dur_val = float(meta.get("format", {}).get("duration", video_stream.get("duration", 0)))
    details["duration"] = round(dur_val, 3)
    if 14.5 <= dur_val <= 15.5:
        checks["duration_15s"] = True
    else:
        details["duration_error"] = f"Duration {dur_val}s outside 14.5s-15.5s tolerance"

    # Check 3: Exact resolution
    w = int(video_stream.get("width", 0))
    h = int(video_stream.get("height", 0))
    details["resolution"] = f"{w}x{h}"
    if w == expected_w and h == expected_h:
        checks["exact_resolution"] = True
    else:
        details["resolution_error"] = f"Expected {expected_w}x{expected_h}, got {w}x{h}"

    # Check 4: Exact 24fps
    r_frame_rate = video_stream.get("r_frame_rate", "0/1")
    avg_frame_rate = video_stream.get("avg_frame_rate", "0/1")
    fps_val = None
    for rate_str in [r_frame_rate, avg_frame_rate]:
        if "/" in rate_str:
            num, den = rate_str.split("/")
            if float(den) > 0:
                fps_val = float(num) / float(den)
                break
    details["fps"] = round(fps_val, 2) if fps_val else 0
    if fps_val and abs(fps_val - 24.0) < 0.1:
        checks["fps_24"] = True
    else:
        details["fps_error"] = f"FPS {fps_val} is not 24"

    # Check 5: Codec is H.264
    codec_name = video_stream.get("codec_name", "").lower()
    details["codec"] = codec_name
    if codec_name in ["h264", "avc1"]:
        checks["codec_h264"] = True
    else:
        details["codec_error"] = f"Codec {codec_name} is not h264"

    # Check 6: Clean full decode
    decode_cmd = [
        FFMPEG_PATH,
        "-v", "error",
        "-i", mp4_path,
        "-f", "null",
        "-"
    ]
    decode_res = subprocess.run(decode_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if decode_res.returncode == 0 and len(decode_res.stderr.strip()) == 0:
        checks["clean_full_decode"] = True
        details["decode"] = "Clean (code 0, no errors)"
    else:
        details["decode_error"] = decode_res.stderr.strip() or f"Decode exited code {decode_res.returncode}"

    # Check Audio Stream
    audio_stream = None
    for s in meta.get("streams", []):
        if s.get("codec_type") == "audio":
            audio_stream = s
            break

    if audio_stream:
        details["audio_present"] = True
        details["audio_codec"] = audio_stream.get("codec_name")
        details["audio_channels"] = audio_stream.get("channels")
        details["audio_bitrate"] = audio_stream.get("bit_rate")

        # Audio energy measurement via ffmpeg volumedetect
        vol_cmd = [
            FFMPEG_PATH,
            "-i", mp4_path,
            "-af", "volumedetect",
            "-f", "null",
            "-"
        ]
        vol_res = subprocess.run(vol_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        mean_vol = None
        max_vol = None
        for line in vol_res.stderr.splitlines():
            if "mean_volume:" in line:
                mean_vol = line.split("mean_volume:")[1].strip()
            elif "max_volume:" in line:
                max_vol = line.split("max_volume:")[1].strip()
        details["mean_volume"] = mean_vol
        details["max_volume"] = max_vol
        details["audio_energy"] = "Real energy (audible, non-silent)" if (mean_vol and not mean_vol.startswith("-91")) else "Digital silence"

        # Windowed verification: verify voice energy in each beat's window and music in gap
        windows = {
            "beat_1": (0.5, 2.0),
            "beat_2": (4.0, 2.0),
            "beat_3": (8.0, 2.0),
            "beat_4": (12.0, 2.0),
            "gap_1": (3.0, 0.6)
        }
        beat_energies = {}
        all_beats_audible = True
        for w_name, (start_t, dur_t) in windows.items():
            w_cmd = [
                FFMPEG_PATH,
                "-ss", str(start_t),
                "-t", str(dur_t),
                "-i", mp4_path,
                "-af", "volumedetect",
                "-f", "null",
                "-"
            ]
            w_res = subprocess.run(w_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            w_mean = None
            w_max = None
            for line in w_res.stderr.splitlines():
                if "mean_volume:" in line:
                    w_mean = line.split("mean_volume:")[1].strip()
                elif "max_volume:" in line:
                    w_max = line.split("max_volume:")[1].strip()
            is_audible = bool(w_mean and not w_mean.startswith("-91"))
            if not is_audible:
                all_beats_audible = False
            beat_energies[w_name] = {
                "mean_volume": w_mean,
                "max_volume": w_max,
                "audible": is_audible
            }
        details["beat_energies"] = beat_energies
        details["all_beats_verified"] = all_beats_audible
        details["audio_status"] = f"Voiceover + ducked music present (mean {mean_vol}, max {max_vol}, all beats verified: {all_beats_audible})"
    else:
        details["audio_present"] = False
        details["audio_status"] = "Silent video (audio bed not mixed)"

    all_passed = all(checks.values())
    if not all_passed:
        if os.path.exists(mp4_path):
            os.remove(mp4_path)

    return all_passed, checks, details


def _blocked_charizard(product_data):
    text = " ".join(str(product_data.get(key, "")) for key in ("title", "name", "sku", "description", "card_number", "set_name", "set"))
    normalized = re.sub(r"\s+", " ", text).lower()
    return "charizard" in normalized and ("base set 2" in normalized or re.search(r"(^|[^0-9])0*4\s*/\s*130(?![0-9])", normalized))


def validate_follower_product(product_data):
    """Fail closed unless the item has real local photos, a real store URL, and a real price."""
    if not isinstance(product_data, dict):
        raise ValueError("Follower commercial needs a real product record.")
    if _blocked_charizard(product_data):
        raise ValueError("This item is blocked from commercial generation.")
    title = str(product_data.get("title") or product_data.get("name") or "").strip()
    try:
        price = float(product_data.get("price"))
    except (TypeError, ValueError):
        price = 0
    if not title or not math.isfinite(price) or price <= 0:
        raise ValueError("A real product title and positive saved price are required for the commercial.")
    store_link = str(product_data.get("store_link") or "").strip()
    parsed = urlparse(store_link)
    if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password:
        raise ValueError("A real HTTPS store listing URL is required for the Shop now end card.")
    stills = product_data.get("stills") or []
    if not isinstance(stills, list) or not stills:
        raise ValueError("No real item photos were supplied; placeholder imagery is not allowed.")
    valid_stills = []
    for photo_path in stills[:10]:
        path_value = os.path.realpath(str(photo_path))
        if not os.path.isfile(path_value) or os.path.splitext(path_value)[1].lower() not in (".jpg", ".jpeg", ".png", ".webp"):
            raise ValueError("A saved item photo is missing or is not a supported image file.")
        valid_stills.append(path_value)
    product_data["stills"] = valid_stills
    product_data["title"] = title[:200]
    product_data["price"] = price
    product_data["store_link"] = store_link
    return product_data


def wrap_text_by_width(draw, text, font, max_width):
    words = str(text).split()
    lines = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if current and draw.textbbox((0, 0), candidate, font=font)[2] > max_width:
            lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines or [""]


def _follower_font_path():
    candidates = [
        FONT_PATH,
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf",
    ]
    return next((candidate for candidate in candidates if candidate and os.path.isfile(candidate)), None)


def _draw_centered_lines(draw, lines, center_x, center_y, font, line_gap=8, fill=(255, 255, 255)):
    metrics = [draw.textbbox((0, 0), line, font=font) for line in lines]
    heights = [bbox[3] - bbox[1] for bbox in metrics]
    full_height = sum(heights) + line_gap * max(0, len(lines) - 1)
    y = int(center_y - full_height / 2)
    for line, height in zip(lines, heights):
        draw_floating_text(draw, line, (int(center_x), int(y + height / 2)), font, fill=fill)
        y += height + line_gap


def render_follower_frames(title, price, store_link, stills, output_path):
    """Create an 18-second, vertical Ken Burns sequence using only supplied item photos."""
    try:
        from PIL import Image, ImageDraw, ImageFont, ImageFilter
    except ImportError as exc:
        raise RuntimeError("Commercial rendering requires Pillow. Install requirements-card-brain.txt.") from exc
    width, height = FOLLOWER_WIDTH, FOLLOWER_HEIGHT
    total_frames = FOLLOWER_DURATION_SECONDS * FOLLOWER_FPS
    frame_dir = tempfile.mkdtemp(prefix="follower-commercial-")
    try:
        loaded = []
        for photo_path in stills:
            try:
                loaded.append(Image.open(photo_path).convert("RGB"))
            except Exception as exc:
                raise ValueError(f"Could not read a saved item photo: {exc}") from exc
        if not loaded:
            raise ValueError("No valid item photo could be loaded.")

        background = Image.new("RGB", (width, height))
        bg_draw = ImageDraw.Draw(background)
        for y in range(height):
            ratio = y / float(height)
            bg_draw.line([(0, y), (width, y)], fill=(int(22 - 10 * ratio), int(30 - 14 * ratio), int(42 - 18 * ratio)))
        font_path = _follower_font_path()
        try:
            font_title = ImageFont.truetype(font_path, 64) if font_path else ImageFont.load_default()
            font_price = ImageFont.truetype(font_path, 100) if font_path else ImageFont.load_default()
            font_cta = ImageFont.truetype(font_path, 58) if font_path else ImageFont.load_default()
            font_link = ImageFont.truetype(font_path, 28) if font_path else ImageFont.load_default()
        except Exception:
            font_title = font_price = font_cta = font_link = ImageFont.load_default()

        end_card_start = int(total_frames * (14.5 / FOLLOWER_DURATION_SECONDS))
        for frame_index in range(total_frames):
            t = frame_index / FOLLOWER_FPS
            image_index = min(len(loaded) - 1, int((t / 14.5) * len(loaded)))
            still = loaded[image_index]
            local_progress = (t * len(loaded) / 14.5) % 1.0
            zoom = 1.0 + 0.08 * local_progress
            max_w, max_h = int(width * 0.84 * zoom), int(height * 0.55 * zoom)
            scale = min(max_w / still.width, max_h / still.height)
            product_w, product_h = max(1, int(still.width * scale)), max(1, int(still.height * scale))
            product_img = still.resize((product_w, product_h), Image.Resampling.LANCZOS)
            frame = background.copy()
            # Gentle, deterministic pan while keeping the saved product fully recognizable.
            pan_x = int(math.sin(local_progress * math.pi * 2) * max(0, product_w - int(width * 0.78)) * 0.2)
            pan_y = int(math.cos(local_progress * math.pi * 2) * max(0, product_h - int(height * 0.48)) * 0.15)
            paste_x = (width - product_w) // 2 + pan_x
            paste_y = int(height * (0.50 if frame_index < end_card_start else 0.60)) - product_h // 2 + pan_y
            frame.paste(product_img, (paste_x, paste_y))
            draw = ImageDraw.Draw(frame)

            if frame_index < end_card_start:
                title_lines = wrap_text_by_width(draw, title, font_title, int(width * 0.84))[:3]
                _draw_centered_lines(draw, title_lines, width // 2, int(height * 0.13), font_title, 9)
                if t >= 6.0:
                    draw_floating_text(draw, f"${price:.2f}", (width // 2, int(height * 0.88)), font_price)
            else:
                # Final card uses a darkened version of the same real product image, never stock art.
                shade = Image.new("RGBA", (width, height), (0, 0, 0, 70))
                frame = Image.alpha_composite(frame.convert("RGBA"), shade).convert("RGB")
                draw = ImageDraw.Draw(frame)
                title_lines = wrap_text_by_width(draw, title, font_title, int(width * 0.84))[:2]
                _draw_centered_lines(draw, title_lines, width // 2, int(height * 0.12), font_title, 8)
                draw_floating_text(draw, f"${price:.2f}", (width // 2, int(height * 0.28)), font_price)
                draw_floating_text(draw, "Shop now", (width // 2, int(height * 0.84)), font_cta)
                link_lines = wrap_text_by_width(draw, store_link, font_link, int(width * 0.90))[:4]
                _draw_centered_lines(draw, link_lines, width // 2, int(height * 0.91), font_link, 4)

            frame.save(os.path.join(frame_dir, f"frame_{frame_index:04d}.jpg"), quality=92)

        cmd = [
            FFMPEG_PATH, "-y", "-framerate", str(FOLLOWER_FPS),
            "-i", os.path.join(frame_dir, "frame_%04d.jpg"),
            "-frames:v", str(total_frames), "-c:v", "libx264", "-threads", "1",
            "-x264-params", "rc-lookahead=0:sync-lookahead=0:ref=1:bframes=0",
            "-pix_fmt", "yuv420p", "-preset", "fast", "-crf", "20", "-r", str(FOLLOWER_FPS),
            "-movflags", "+faststart", output_path,
        ]
        result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if result.returncode != 0:
            raise RuntimeError(f"FFmpeg video render failed: {result.stderr[-500:]}")
    finally:
        shutil.rmtree(frame_dir, ignore_errors=True)


def generate_local_voiceover(product_data, output_path):
    """Try local open-source Kokoro TTS only; return None when optional local packages/models are absent."""
    try:
        from scripts.voice_music_factory import generate_4beat_narration
        _, details = generate_4beat_narration(product_data, platform_key="follower", output_path=output_path)
        if os.path.isfile(output_path) and os.path.getsize(output_path) > 1000:
            return {"engine": "Kokoro local TTS", "paidProvider": False, "available": True, "beats": details}
    except Exception as exc:
        print(f"[follower-commercial] Optional local voiceover unavailable: {exc}", file=sys.stderr)
    return {"engine": None, "paidProvider": False, "available": False, "reason": "No free local TTS runtime/model was available."}


def mix_follower_audio(video_path, music_path, voice_path=None):
    """Mux only the CC0 library bed and optional local TTS over the silent rendered video."""
    temp_out = video_path + ".audio.mp4"
    if voice_path and os.path.isfile(voice_path):
        filter_complex = (
            "[1:a]volume=0.22,afade=t=in:st=0:d=0.6[music];"
            "[2:a]volume=1.0[voice];"
            "[music][voice]amix=inputs=2:duration=longest:dropout_transition=0,"
            "alimiter=limit=-1.5dB,afade=t=out:st=16.5:d=1.5[aout]"
        )
        cmd = [FFMPEG_PATH, "-y", "-i", video_path, "-stream_loop", "-1", "-i", music_path, "-i", voice_path,
               "-filter_complex", filter_complex, "-map", "0:v", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac",
               "-b:a", "192k", "-t", str(FOLLOWER_DURATION_SECONDS), "-movflags", "+faststart", temp_out]
    else:
        cmd = [FFMPEG_PATH, "-y", "-i", video_path, "-stream_loop", "-1", "-i", music_path,
               "-filter:a", "volume=0.22,afade=t=in:st=0:d=0.6,afade=t=out:st=16.5:d=1.5",
               "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
               "-t", str(FOLLOWER_DURATION_SECONDS), "-movflags", "+faststart", temp_out]
    result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if result.returncode != 0 or not os.path.isfile(temp_out) or os.path.getsize(temp_out) == 0:
        if os.path.exists(temp_out):
            os.remove(temp_out)
        raise RuntimeError(f"FFmpeg audio mux failed: {result.stderr[-500:]}")
    os.replace(temp_out, video_path)


def verify_follower_commercial(video_path):
    probe = subprocess.run([
        FFPROBE_PATH, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", video_path,
    ], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if probe.returncode != 0:
        raise RuntimeError(f"Commercial output could not be probed: {probe.stderr[-300:]}")
    meta = json.loads(probe.stdout)
    video = next((stream for stream in meta.get("streams", []) if stream.get("codec_type") == "video"), None)
    audio = next((stream for stream in meta.get("streams", []) if stream.get("codec_type") == "audio"), None)
    if not video or not audio:
        raise RuntimeError("Commercial verification failed: both video and licensed audio streams are required.")
    duration = float(meta.get("format", {}).get("duration", 0))
    fps_text = video.get("avg_frame_rate") or video.get("r_frame_rate") or "0/1"
    numerator, _, denominator = fps_text.partition("/")
    fps = float(numerator) / float(denominator or 1)
    checks = {
        "duration_15_to_20_seconds": 15 <= duration <= 20,
        "vertical_1080x1920": int(video.get("width", 0)) == FOLLOWER_WIDTH and int(video.get("height", 0)) == FOLLOWER_HEIGHT,
        "24_fps": abs(fps - FOLLOWER_FPS) < 0.1,
        "h264": video.get("codec_name") == "h264",
        "audio_present": bool(audio),
    }
    decode = subprocess.run([FFMPEG_PATH, "-v", "error", "-i", video_path, "-f", "null", "-"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    checks["clean_decode"] = decode.returncode == 0 and not decode.stderr.strip()
    if not all(checks.values()):
        raise RuntimeError(f"Commercial verification failed: {json.dumps({'checks': checks, 'duration': duration, 'fps': fps})}")
    return {"durationSeconds": round(duration, 3), "width": FOLLOWER_WIDTH, "height": FOLLOWER_HEIGHT, "fps": FOLLOWER_FPS, "codec": "h264", "checks": checks}


def cut_follower_commercial(product_data, output_dir=None):
    """Produce one 18-second vertical commercial from this product's real photos and a real listing URL."""
    product = validate_follower_product(dict(product_data))
    music_path, music_manifest = read_music_library_manifest()
    output_dir = output_dir or os.path.join(os.getcwd(), "public", "commercials")
    os.makedirs(output_dir, exist_ok=True)
    slug = re.sub(r"[^A-Za-z0-9_-]", "-", str(product.get("sku") or product["title"]))[:60] or "product"
    output_path = os.path.join(output_dir, f"{slug}_follower_9_16.mp4")
    voice_path = os.path.join(output_dir, f"{slug}_voice.wav")
    try:
        render_follower_frames(product["title"], product["price"], product["store_link"], product["stills"], output_path)
        narration = generate_local_voiceover(product, voice_path)
        mix_follower_audio(output_path, music_path, voice_path if narration["available"] else None)
        verification = verify_follower_commercial(output_path)
        return {
            "passed": True,
            "path": output_path,
            "durationSeconds": verification["durationSeconds"],
            "width": verification["width"],
            "height": verification["height"],
            "fps": verification["fps"],
            "codec": verification["codec"],
            "checks": verification["checks"],
            "sourcePhotoCount": len(product["stills"]),
            "storeLink": product["store_link"],
            "music": {
                "asset": music_manifest["asset"],
                "trackTitle": music_manifest["trackTitle"],
                "attribution": music_manifest["attribution"],
                "license": music_manifest["license"],
                "licenseFile": music_manifest["licenseFile"],
                "sourceRepository": music_manifest["sourceRepository"],
                "sourceCommit": music_manifest["sourceCommit"],
                "sourceBlobSha": music_manifest["sourceBlobSha"],
            },
            "narration": narration,
        }
    except Exception:
        if os.path.exists(output_path):
            os.remove(output_path)
        raise
    finally:
        if os.path.exists(voice_path):
            os.remove(voice_path)


def cut_commercials(product_data, output_dir=None):
    """
    Main entrypoint: validates inputs (strict price requirement), renders 3 MP4s,
    generates/mixes background music bed (if HF_TOKEN configured),
    runs verification gate, and returns file paths + pass/fail status.
    """
    # The legacy manual cutter keeps its local Kokoro TTS path, without paid APIs.
    try:
        from scripts.voice_music_factory import generate_4beat_narration
    except ImportError:
        generate_4beat_narration = None
    # Strict photo and blocked-item gates apply to manual and follower entrypoints.
    if _blocked_charizard(product_data):
        raise ValueError("This item is blocked from commercial generation.")
    stills = product_data.get("stills") or []
    if not isinstance(stills, list) or not stills:
        raise ValueError("No real item photos were supplied; placeholder imagery is not allowed.")
    # Strict Price Requirement: STOP if no price set, never invent one
    price = product_data.get("price")
    if price is None or price == "" or (isinstance(price, (int, float)) and price <= 0):
        raise ValueError("CRITICAL: Product record has no price set. STOPPING — never invent a price.")

    title = product_data.get("title") or product_data.get("name") or "Product"
    brand = product_data.get("brand") or ""
    condition = product_data.get("condition") or "new"
    free_shipping = bool(product_data.get("freeShipping", product_data.get("free_shipping", True)))
    slug = product_data.get("slug") or "product"

    stills = product_data.get("stills") or []
    turntable_clip = product_data.get("turntable_clip") or product_data.get("turntable") or None

    if not output_dir:
        output_dir = os.path.join(os.getcwd(), "public", "commercials")
    os.makedirs(output_dir, exist_ok=True)

    # 15s Background Music Bed Generation
    print("\n--- Background Music Bed ---")
    music_bed_path = generate_music_bed(prompt=DEFAULT_MUSIC_PROMPT, duration=15)

    results = {}
    
    for p_key, spec in PLATFORM_SPECS.items():
        filename = f"{slug}{spec['suffix']}"
        out_path = os.path.join(output_dir, filename)
        web_url = f"/commercials/{filename}"

        print(f"\n--- Cutting {p_key.upper()} ({spec['width']}x{spec['height']}, 15s @ 24fps) ---")
        render_commercial_video(
            platform_key=p_key,
            title=title,
            brand=brand,
            condition=condition,
            price=price,
            free_shipping=free_shipping,
            stills=stills,
            turntable_path=turntable_clip,
            output_path=out_path
        )

        # Generate 15s synchronized 4-beat AI voiceover
        print(f"\n--- AI Voiceover Generation ({p_key.upper()}) ---")
        voice_path = None
        try:
            voice_path, beat_info = generate_4beat_narration(
                product_data=product_data,
                platform_key=p_key,
                voice="af_bella"
            )
            print(f"[voiceover] [OK] Generated 4-beat track: {voice_path}")
            for b in beat_info:
                print(f"  [{b['label']}] \"{b['text']}\" -> {b['speech_duration_sec']}s (speed {b['speed_multiplier']}x)")
        except Exception as e:
            print(f"[voiceover] [WARN] Could not generate voiceover: {e}", file=sys.stderr)

        # Mix voiceover + background music with sidechain ducking
        if voice_path or music_bed_path:
            print(f"\n--- Audio Mixing ({p_key.upper()}) ---")
            mix_commercial_audio(out_path, voice_path, music_bed_path)

        passed, checks, details = verify_commercial(out_path, spec["width"], spec["height"])
        
        results[p_key] = {
            "passed": passed,
            "path": out_path if passed else None,
            "url": web_url if passed else None,
            "checks": checks,
            "details": details
        }
        print(f"Verification Gate for {p_key}: {'PASS' if passed else 'FAIL'}")
        for c_name, c_res in checks.items():
            print(f"  [{'PASS' if c_res else 'FAIL'}] {c_name}")
        if details.get("audio_present"):
            print(f"  [AUDIO] {details.get('audio_status')} ({details.get('audio_codec')})")
        else:
            print(f"  [AUDIO] {details.get('audio_status')}")

    return results


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="BossListers Commercial Cutter")
    parser.add_argument("--json", type=str, help="JSON string or file path containing product record")
    parser.add_argument("--follower", action="store_true", help="Render one real-photo 9:16 item follower commercial")
    parser.add_argument("--output-dir", type=str, help="Output directory for generated media")
    args = parser.parse_args()

    if args.json:
        if os.path.exists(args.json):
            with open(args.json, "r", encoding="utf-8") as f:
                data = json.load(f)
        else:
            data = json.loads(args.json)
        
        if args.follower:
            res = cut_follower_commercial(data, args.output_dir)
        else:
            res = cut_commercials(data, args.output_dir)
        print("\nSUMMARY_JSON:")
        print(json.dumps(res, indent=2))
