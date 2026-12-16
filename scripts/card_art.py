"""
scripts/card_art.py
Compares only the artwork of a photographed card with official pictures. Used when the printed number
cannot be read, such as a whole binder page behind plastic. Foil and dim light hide detail, so this
ranks cards for the owner to choose from; it is never proof of which card it is.
"""
import cv2
import numpy as np

from crop_card import load_bgr

SIZE = (600, 840)
ART = (0.10, 0.56, 0.05, 0.95)   # top, bottom, left, right of the picture area
NEARBY = 60                      # the same detail sits in about the same place on both pictures
MIN_MATCH = 25                   # unrelated cards reached 22 at most on two real binder pages
MIN_SHARE = 0.4
SAME_ART = 35                    # official pictures of one artwork scored 37 or more with each other


def _details(img):
    gray = cv2.cvtColor(cv2.resize(img, SIZE, interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    gray = cv2.createCLAHE(3, (8, 8)).apply(gray)
    w, h = SIZE
    mask = np.zeros_like(gray)
    mask[int(ART[0] * h):int(ART[1] * h), int(ART[2] * w):int(ART[3] * w)] = 255
    points, found = cv2.SIFT_create(nfeatures=3000, contrastThreshold=0.02).detectAndCompute(gray, mask)
    if found is None or len(points) < 8:
        return None
    found = np.sqrt(found / (np.abs(found).sum(1, keepdims=True) + 1e-6)).astype(np.float32)
    return np.float32([p.pt for p in points]), found


def _score(one, two):
    if one is None or two is None:
        return 0
    (at_a, a), (at_b, b) = one, two
    alike = np.where((np.abs(at_a[:, None] - at_b[None]) > NEARBY).any(2), -1, a @ b.T)
    top = np.sort(alike, 1)[:, -2:]
    distance = 2 - 2 * top
    good = (distance[:, 1] < 0.75 ** 2 * np.maximum(distance[:, 0], 1e-6)) & (top[:, 1] > 0.75)
    if good.sum() < 6:
        return 0
    matrix, inlier = cv2.estimateAffinePartial2D(at_a[good], at_b[alike.argmax(1)[good]], ransacReprojThreshold=8)
    return 0 if matrix is None else int(inlier.sum())


def closest(crop_path, references):
    """@return per reference picture its score, and whether it belongs on the owner's shortlist."""
    pictures = []
    for path in references:
        try:
            pictures.append(_details(load_bgr(path)))
        except (OSError, ValueError):
            pictures.append(None)
    crop = load_bgr(crop_path)
    upright = [_score(_details(crop), p) for p in pictures]
    turned = max(upright, default=0) < MIN_MATCH
    if turned:
        flipped = [_score(_details(cv2.rotate(crop, cv2.ROTATE_180)), p) for p in pictures]
        turned = max(flipped, default=0) >= MIN_MATCH
    scores = flipped if turned else upright
    best = max(scores, default=0)
    listed = [best >= MIN_MATCH and s >= max(MIN_MATCH, MIN_SHARE * best) for s in scores]
    # Foil can hide the right printing: add every card that carries the same artwork as the best one.
    if best >= MIN_MATCH:
        winner = pictures[scores.index(best)]
        listed = [on or _score(winner, p) >= SAME_ART for on, p in zip(listed, pictures)]
    return {"ok": True, "upside_down": bool(turned), "results": [{"score": s, "listed": bool(on)} for s, on in zip(scores, listed)]}
