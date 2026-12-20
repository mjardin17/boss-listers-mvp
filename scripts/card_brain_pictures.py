#!/usr/bin/env python3
"""
scripts/card_brain_pictures.py
Local picture memory (numeric fingerprints in a numpy file) and photo-only grade hint check.

Hard rules:
- NEVER downloads models or card pictures during scan or status checks.
- Uses local facebook/dinov2-small (Apache 2.0) on CPU when downloaded via scripts/card_brain_setup.py.
- Plain numpy cosine search returns at most top-10 closest cards.
- Picture memory alone NEVER confirms a match (canConfirmAlone is always False).
- grade_hint is a photo check ONLY: centering, glare, blur, and visible corner wear ("look here").
  It NEVER predicts a grade and is NEVER used in offer math.

Usage:
  python scripts/card_brain_pictures.py status [--dir data/card-brain/picture-memory]
  python scripts/card_brain_pictures.py embed <image_path> [--dir ...] [--backend auto|dinov2|fixture]
  python scripts/card_brain_pictures.py search <image_path> [--dir ...] [--top 10] [--backend auto|dinov2|fixture]
  python scripts/card_brain_pictures.py grade_hint <image_path>
"""
import argparse
import hashlib
import json
import os
import sys

import cv2
import numpy as np
from PIL import Image, ImageOps

DEFAULT_DIR = os.path.join("data", "card-brain", "picture-memory")
MODEL_ID = "facebook/dinov2-small"
DINOV2_DIM = 384
FIXTURE_DIM = 64
TOP_K_MAX = 10
SAME_ART_SCORE_GAP = 0.04


def load_rgb(path):
    img = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    return img


def load_bgr(path):
    rgb = np.array(load_rgb(path))
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)


def l2_normalize(vec):
    arr = np.asarray(vec, dtype=np.float32).reshape(-1)
    norm = float(np.linalg.norm(arr))
    if not np.isfinite(norm) or norm <= 1e-12:
        return np.zeros_like(arr, dtype=np.float32)
    return (arr / norm).astype(np.float32)


def fixture_fingerprint(image_path):
    """
    TEST-ONLY deterministic lightweight 64-dim fingerprint (4x4 grid of RGB + edge energy).
    Used strictly in automated tests so tests never download DINOv2 weights.
    """
    bgr = load_bgr(image_path)
    resized = cv2.resize(bgr, (128, 176), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    edges = cv2.Canny((gray * 255).astype(np.uint8), 50, 150).astype(np.float32) / 255.0

    feats = []
    h, w = rgb.shape[:2]
    gh, gw = h // 4, w // 4
    for r in range(4):
        for c in range(4):
            patch_rgb = rgb[r * gh:(r + 1) * gh, c * gw:(c + 1) * gw]
            patch_edge = edges[r * gh:(r + 1) * gh, c * gw:(c + 1) * gw]
            feats.append(float(patch_rgb[:, :, 0].mean()))
            feats.append(float(patch_rgb[:, :, 1].mean()))
            feats.append(float(patch_rgb[:, :, 2].mean()))
            feats.append(float(patch_edge.mean()))
    return l2_normalize(np.array(feats, dtype=np.float32))


_MODEL_CACHE = {}


def _local_model_dir(memory_dir):
    return os.path.join(memory_dir, "model")


def dinov2_local_ready(memory_dir):
    model_dir = _local_model_dir(memory_dir)
    if not os.path.isdir(model_dir):
        return False
    return os.path.isfile(os.path.join(model_dir, "config.json")) and (
        os.path.isfile(os.path.join(model_dir, "model.safetensors"))
        or os.path.isfile(os.path.join(model_dir, "pytorch_model.bin"))
        or os.path.isfile(os.path.join(model_dir, "model.onnx"))
    )


def dinov2_fingerprint(image_path, memory_dir):
    """
    Computes an L2-normalized 384-dim DINOv2-small CLS embedding on CPU using ONLY local files.
    Never downloads from the internet (local_files_only=True).
    """
    model_dir = _local_model_dir(memory_dir)
    if not dinov2_local_ready(memory_dir):
        raise RuntimeError("picture memory not set up")

    if model_dir not in _MODEL_CACHE:
        import torch
        from transformers import AutoImageProcessor, AutoModel

        processor = AutoImageProcessor.from_pretrained(model_dir, local_files_only=True)
        model = AutoModel.from_pretrained(model_dir, local_files_only=True)
        model.eval()
        _MODEL_CACHE[model_dir] = (torch, processor, model)

    torch, processor, model = _MODEL_CACHE[model_dir]
    img = load_rgb(image_path)
    inputs = processor(images=img, return_tensors="pt")
    with torch.no_grad():
        outputs = model(**inputs)
        cls = outputs.last_hidden_state[:, 0, :].cpu().numpy()[0]
    return l2_normalize(cls)


def compute_fingerprint(image_path, memory_dir=DEFAULT_DIR, backend="auto"):
    if backend == "fixture":
        return fixture_fingerprint(image_path), "fixture"
    if backend == "dinov2":
        return dinov2_fingerprint(image_path, memory_dir), MODEL_ID
    # auto: use local dinov2 if present; NEVER fall back to network download
    if dinov2_local_ready(memory_dir):
        return dinov2_fingerprint(image_path, memory_dir), MODEL_ID
    raise RuntimeError("picture memory not set up")


def picture_memory_status(memory_dir=DEFAULT_DIR):
    vectors_path = os.path.join(memory_dir, "vectors.npy")
    index_path = os.path.join(memory_dir, "index.json")
    model_ready = dinov2_local_ready(memory_dir)

    if not os.path.isfile(vectors_path) or not os.path.isfile(index_path):
        return {
            "ok": True,
            "setup": False,
            "message": "picture memory not set up",
            "cardCount": 0,
            "vectorDim": 0,
            "model": MODEL_ID,
            "modelReady": model_ready,
            "sets": [],
            "updatedAt": None,
            "dir": memory_dir,
        }

    try:
        with open(index_path, "r", encoding="utf-8") as f:
            index = json.load(f)
        vectors = np.load(vectors_path, mmap_mode="r")
        cards = index.get("cards", [])
        if vectors.ndim != 2 or vectors.shape[0] != len(cards) or len(cards) == 0:
            return {
                "ok": True,
                "setup": False,
                "message": "picture memory not set up",
                "cardCount": 0,
                "vectorDim": 0,
                "model": index.get("model", MODEL_ID),
                "modelReady": model_ready,
                "sets": [],
                "updatedAt": index.get("updatedAt"),
                "dir": memory_dir,
            }
        set_ids = sorted({c.get("setId") for c in cards if c.get("setId")})
        return {
            "ok": True,
            "setup": True,
            "message": "ready",
            "cardCount": len(cards),
            "vectorDim": int(vectors.shape[1]),
            "model": index.get("model", MODEL_ID),
            "modelReady": model_ready or index.get("backend") == "fixture",
            "backend": index.get("backend", "dinov2"),
            "sets": set_ids,
            "updatedAt": index.get("updatedAt"),
            "dir": memory_dir,
        }
    except Exception as exc:
        return {
            "ok": True,
            "setup": False,
            "message": "picture memory not set up",
            "error": str(exc)[:160],
            "cardCount": 0,
            "vectorDim": 0,
            "model": MODEL_ID,
            "modelReady": model_ready,
            "sets": [],
            "updatedAt": None,
            "dir": memory_dir,
        }


def search_picture_memory(image_path, memory_dir=DEFAULT_DIR, top_k=TOP_K_MAX, backend="auto"):
    status = picture_memory_status(memory_dir)
    if not status["setup"]:
        return {
            "ok": True,
            "setup": False,
            "message": "picture memory not set up",
            "canConfirmAlone": False,
            "matches": [],
            "fingerprint": None,
        }

    with open(os.path.join(memory_dir, "index.json"), "r", encoding="utf-8") as f:
        index = json.load(f)
    cards = index.get("cards", [])
    vectors = np.load(os.path.join(memory_dir, "vectors.npy"))
    effective_backend = backend if backend != "auto" else index.get("backend", "dinov2")
    query, used_model = compute_fingerprint(image_path, memory_dir=memory_dir, backend=effective_backend)

    if query.shape[0] != vectors.shape[1]:
        return {
            "ok": False,
            "setup": True,
            "canConfirmAlone": False,
            "error": f"Fingerprint dimension mismatch ({query.shape[0]} vs {vectors.shape[1]}).",
            "matches": [],
        }

    scores = vectors @ query
    k = min(max(1, int(top_k)), TOP_K_MAX, len(cards))
    top_idx = np.argsort(-scores)[:k]

    top_score = float(scores[top_idx[0]]) if len(top_idx) else 0.0
    matches = []
    for idx in top_idx:
        card = cards[int(idx)]
        sc = round(float(scores[int(idx)]), 5)
        matches.append({
            "id": card.get("id"),
            "name": card.get("name"),
            "set": card.get("set"),
            "setId": card.get("setId"),
            "localId": card.get("localId"),
            "total": card.get("total"),
            "image": card.get("image"),
            "artGroup": card.get("artGroup"),
            "score": sc,
            "closeToTop": (top_score - sc) <= SAME_ART_SCORE_GAP,
        })

    # Detect whether multiple close cards share the same artwork or name (same-art reprints / variants)
    close_cards = [m for m in matches if m["closeToTop"]]
    same_art_ambiguous = len(close_cards) > 1 or any(
        m.get("artGroup") and sum(1 for o in matches if o.get("artGroup") == m.get("artGroup")) > 1
        for m in close_cards
    )

    return {
        "ok": True,
        "setup": True,
        "model": used_model,
        "canConfirmAlone": False,
        "sameArtAmbiguous": bool(same_art_ambiguous),
        "note": "Picture memory narrows to the closest 10 cards. Check print, SIFT match, edition stamp, reverse foil and reprints before confirming.",
        "matches": matches,
        "fingerprint": [round(float(x), 6) for x in query.tolist()],
    }


def analyze_grade_hint(image_path):
    """
    Part 8: GRADE HINT — photo check ONLY.
    Measures centering (left/right & top/bottom border ratios) and shows glare, blur,
    and visible corner wear as plain "look here" notes.
    NEVER outputs a predicted grade and is NEVER used in buy offer math.
    """
    bgr = load_bgr(image_path)
    card = cv2.resize(bgr, (750, 1050), interpolation=cv2.INTER_AREA)
    h, w = card.shape[:2]
    gray = cv2.cvtColor(card, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(card, cv2.COLOR_BGR2HSV)

    look_here = []

    # 1. Blur (Laplacian variance — same approach as scripts/crop_cards.py)
    sharpness = round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 1)
    blur_flagged = sharpness < 45.0
    if blur_flagged:
        look_here.append({
            "area": "whole_card",
            "kind": "blur",
            "label": "Look here: blurry photo",
            "message": f"Photo looks soft (sharpness {sharpness}). Hold steady in brighter light before judging condition.",
            "severity": "warn",
        })

    # 2. Glare (bright, washed-out specular reflections: very high V, very low S)
    v_chan = hsv[:, :, 2]
    s_chan = hsv[:, :, 1]
    glare_mask = (v_chan >= 242) & (s_chan <= 28)
    glare_fraction = round(float(glare_mask.mean()), 4)
    glare_zones = []
    if glare_fraction >= 0.025:
        for zname, ys, xs in (
            ("top-left", slice(0, h // 2), slice(0, w // 2)),
            ("top-right", slice(0, h // 2), slice(w // 2, w)),
            ("bottom-left", slice(h // 2, h), slice(0, w // 2)),
            ("bottom-right", slice(h // 2, h), slice(w // 2, w)),
        ):
            zf = float(glare_mask[ys, xs].mean())
            if zf >= 0.04:
                glare_zones.append(zname)
        where = ", ".join(glare_zones) if glare_zones else "across the face"
        look_here.append({
            "area": where,
            "kind": "glare",
            "label": f"Look here: glare ({where})",
            "message": f"Bright reflection covers about {round(glare_fraction * 100, 1)}% of the card ({where}). Tilt slightly to check the surface underneath.",
            "severity": "warn",
        })

    # 3. Centering (measure outer border thickness left/right and top/bottom)
    # Sample border color from thin strips near each edge and find first strong gradient moving inward.
    edges = cv2.Canny(cv2.GaussianBlur(gray, (5, 5), 0), 40, 120)

    def find_border_px(edge_strip, min_px, max_px):
        # edge_strip is 1D density along inward axis
        for d in range(min_px, min(max_px, len(edge_strip))):
            if edge_strip[d] >= 0.25:
                return d
        return None

    mid_y = slice(int(h * 0.2), int(h * 0.8))
    mid_x = slice(int(w * 0.2), int(w * 0.8))
    left_profile = edges[mid_y, :int(w * 0.22)].mean(axis=0) / 255.0
    right_profile = edges[mid_y, int(w * 0.78):][:, ::-1].mean(axis=0) / 255.0
    top_profile = edges[:int(h * 0.22), mid_x].mean(axis=1) / 255.0
    bottom_profile = edges[int(h * 0.78):, mid_x][::-1, :].mean(axis=1) / 255.0

    left_px = find_border_px(left_profile, 12, int(w * 0.20))
    right_px = find_border_px(right_profile, 12, int(w * 0.20))
    top_px = find_border_px(top_profile, 12, int(h * 0.20))
    bottom_px = find_border_px(bottom_profile, 12, int(h * 0.20))

    centering = {"measured": False, "leftRight": None, "topBottom": None, "leftPx": left_px, "rightPx": right_px, "topPx": top_px, "bottomPx": bottom_px}
    if left_px is not None and right_px is not None and (left_px + right_px) > 0:
        lp = round(100.0 * left_px / (left_px + right_px), 1)
        rp = round(100.0 - lp, 1)
        centering["leftRight"] = f"{lp:.0f}/{rp:.0f}"
        centering["leftPct"] = lp
        centering["rightPct"] = rp
        centering["measured"] = True
        if abs(lp - 50.0) > 10.0:
            side = "left" if lp > rp else "right"
            look_here.append({
                "area": f"{side}_border",
                "kind": "centering",
                "label": f"Look here: left/right centering ({centering['leftRight']})",
                "message": f"Left/right borders measure roughly {centering['leftRight']} (wider on the {side}). Double-check in hand.",
                "severity": "info",
            })
    if top_px is not None and bottom_px is not None and (top_px + bottom_px) > 0:
        tp = round(100.0 * top_px / (top_px + bottom_px), 1)
        bp = round(100.0 - tp, 1)
        centering["topBottom"] = f"{tp:.0f}/{bp:.0f}"
        centering["topPct"] = tp
        centering["bottomPct"] = bp
        centering["measured"] = True
        if abs(tp - 50.0) > 10.0:
            side = "top" if tp > bp else "bottom"
            look_here.append({
                "area": f"{side}_border",
                "kind": "centering",
                "label": f"Look here: top/bottom centering ({centering['topBottom']})",
                "message": f"Top/bottom borders measure roughly {centering['topBottom']} (wider on the {side}). Double-check in hand.",
                "severity": "info",
            })

    # 4. Visible corner wear (look for bright/white flecks or sudden contrast spikes right at the 4 corners)
    cs = 56
    # Baseline border brightness away from corners (mid-edges)
    border_samples = np.concatenate([
        gray[int(h * 0.4):int(h * 0.6), 8:28].ravel(),
        gray[int(h * 0.4):int(h * 0.6), w - 28:w - 8].ravel(),
    ])
    border_median = float(np.median(border_samples))
    corners = {}
    corner_slices = {
        "top-left": (slice(4, cs), slice(4, cs)),
        "top-right": (slice(4, cs), slice(w - cs, w - 4)),
        "bottom-left": (slice(h - cs, h - 4), slice(4, cs)),
        "bottom-right": (slice(h - cs, h - 4), slice(w - cs, w - 4)),
    }
    for cname, (ys, xs) in corner_slices.items():
        patch_gray = gray[ys, xs]
        patch_sat = s_chan[ys, xs]
        # Bright low-saturation pixels much lighter than the card's border indicate potential whitening/nicking
        whitening = ((patch_gray.astype(np.float32) - border_median) > 45.0) & (patch_sat < 55) & (patch_gray > 200)
        frac = round(float(whitening.mean()), 4)
        flagged = frac >= 0.06
        corners[cname] = {"whiteningFraction": frac, "flagged": flagged}
        if flagged:
            look_here.append({
                "area": cname,
                "kind": "corner_wear",
                "label": f"Look here: {cname} corner",
                "message": f"Visible light spot or edge wear near the {cname} corner. Inspect this corner closely in hand.",
                "severity": "warn",
            })

    return {
        "ok": True,
        "photoCheckOnly": True,
        "usedInOfferMath": False,
        "notice": "Photo check only: shows centering and where to look closely. Never predicts a grade and never changes offer math.",
        "centering": centering,
        "blur": {"sharpness": sharpness, "flagged": blur_flagged},
        "glare": {"fraction": glare_fraction, "zones": glare_zones, "flagged": glare_fraction >= 0.025},
        "corners": corners,
        "lookHere": look_here,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Card Brain local picture memory and photo check.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_status = sub.add_parser("status")
    p_status.add_argument("--dir", default=DEFAULT_DIR)

    p_embed = sub.add_parser("embed")
    p_embed.add_argument("image")
    p_embed.add_argument("--dir", default=DEFAULT_DIR)
    p_embed.add_argument("--backend", choices=["auto", "dinov2", "fixture"], default="auto")

    p_search = sub.add_parser("search")
    p_search.add_argument("image")
    p_search.add_argument("--dir", default=DEFAULT_DIR)
    p_search.add_argument("--top", type=int, default=TOP_K_MAX)
    p_search.add_argument("--backend", choices=["auto", "dinov2", "fixture"], default="auto")

    p_hint = sub.add_parser("grade_hint")
    p_hint.add_argument("image")

    args = parser.parse_args(argv)
    try:
        if args.cmd == "status":
            result = picture_memory_status(args.dir)
        elif args.cmd == "embed":
            vec, model = compute_fingerprint(args.image, memory_dir=args.dir, backend=args.backend)
            with open(args.image, "rb") as f:
                sha = hashlib.sha256(f.read()).hexdigest()
            result = {"ok": True, "model": model, "dim": int(vec.shape[0]), "sha256": sha, "fingerprint": [round(float(x), 6) for x in vec.tolist()]}
        elif args.cmd == "search":
            result = search_picture_memory(args.image, memory_dir=args.dir, top_k=args.top, backend=args.backend)
        elif args.cmd == "grade_hint":
            result = analyze_grade_hint(args.image)
        else:
            return 1
        print(json.dumps(result))
        return 0
    except RuntimeError as exc:
        print(json.dumps({"ok": False, "setup": False, "error": str(exc)}))
        return 0
    except (OSError, ValueError) as exc:
        print(f"UNREADABLE_IMAGE {exc}", file=sys.stderr)
        return 4


if __name__ == "__main__":
    sys.exit(main())
