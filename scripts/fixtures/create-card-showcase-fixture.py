#!/usr/bin/env python3
"""Generate clearly labelled, synthetic Oddish card photos for local tests.

These are not scans of a real card and contain no customer photos. The front
art is a simple placeholder so render/background-removal tests need no private
vault files or third-party card artwork.
"""
from pathlib import Path
import json
import math
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
PUBLIC_UPLOADS = ROOT / "public" / "uploads"
BG_FIXTURES = ROOT / "scripts" / "fixtures" / "bg-removal"
VAULT_FIXTURE = ROOT / "scripts" / "fixtures" / "card-vault-oddish.json"


def font(size, bold=False):
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
    ]
    for candidate in candidates:
        if Path(candidate).exists():
            return ImageFont.truetype(candidate, size)
    return ImageFont.load_default()


def rounded(draw, box, radius, fill, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def make_card():
    card = Image.new("RGB", (630, 880), "#d1aa43")
    draw = ImageDraw.Draw(card)
    rounded(draw, (12, 12, 618, 868), 36, "#1b3528", "#f7e39d", 9)
    rounded(draw, (28, 28, 602, 852), 28, "#f3f0d9", "#87934d", 4)
    draw.rounded_rectangle((42, 42, 588, 126), 22, fill="#f1dc86")
    draw.text((62, 54), "POKÉMON TCG · TEST CARD", font=font(20, True), fill="#273525")
    draw.text((64, 83), "Oddish", font=font(34, True), fill="#172c1d")
    draw.text((470, 88), "TEST", font=font(18, True), fill="#6a5423")

    # A deliberately simple geometric plant placeholder, not licensed card art.
    art = Image.new("RGB", (520, 510), "#c5e2bf")
    ad = ImageDraw.Draw(art)
    for x in range(0, 520, 45):
        ad.line((x, 0, x + 80, 510), fill="#b5d6b0", width=2)
    for y in range(30, 510, 55):
        ad.arc((20, y, 490, y + 85), 0, 180, fill="#9cc895", width=2)
    ad.ellipse((170, 205, 355, 415), fill="#3d8a44", outline="#205d2d", width=8)
    ad.ellipse((205, 280, 232, 310), fill="#f3f0d9")
    ad.ellipse((290, 280, 317, 310), fill="#f3f0d9")
    ad.ellipse((213, 286, 226, 303), fill="#1b3528")
    ad.ellipse((298, 286, 311, 303), fill="#1b3528")
    ad.arc((235, 315, 295, 360), 5, 175, fill="#1b3528", width=5)
    # Leaves are intentionally abstract and symmetrical.
    for center, angle in [((190, 212), -35), ((242, 190), -12), ((292, 192), 15), ((338, 217), 38)]:
        leaf = Image.new("RGBA", (190, 110), (0, 0, 0, 0))
        ld = ImageDraw.Draw(leaf)
        ld.ellipse((10, 18, 180, 90), fill="#2f7e3f", outline="#1c5e30", width=5)
        ld.line((20, 54, 168, 54), fill="#9cc895", width=4)
        leaf = leaf.rotate(angle, resample=Image.Resampling.BICUBIC, expand=True)
        art_rgba = art.convert("RGBA")
        art_rgba.alpha_composite(leaf, (center[0] - leaf.width // 2, center[1] - leaf.height // 2))
        art = art_rgba.convert("RGB")
        ad = ImageDraw.Draw(art)
    card.paste(art.resize((540, 500), Image.Resampling.LANCZOS), (45, 142))
    draw = ImageDraw.Draw(card)
    rounded(draw, (42, 654, 588, 774), 16, "#e2e8ce", "#80944f", 3)
    draw.text((62, 674), "Sword & Shield—Lost Origin", font=font(22, True), fill="#263522")
    draw.text((62, 712), "001/196 · 2022", font=font(24, True), fill="#263522")
    draw.text((62, 752), "TEST FIXTURE · NOT OFFICIAL CARD ART", font=font(16, True), fill="#8c3d27")
    draw.text((62, 807), "Synthetic placeholder for Card Showcase validation", font=font(13), fill="#364232")
    return card


def make_photo(card, kind):
    width, height = 1400, 1800
    if kind == "handheld":
        image = Image.new("RGB", (width, height), "#8b887e")
        draw = ImageDraw.Draw(image)
        for y in range(0, height, 28):
            shade = 132 + (y % 7) * 2
            draw.line((0, y, width, y - 70), fill=(shade, shade - 2, shade - 8), width=3)
        # Synthetic hand behind the card. It is a flat illustration, not a person.
        draw.polygon([(220, 520), (360, 390), (1090, 440), (1235, 680), (1165, 1440), (1010, 1570), (405, 1520), (250, 1310)], fill="#d6a47f", outline="#8d5c44")
        for x in (305, 1015):
            draw.rounded_rectangle((x, 720, x + 110, 1260), radius=55, fill="#e3b48e", outline="#a87559", width=12)
        draw.ellipse((250, 890, 520, 1410), fill="#d6a47f", outline="#a87559", width=12)
        # Soft drop shadow behind the test card.
        shadow = Image.new("RGBA", (760, 1030), (0, 0, 0, 0))
        ImageDraw.Draw(shadow).rounded_rectangle((45, 45, 700, 980), radius=34, fill=(0, 0, 0, 110))
        shadow = shadow.filter(ImageFilter.GaussianBlur(22))
        image.paste(shadow, (335, 250), shadow)
        image.paste(card.resize((630, 880), Image.Resampling.LANCZOS), (380, 290))
        draw = ImageDraw.Draw(image)
        draw.text((38, 1715), "SYNTHETIC HANDHELD TEST PHOTO · NOT A CUSTOMER IMAGE", font=font(26, True), fill="#fff5d8", stroke_width=2, stroke_fill="#283024")
    else:
        image = Image.new("RGB", (width, height), "#725137")
        draw = ImageDraw.Draw(image)
        for y in range(0, height, 54):
            color = (112 + y % 12, 77 + y % 9, 47 + y % 5)
            draw.line((0, y, width, y + 28), fill=color, width=8)
        for x in range(0, width, 130):
            draw.line((x, 0, x + 50, height), fill="#6b4b31", width=3)
        # Non-overlapping clutter objects frame the card while leaving all four
        # card edges visible for reproducible segmentation/crop tests.
        draw.rounded_rectangle((75, 180, 275, 920), radius=30, fill="#266b9c", outline="#d6e4ec", width=8)
        draw.polygon([(1110, 165), (1270, 238), (1125, 770), (1005, 720)], fill="#dfc54c", outline="#725f28")
        draw.ellipse((90, 1120, 320, 1350), fill="#b66d35", outline="#f3d3a1", width=8)
        draw.rectangle((1070, 1080, 1320, 1390), fill="#7b6b9f", outline="#d9d1ef", width=10)
        for y in range(1120, 1370, 45):
            draw.line((1090, y, 1300, y), fill="#c1b6db", width=4)
        for x in range(500, 920, 44):
            draw.ellipse((x, 110, x + 22, 132), fill="#ccb475", outline="#715a2f", width=2)
        # Gentle card rotation, preserving a large clear outer border.
        rotated = card.resize((630, 880), Image.Resampling.LANCZOS).rotate(2, resample=Image.Resampling.BICUBIC, expand=True)
        shadow = Image.new("RGBA", rotated.size, (0, 0, 0, 0))
        ImageDraw.Draw(shadow).rounded_rectangle((18, 18, rotated.width - 18, rotated.height - 18), radius=32, fill=(0, 0, 0, 120))
        shadow = shadow.filter(ImageFilter.GaussianBlur(16))
        image.paste(shadow, (360, 360), shadow)
        image.paste(rotated, (380, 330))
        draw = ImageDraw.Draw(image)
        draw.text((38, 1715), "SYNTHETIC CLUTTERED-DESK TEST PHOTO · NOT A CUSTOMER IMAGE", font=font(26, True), fill="#fff5d8", stroke_width=2, stroke_fill="#283024")
    return image


def main():
    PUBLIC_UPLOADS.mkdir(parents=True, exist_ok=True)
    BG_FIXTURES.mkdir(parents=True, exist_ok=True)
    card = make_card()
    handheld = make_photo(card, "handheld")
    cluttered = make_photo(card, "cluttered")
    handheld_path = BG_FIXTURES / "oddish-handheld-test.png"
    cluttered_path = BG_FIXTURES / "oddish-cluttered-test.png"
    placeholder_path = PUBLIC_UPLOADS / "oddish-lost-origin-test-placeholder.png"
    handheld.save(handheld_path, optimize=True)
    cluttered.save(cluttered_path, optimize=True)
    cluttered.save(placeholder_path, optimize=True)

    fields = {
        "cardGame": "Pokémon TCG",
        "sport": None,
        "league": None,
        "player": "Oddish",
        "team": None,
        "set": "Sword & Shield—Lost Origin",
        "subset": None,
        "series": None,
        "cardNumber": "001/196",
        "year": "2022",
        "manufacturer": None,
        "brand": None,
        "parallel": None,
        "variant": None,
        "foil": None,
        "holo": None,
        "refractor": None,
        "reverseHolo": None,
        "serialNumber": None,
        "printRun": None,
        "rookieCard": None,
        "autograph": None,
        "memorabilia": None,
        "patch": None,
        "edition": None,
        "language": None,
        "graded": None,
        "gradingCompany": None,
        "grade": None,
        "certificationNumber": None,
        "conditionNotes": None,
        "frontOcrText": None,
        "backOcrText": None,
        "identificationStatus": "confirmed",
    }
    fixture = {
        "version": 1,
        "cards": [{
            "id": "card-oddish-lost-origin-test",
            "frontImage": "uploads/oddish-lost-origin-test-placeholder.png",
            "backImage": None,
            "fields": fields,
            "location": "Test fixture only",
            "onHand": 1,
            "listed": 0,
            "needsReview": False,
            "createdAt": "2026-11-22T00:00:00.000Z",
        }],
    }
    VAULT_FIXTURE.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")
    print(f"Created synthetic card photo: {placeholder_path.relative_to(ROOT)}")
    print(f"Created handheld segmentation fixture: {handheld_path.relative_to(ROOT)}")
    print(f"Created cluttered segmentation fixture: {cluttered_path.relative_to(ROOT)}")
    print(f"Created local vault fixture without a price: {VAULT_FIXTURE.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
