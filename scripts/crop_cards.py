#!/usr/bin/env python3
"""
scripts/crop_cards.py
Find EVERY trading card in one photo of a spread and write each one out flat
(750x1050). Builds on scripts/crop_card.py, which handles one card at a time.

  python scripts/crop_cards.py detect <photo> <out_dir> [--single] [--boxes '[[ymin,xmin,ymax,xmax],...]']
  python scripts/crop_cards.py compare <crop.jpg> <reference image>...
  python scripts/crop_cards.py closest <crop.jpg> <reference image>...

`detect` prints one JSON line. A crop is only straightened, never retouched: fingers are
reported (skin_fraction), not painted out, because the photo has to show the real card.
--boxes are second-opinion boxes (0-1000 scale) from the photo reader, used only where the
outline search found nothing.

`compare` counts matching details between a crop and official card pictures.

Exit codes: 0 done (cards may be empty), 3 missing dependency, 4 unreadable image.
"""
import json
import os
import sys

from crop_card import (CARD_H, CARD_W, _edge_masks, _ratio_error, _sat_mask, crop_card, cv2,
                       load_bgr, np, refine_quad, skin_mask)
from card_art import closest
from card_fit import edge_map, missed, repair, settle

WORK_SIZE = 1600
MIN_CARD_AREA = 0.006   # of the photo: about 100 cards would still fit
MAX_CARD_AREA = 0.92
MAX_RATIO_ERROR = 0.10
MIN_FILL = 0.93         # a card fills its outline; only the round corners are missing
SAME_CARD_OVERLAP = 0.5
# Cards in one photo are one size; this much spread allows for the camera angle.
SIZE_BAND = (0.68, 1.45)
TABLE_STEPS = (9, 14, 20, 28, 40)
MAX_CARDS = 40


def _table_distance(small):
    """How different each spot is from the table, judged from the photo's outer edge."""
    lab = cv2.cvtColor(cv2.medianBlur(small, 7), cv2.COLOR_BGR2LAB).astype(np.float32)
    h, w = lab.shape[:2]
    b = max(4, min(h, w) // 60)
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    edge = np.zeros((h, w), bool)
    edge[:b], edge[-b:], edge[:, :b], edge[:, -b:] = True, True, True, True
    fit = np.stack([np.ones(edge.sum(), np.float32), xs[edge] / w, ys[edge] / h], 1)
    dist = np.zeros((h, w), np.float32)
    for c in range(3):
        values = lab[:, :, c][edge]
        keep = np.abs(values - np.median(values)) < 40
        # A sloped table colour, because light falls off across a table.
        k = np.linalg.lstsq(fit[keep], values[keep], rcond=None)[0] if keep.sum() > 50 else [np.median(values), 0, 0]
        table = k[0] + k[1] * xs / w + k[2] * ys / h
        # Shadows change brightness more than colour, so brightness counts for less.
        dist += ((lab[:, :, c] - table) * (0.6 if c == 0 else 1.3)) ** 2
    return np.sqrt(dist)


def _table_masks(small):
    dist = _table_distance(small)
    masks = []
    # Local contrast finds a card edge even inside its own shadow.
    gray = cv2.medianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), 7)
    for block in (51, 151):
        for mode in (cv2.THRESH_BINARY, cv2.THRESH_BINARY_INV):
            masks.append(cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, mode, block, 4 if mode else -4))
    for step in TABLE_STEPS:
        mask = (dist > step).astype(np.uint8) * 255
        masks.append(cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((9, 9), np.uint8)))
    return masks


def _fine_edges(small):
    """Thin outlines, and the gaps between them, so neighbouring cards stay apart."""
    gray = cv2.bilateralFilter(cv2.medianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), 5), 9, 60, 60)
    masks = []
    for lo, hi in ((15, 45), (30, 90), (60, 160)):
        line = cv2.dilate(cv2.Canny(gray, lo, hi), np.ones((3, 3), np.uint8))
        masks += [line, 255 - line]
    return masks


def _all_masks(small):
    return _edge_masks(small) + _fine_edges(small) + [_sat_mask(small)] + _table_masks(small)


# A little of the table is left around each card. The collector number sits in the corner, and a tight
# crop once cut it off, after which the photo reader made one up.
CROP_MARGIN = 0.035


def _grow(quad, by):
    """Move every side outward by the same distance."""
    lines = []
    for k in range(4):
        a, b = quad[k], quad[(k + 1) % 4]
        along = (b - a) / max(1e-6, float(np.linalg.norm(b - a)))
        lines.append((a + np.array([along[1], -along[0]]) * by, along))
    out = []
    for k in range(4):
        (p, d), (q, e) = lines[k - 1], lines[k]
        t = np.linalg.solve(np.array([d, -e]).T, q - p)
        out.append(p + t[0] * d)
    return np.array(out, np.float32)


def _bridge_cuts(small):
    """Whole-card blobs with the thin shadow bridges between neighbours cut, and how far that shrank them."""
    unit = max(small.shape[:2]) / WORK_SIZE
    lab = cv2.cvtColor(cv2.medianBlur(small, 7), cv2.COLOR_BGR2LAB).astype(np.float32)
    color = np.clip(np.hypot(lab[:, :, 1] - np.median(lab[:, :, 1]), lab[:, :, 2] - np.median(lab[:, :, 2])) * 4, 0, 255)
    color = cv2.threshold(color.astype(np.uint8), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1]
    sat = cv2.threshold(cv2.cvtColor(small, cv2.COLOR_BGR2HSV)[:, :, 1], 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1]
    out = []
    for mask in [color, sat] + _table_masks(small)[4:]:
        outer, _ = cv2.findContours(cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8)),
                                    cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        solid = np.zeros_like(mask)
        cv2.drawContours(solid, outer, -1, 255, -1)
        for cut in (int(6 * unit), int(14 * unit), int(26 * unit)):
            out.append((cv2.erode(solid, np.ones((2 * cut + 1, 2 * cut + 1), np.uint8)), cut))
    return out


def _quads(mask, area_img, min_area=MIN_CARD_AREA, shrunk=0):
    found = []
    contours, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    for contour in contours:
        hull = cv2.convexHull(contour)
        area = cv2.contourArea(hull)
        if not min_area * area_img < area < MAX_CARD_AREA * area_img:
            continue
        quad = None
        peri = cv2.arcLength(hull, True)
        for eps in (0.01, 0.02, 0.03, 0.05):
            approx = cv2.approxPolyDP(hull, eps * peri, True)
            if len(approx) == 4:
                quad = approx.reshape(4, 2).astype(np.float32)
                break
        box = cv2.boxPoints(cv2.minAreaRect(hull)).astype(np.float32)
        for option in ([quad] if quad is not None else []) + [box]:
            # minAreaRect keeps tilted cards ordered; order_quad alone folds near 45 degrees.
            q = _clockwise(option)
            quad_area = cv2.contourArea(q)
            fill = area / quad_area if quad_area else 0
            if shrunk and quad_area and _is_square(q):
                q = _grow(q, shrunk)
            if quad_area > 0 and _is_square(q) and _ratio_error(q) < MAX_RATIO_ERROR and fill > MIN_FILL:
                found.append(q)
                break
    return found


def _is_square(q):
    """Right-angle corners and matching opposite sides, allowing for the camera angle."""
    sides = [q[(k + 1) % 4] - q[k] for k in range(4)]
    lengths = [float(np.linalg.norm(v)) for v in sides]
    if min(lengths) < 8 or any(not 0.78 < lengths[k] / lengths[k + 2] < 1.28 for k in (0, 1)):
        return False
    return all(abs(float(np.dot(sides[k], sides[(k + 1) % 4]))) < 0.3 * lengths[k] * lengths[(k + 1) % 4] for k in range(4))


def _clockwise(pts):
    """Corners in order around the card, first corner nearest the photo's top left."""
    center = pts.mean(0)
    ordered = pts[np.argsort(np.arctan2(pts[:, 1] - center[1], pts[:, 0] - center[0]))]
    return np.roll(ordered, -int(ordered.sum(1).argmin()), axis=0).astype(np.float32)


def _shared(a, b):
    """Overlap area as a share of the smaller shape."""
    inter, _ = cv2.intersectConvexConvex(a, b)
    return inter / max(1.0, min(cv2.contourArea(a), cv2.contourArea(b)))


def _edge_strength(small):
    """Colour change in x and y, measured in multiples of the table's own texture."""
    lab = cv2.cvtColor(cv2.GaussianBlur(cv2.medianBlur(small, 5), (5, 5), 0), cv2.COLOR_BGR2LAB).astype(np.float32)
    gx = cv2.Scharr(lab, cv2.CV_32F, 1, 0)
    gy = cv2.Scharr(lab, cv2.CV_32F, 0, 1)
    noise = max(20.0, float(np.median(np.abs(gx).max(2) + np.abs(gy).max(2))))
    return gx / noise, gy / noise


def _support(quad, strength):
    """Share of the outline with a real colour change straight across it; the weakest side counts double."""
    gx, gy = strength
    h, w = gx.shape[:2]
    sides = []
    for k in range(4):
        a, b = quad[k], quad[(k + 1) % 4]
        along = (b - a) / max(1e-6, float(np.linalg.norm(b - a)))
        normal = np.array([-along[1], along[0]])
        t = np.linspace(0.08, 0.92, 60)[:, None]
        hit = np.zeros(60, bool)
        for shift in (-3, -1.5, 0, 1.5, 3):
            pts = a * (1 - t) + b * t + normal * shift
            xs = np.clip(pts[:, 0].round().astype(int), 0, w - 1)
            ys = np.clip(pts[:, 1].round().astype(int), 0, h - 1)
            across = np.abs(gx[ys, xs] * normal[0] + gy[ys, xs] * normal[1]).max(1)
            hit |= across > 1.6
        sides.append(float(hit.mean()))
    return (sum(sides) + min(sides)) / 5


def _outermost(quad, others, strength):
    """A printed frame sits just inside the card's edge: step out to the edge when there is one."""
    area, best = cv2.contourArea(quad), quad
    for other in others:
        grew = cv2.contourArea(other) / area
        if not 1.02 < grew < 1.35 or _ratio_error(other) > 0.06 or _shared(quad, other) < 0.97:
            continue
        if cv2.contourArea(other) > cv2.contourArea(best) and _support(other, strength) > 0.75:
            best = other
    return best


def _merge(quads):
    """The same outline found through several masks counts as several votes."""
    groups = []
    for quad in quads:
        area, center = cv2.contourArea(quad), quad.mean(0)
        for group in groups:
            lead = group[0]
            if (0.93 < area / cv2.contourArea(lead) < 1.075
                    and np.linalg.norm(center - lead.mean(0)) < 0.03 * np.sqrt(area)):
                group.append(quad)
                break
        else:
            groups.append([quad])
    return [(sorted(g, key=_ratio_error)[0], len(g)) for g in groups]


def _is_page(quad, others):
    """A binder page or a tidy grid: several same-size cards inside one card-shaped outline."""
    area = cv2.contourArea(quad)
    inside = []
    for other in others:
        if 0.04 * area < cv2.contourArea(other) < 0.4 * area and _shared(quad, other) > 0.9:
            if all(_shared(other, seen) < 0.1 for seen in inside):
                inside.append(other)
    sizes = sorted((cv2.contourArea(q) for q in inside), reverse=True)
    same = [s for s in sizes if s > 0.7 * sizes[0]] if sizes else []
    return len(same) >= 3 and sum(same) > 0.45 * area


def pick_cards(quads, strength, edges):
    """Find the card size that explains most of the photo, then one outline per card."""
    merged = _merge(quads)
    plain = [q for q, _ in merged]
    merged = [(q, v) for q, v in merged if not _is_page(q, plain)]
    # Straighten each outline before judging it. A leaning card in a close-up was thrown out because its
    # rough outline was a little off, and the halves of its neighbour were taken for cards instead.
    merged = [(settle(q, edges), v) for q, v in merged]
    merged = [(q, v) for q, v in merged if _is_square(q)]
    trust = {id(q): _support(q, strength) - 2 * _ratio_error(q) + 0.02 * min(v, 8) for q, v in merged}
    merged = [(q, trust[id(q)]) for q, _ in merged if trust[id(q)] > 0.5]
    merged.sort(key=lambda m: -m[1])
    best, best_score = [], 0.0
    for size in sorted({round(cv2.contourArea(q)) for q, _ in merged}, reverse=True):
        chosen = []
        for quad, sure in merged:
            if not SIZE_BAND[0] * size < cv2.contourArea(quad) < SIZE_BAND[1] * size:
                continue
            if all(_shared(quad, c) < 0.12 for c, _ in chosen):
                chosen.append((quad, sure))
        score = sum(cv2.contourArea(q) * sure for q, sure in chosen)
        if score > best_score * 1.02:
            best, best_score = chosen, score
    return [_outermost(q, quads, strength) for q, _ in best]


def _tighten(small, quad, strength):
    """Snap to the printed edge; keep the rough outline when snapping made it less card shaped."""
    try:
        snapped = _clockwise(refine_quad(small, quad, band_frac=0.04))
    except (np.linalg.LinAlgError, ValueError, ZeroDivisionError):
        return quad
    grew = cv2.contourArea(snapped) / max(1.0, cv2.contourArea(quad))
    if not np.isfinite(snapped).all() or not 0.985 < grew < 1.1:
        return quad
    if _ratio_error(snapped) <= max(0.05, _ratio_error(quad)) and _support(snapped, strength) > _support(quad, strength):
        return snapped
    return quad


def _cut_off(rect, w, h, kept):
    """A card that runs out of the photo. It would be saved as half a card, and again from the next photo."""
    edge = 0.012 * max(w, h)
    x, y = rect[:, 0], rect[:, 1]
    at_edge = x.min() < edge or y.min() < edge or x.max() > w - edge or y.max() > h - edge
    # Half a card is card shaped too, so whole cards in the same photo are the better measure.
    if kept:
        return at_edge and cv2.contourArea(rect) < 0.8 * float(np.median([cv2.contourArea(q) for q in kept]))
    return at_edge and _ratio_error(rect) > MAX_RATIO_ERROR


def _from_boxes(small, boxes, kept):
    h, w = small.shape[:2]
    added = []
    for box in boxes:
        y0, x0, y1, x1 = [float(v) / 1000 for v in box]
        rect = np.float32([[x0 * w, y0 * h], [x1 * w, y0 * h], [x1 * w, y1 * h], [x0 * w, y1 * h]])
        if cv2.contourArea(rect) < MIN_CARD_AREA * h * w * 0.5:
            continue
        if any(_shared(rect, k) > SAME_CARD_OVERLAP for k in kept + [q for q, _ in added]):
            continue
        if _cut_off(rect, w, h, kept):
            continue
        pad = 0.08 * max(x1 - x0, y1 - y0)
        cx0, cy0 = int(max(0, (x0 - pad) * w)), int(max(0, (y0 - pad) * h))
        cx1, cy1 = int(min(w, (x1 + pad) * w)), int(min(h, (y1 + pad) * h))
        patch = small[cy0:cy1, cx0:cx1]
        local = []
        for mask in _edge_masks(patch) + _fine_edges(patch):
            local += _quads(mask, patch.shape[0] * patch.shape[1], min_area=0.4)
        if local:
            best = max(local, key=cv2.contourArea) + np.float32([cx0, cy0])
            if all(_shared(best, k) < SAME_CARD_OVERLAP for k in kept + [q for q, _ in added]):
                added.append((best, "outline"))
        else:
            added.append((rect, "reader_box"))
    return added


def flatten(img, quad):
    """Straight, upright-shaped card. Which end is up is decided later from the print."""
    wide = np.linalg.norm(quad[1] - quad[0]) + np.linalg.norm(quad[2] - quad[3])
    tall = np.linalg.norm(quad[3] - quad[0]) + np.linalg.norm(quad[2] - quad[1])
    q = np.roll(quad, -1, axis=0) if wide > tall else quad
    target = np.float32([[0, 0], [CARD_W, 0], [CARD_W, CARD_H], [0, CARD_H]])
    matrix = cv2.getPerspectiveTransform(np.asarray(q, np.float32), target)
    return cv2.warpPerspective(img, matrix, (CARD_W, CARD_H), flags=cv2.INTER_AREA)


def detect(path, out_dir, single=False, boxes=()):
    img = load_bgr(path)
    scale = min(1.0, WORK_SIZE / max(img.shape[:2]))
    small = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    area = small.shape[0] * small.shape[1]
    if single:
        # One card, often held in a hand: the single-card cropper knows how to ignore fingers.
        _, _, info = crop_card(path)
        one = [_clockwise(np.asarray(info[1], np.float32)) * scale] if info else []
    quads = []
    for mask in _all_masks(small):
        quads += _quads(mask, area)
    for mask, cut in _bridge_cuts(small):
        quads += _quads(mask, area, MIN_CARD_AREA * 0.6, cut)
    strength = _edge_strength(small)
    edges = edge_map(strength, _table_distance(small))
    kept = pick_cards(quads, strength, edges)
    if single:
        kept = sorted(kept, key=cv2.contourArea, reverse=True)[:1]
    if single and one:
        outlines = one
    else:
        outlines, size = repair([_tighten(small, q, strength) for q in kept], edges)
        if size is not None and not single:
            outlines = outlines + missed(outlines, size, edges, _shared)
    found = [(q, "outline") for q in outlines]
    if not single or not found:
        found += _from_boxes(small, boxes[:1] if single else boxes, [q for q, _ in found])
    # Reading order: rows top to bottom, then left to right.
    if found:
        row = float(np.median([np.ptp(q[:, 1]) for q, _ in found])) * 0.6 or 1.0
        found.sort(key=lambda f: f[0].mean(0)[1])
        rows, last = [], None
        for item in found:
            y = item[0].mean(0)[1]
            if last is None or y - last > row:
                rows.append([])
                last = y
            rows[-1].append(item)
        found = [item for r in rows for item in sorted(r, key=lambda f: f[0].mean(0)[0])]
    os.makedirs(out_dir, exist_ok=True)
    cards = []
    overlay = small.copy()
    for i, (quad, how) in enumerate(found[:MAX_CARDS]):
        full = quad / scale
        # A sliver of table keeps the small print at the card's edge in the picture.
        card = flatten(img, _grow(full, CROP_MARGIN * float(np.linalg.norm(full[2] - full[1]))))
        file = os.path.join(out_dir, f"card-{i + 1:02d}.jpg")
        cv2.imwrite(file, card, [cv2.IMWRITE_JPEG_QUALITY, 92])
        gray = cv2.cvtColor(card, cv2.COLOR_BGR2GRAY)
        side = min(np.linalg.norm(full[1] - full[0]), np.linalg.norm(full[2] - full[1]))
        cards.append({
            "index": i + 1, "file": file, "how": how,
            "quad": [[round(float(x) / img.shape[1], 5), round(float(y) / img.shape[0], 5)] for x, y in full],
            "pixels_wide": int(side),
            "sharpness": round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 1),
            "skin_fraction": round(float(np.count_nonzero(skin_mask(card))) / (CARD_W * CARD_H), 4),
        })
        cv2.polylines(overlay, [quad.astype(int)], True, (60, 220, 60), 5)
        cv2.putText(overlay, str(i + 1), tuple(int(v) for v in quad.mean(0)), cv2.FONT_HERSHEY_SIMPLEX, 1.8, (40, 40, 255), 5)
    overlay_file = os.path.join(out_dir, "overlay.jpg")
    cv2.imwrite(overlay_file, overlay, [cv2.IMWRITE_JPEG_QUALITY, 82])
    return {"ok": True, "photo": [int(img.shape[1]), int(img.shape[0])], "overlay": overlay_file, "cards": cards}


def compare(crop_path, references):
    """Details of the crop that land in the same place on each reference picture."""
    sift = cv2.SIFT_create(nfeatures=2500)
    crop = cv2.cvtColor(load_bgr(crop_path), cv2.COLOR_BGR2GRAY)
    kp_crop, d_crop = sift.detectAndCompute(crop, None)
    results = []
    for path in references:
        entry = {"file": path, "inliers": 0, "upside_down": None}
        try:
            ref = cv2.cvtColor(load_bgr(path), cv2.COLOR_BGR2GRAY)
        except (OSError, ValueError):
            results.append({**entry, "error": "unreadable"})
            continue
        ref = cv2.resize(ref, (CARD_W, CARD_H), interpolation=cv2.INTER_CUBIC)
        kp_ref, d_ref = sift.detectAndCompute(ref, None)
        if d_crop is None or d_ref is None or len(kp_ref) < 8 or len(kp_crop) < 8:
            results.append(entry)
            continue
        pairs = cv2.BFMatcher().knnMatch(d_crop, d_ref, k=2)
        good = [p[0] for p in pairs if len(p) == 2 and p[0].distance < 0.75 * p[1].distance]
        if len(good) >= 8:
            src = np.float32([kp_crop[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
            dst = np.float32([kp_ref[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
            matrix, inlier = cv2.estimateAffinePartial2D(src, dst, ransacReprojThreshold=12)
            if matrix is not None:
                # A true match keeps the card's size; a stray logo match does not.
                size = float(np.hypot(matrix[0, 0], matrix[1, 0]))
                if 0.8 < size < 1.25:
                    entry["inliers"] = int(inlier.sum())
                    entry["upside_down"] = bool(matrix[0, 0] < 0)
        results.append(entry)
    return {"ok": True, "results": results}


def main(argv):
    if len(argv) >= 4 and argv[1] == "detect":
        boxes = json.loads(argv[argv.index("--boxes") + 1]) if "--boxes" in argv else []
        try:
            result = detect(argv[2], argv[3], "--single" in argv, boxes)
        except (OSError, ValueError) as error:
            print(f"UNREADABLE_IMAGE {error}", file=sys.stderr)
            return 4
    elif len(argv) >= 4 and argv[1] == "compare":
        result = compare(argv[2], argv[3:])
    elif len(argv) >= 4 and argv[1] == "closest":
        result = closest(argv[2], argv[3:])
    else:
        print(__doc__, file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
