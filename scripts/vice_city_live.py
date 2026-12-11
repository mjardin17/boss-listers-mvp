#!/usr/bin/env python3
"""
scripts/vice_city_live.py
"Vice City Live": Josh's neon late-night talk show look, shared by the host-style commercial
(quick_commercial.py --style host) and the episode maker (vice_city_episode.py).

What the reference clip does (studied frame by frame, Dec 2026):
  - one steady, slightly pushed-in shot of the same host (white tank top, backwards cap) on the neon set
  - no hard cuts and no on-screen text; the look carries it (pink/teal neon, rain, palms outside)
  - voice only, one male host talking in short lines with ~0.5 s pauses between them
So every video here: the same set still, a slow push-in, one host voice, short lines, small neon
lower-thirds only where a product or segment name must be read.
"""
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SET_IMAGE = os.environ.get("VCL_SET_IMAGE") or os.path.join(ROOT, "public", "vice-city-live", "set.jpg")
HOST_VOICE = os.environ.get("VCL_HOST_VOICE", "am_michael")  # the same host voice in every video
HOST_X = 0.465   # host centre in the set still (fraction of width)
HOST_FACE_Y = 0.42
PINK = (255, 64, 190)
TEAL = (40, 235, 225)
NIGHT = (14, 6, 30)
LINE_PAUSE = 0.5  # seconds between host lines, as in the clip
SHOW_NAME = os.environ.get("VCL_SHOW_NAME", "Vice City Live").strip() or "Vice City Live"

_FONT = os.environ.get("COMMERCIAL_FONT") or (os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", "arialbd.ttf") if os.name == "nt" else "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
_SET = None


def font(size):
    return ImageFont.truetype(_FONT, max(10, int(size)))


def set_still():
    global _SET
    if _SET is None:
        _SET = Image.open(SET_IMAGE).convert("RGB")
    return _SET


def set_frame(w, h):
    """The set cropped to w x h, keeping the host in frame (centred for tall shapes)."""
    im = set_still()
    target = w / h
    if im.width / im.height > target:
        # tall shapes zoom in a little so the host's face sits high and the item fits below him
        zoom = 0.78 if target < 0.9 else 1.0
        ch = int(im.height * zoom)
        cw = int(ch * target)
        top = int(im.height * 0.18) if zoom < 1 else 0
        left = int(min(max(im.width * HOST_X - cw / 2, 0), im.width - cw))
        box = (left, top, left + cw, top + ch)
    else:
        cw, ch = im.width, int(im.width / target)
        top = int(min(max(im.height * HOST_FACE_Y - ch * 0.35, 0), im.height - ch))
        box = (0, top, cw, top + ch)
    return im.crop(box).resize((w, h), Image.LANCZOS)


def _glow_rect(canvas, box, color, radius, width):
    glow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(glow).rounded_rectangle(box, radius, outline=color + (255,), width=width * 3)
    glow = glow.filter(ImageFilter.GaussianBlur(width * 3))
    canvas.paste(glow, (0, 0), glow)
    ImageDraw.Draw(canvas).rounded_rectangle(box, radius, outline=color, width=width)


def neon_text(canvas, text, xy, size, color, anchor="la"):
    """Neon sign text: blurred glow plus a bright core."""
    f = font(size)
    glow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(glow).text(xy, text, font=f, fill=color + (255,), anchor=anchor)
    glow = glow.filter(ImageFilter.GaussianBlur(max(2, size // 9)))
    canvas.paste(glow, (0, 0), glow)
    canvas.paste(glow, (0, 0), glow)
    ImageDraw.Draw(canvas).text(xy, text, font=f, fill=(255, 245, 255), anchor=anchor)


def _fit_lines(draw, text, f, max_w, max_lines=2):
    lines, line = [], ""
    for word in str(text).split():
        test = f"{line} {word}".strip()
        if draw.textlength(test, font=f) <= max_w or not line:
            line = test
        else:
            lines.append(line)
            line = word
    lines.append(line)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        lines[-1] = lines[-1].rstrip(".,") + "…"
    return lines


def lower_third(canvas, kicker, text, s=1.0):
    """Small neon lower-third: pink kicker tab + dark bar with white text."""
    w, h = canvas.size
    bar_h = int(150 * s)
    x0, x1 = int(w * 0.05), int(w * 0.95)
    y1 = int(h - h * 0.06)
    y0 = y1 - bar_h
    panel = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(panel).rounded_rectangle((x0, y0, x1, y1), int(18 * s), fill=NIGHT + (215,))
    canvas.paste(panel, (0, 0), panel)
    _glow_rect(canvas, (x0, y0, x1, y1), TEAL, int(18 * s), max(2, int(4 * s)))
    kf = font(34 * s)
    d = ImageDraw.Draw(canvas)
    kw = int(d.textlength(kicker, font=kf) + 40 * s)
    ImageDraw.Draw(canvas).rounded_rectangle((x0 + int(24 * s), y0 - int(28 * s), x0 + int(24 * s) + kw, y0 + int(26 * s)), int(12 * s), fill=PINK)
    d.text((x0 + int(44 * s), y0 - int(1 * s)), kicker, font=kf, fill=(255, 255, 255), anchor="lm")
    tf = font(52 * s)
    lines = _fit_lines(d, text, tf, x1 - x0 - int(70 * s))
    ty = y0 + bar_h / 2 - (len(lines) - 1) * 30 * s
    for line in lines:
        d.text((x0 + int(36 * s), ty), line, font=tf, fill=(255, 255, 255), anchor="lm")
        ty += 60 * s


def show_bug(canvas, s=1.0, show_name=None):
    """Corner bug like a broadcast: ON AIR dot + configurable show name."""
    w, _ = canvas.size
    neon_text(canvas, show_name or SHOW_NAME, (w - int(40 * s), int(44 * s)), int(40 * s), PINK, anchor="ra")


def product_card(canvas, item, box):
    """The item photo on a neon-framed monitor card, fitted inside box."""
    x0, y0, x1, y1 = box
    pad = int((x1 - x0) * 0.04)
    panel = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(panel).rounded_rectangle(box, pad, fill=(8, 4, 20, 230))
    canvas.paste(panel, (0, 0), panel)
    _glow_rect(canvas, box, PINK, pad, max(3, pad // 4))
    mw, mh = x1 - x0 - 2 * pad, y1 - y0 - 2 * pad
    scale = min(mw / item.width, mh / item.height)
    pic = item.resize((max(1, int(item.width * scale)), max(1, int(item.height * scale))), Image.LANCZOS)
    canvas.paste(pic, (x0 + (x1 - x0 - pic.width) // 2, y0 + (y1 - y0 - pic.height) // 2))


def card_box(w, h):
    """Where the item card sits: over the couch in wide shots, under the host's chin in tall ones."""
    if w / h >= 1.2:
        return (int(w * 0.62), int(h * 0.20), int(w * 0.95), int(h * 0.70))
    if w / h >= 0.9:
        return (int(w * 0.55), int(h * 0.30), int(w * 0.95), int(h * 0.72))
    return (int(w * 0.14), int(h * 0.55), int(w * 0.86), int(h * 0.83))


def host_beats(item, product, w, h, script=None, price_txt=None):
    """Four host-style beats (hook, detail, price, close) for the commercial maker."""
    s = min(w, h) / 1080.0
    sc = script if isinstance(script, list) and len(script) == 4 else None
    title = product.get("title") or "Tonight's find"
    texts = [
        ("TONIGHT'S FIND", sc[0]["headline"] if sc else title, sc[0]["voice"] if sc else f"Tonight on Vice City Live, I got something for you. {title}."),
        ("TAKE A LOOK", sc[1]["headline"] if sc else "Look at the details", sc[1]["voice"] if sc else "Look at that. Check out the details up close."),
        ("THE PRICE", price_txt or "Price not set", f"The seller set the price at {price_txt}." if price_txt else "Price not set."),
        ("LINK IN THE LISTING", sc[3]["headline"] if sc else "Check the listing", sc[3]["voice"] if sc else "That's the show. Go check the listing."),
    ]
    beats = []
    for i, (kicker, headline, voice) in enumerate(texts):
        c = set_frame(w, h)
        if i < 3 or w / h >= 0.9:
            product_card(c, item, card_box(w, h))
        if i == 2 and price_txt:
            x0, y0, x1, _ = card_box(w, h)
            neon_text(c, price_txt, ((x0 + x1) // 2, y0 - int(20 * s)), int(96 * s), PINK, anchor="md")
        show_bug(c, s)
        lower_third(c, kicker, headline, s)
        beats.append((c, voice))
    return beats
