"""
scripts/card_fit.py
Second pass for crop_cards.py. Every card in one photo is the same real size, so once a few clear
outlines agree on that size it is used to repair outlines that snapped to a printed frame, and to
find cards the first pass missed because they touch or overlap a neighbour.
"""
import cv2
import numpy as np

MIN_CARDS = 3            # fewer cards than this cannot vouch for a shared size
CARD_RATIO = 63 / 88     # every standard trading card
SIZE_SAMPLE = 7
TRUSTED_FIT = 0.5
CLEARLY_BETTER = 0.05
STRONG_EDGE = 5.0        # edge strength, in multiples of the table's texture, that counts in full
SAMPLES = 44
EDGE_REACH = 0.012       # how far inside and outside the edge to look, as a share of the side
NEW_CARD_SCORE = 0.45    # an extra card needs a clear edge all the way round
NEW_CARD_OVERLAP = 0.10
MIN_NOT_TABLE = 0.75     # share of an extra card's inside that must differ from the table


def edge_map(strength, table_distance):
    """Edge strength plus where the table is, so a card's outer edge beats a frame printed inside it."""
    level = np.clip(table_distance, 0, 255).astype(np.uint8)
    split = cv2.threshold(level, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[0]
    return (*strength, table_distance > np.clip(split * 0.7, 10, 30))


def edge_scores(quads, strength):
    """How well each outline sits on a card's outer edge, 0 to 1. The weakest side counts double."""
    gx, gy, card = strength
    h, w = gx.shape[:2]
    quads = np.asarray(quads, np.float32).reshape(-1, 4, 2)
    t = np.linspace(0.07, 0.93, SAMPLES, dtype=np.float32)[None, :, None]
    sides = []
    for k in range(4):
        a, b = quads[:, k], quads[:, (k + 1) % 4]
        along = (b - a) / np.maximum(1e-6, np.linalg.norm(b - a, axis=1, keepdims=True))
        normal = np.stack([-along[:, 1], along[:, 0]], 1)
        pts = a[:, None] * (1 - t) + b[:, None] * t
        xs, ys = pts[..., 0].round().astype(int), pts[..., 1].round().astype(int)
        inside = (xs >= 0) & (xs < w) & (ys >= 0) & (ys < h)
        xs, ys = np.clip(xs, 0, w - 1), np.clip(ys, 0, h - 1)
        across = np.abs(gx[ys, xs] * normal[:, None, :1] + gy[ys, xs] * normal[:, None, 1:]).max(2)
        line = np.minimum(across, STRONG_EDGE) / STRONG_EDGE * inside
        # Corners run clockwise, so the normal points into the card.
        reach = np.linalg.norm(b - a, axis=1)[:, None, None] * EDGE_REACH
        at = [np.clip((pts + normal[:, None] * reach * way).round().astype(int), 0, (w - 1, h - 1)) for way in (1, -1)]
        border = card[at[0][..., 1], at[0][..., 0]] & ~card[at[1][..., 1], at[1][..., 0]]
        sides.append((line * 0.4 + border * 0.6).mean(1))
    sides = np.stack(sides, 1)
    return (sides.sum(1) + sides.min(1)) / 5


def _shape(quad):
    """Centre, tilt of the long side from straight down, short side, long side."""
    side = [quad[(k + 1) % 4] - quad[k] for k in range(4)]
    length = [float(np.linalg.norm(v)) for v in side]
    one, two = (length[0] + length[2]) / 2, (length[1] + length[3]) / 2
    down = side[1] - side[3] if two >= one else side[0] - side[2]
    tilt = np.arctan2(-down[0], down[1])
    tilt = (tilt + np.pi / 2) % np.pi - np.pi / 2
    return quad.mean(0), float(tilt), min(one, two), max(one, two)


def _cards(cx, cy, tilt, wide, tall):
    """Rectangles from arrays of centre, tilt and size; corners run clockwise from the top left."""
    cx, cy, tilt, wide, tall = np.broadcast_arrays(cx, cy, tilt, wide, tall)
    c, s = np.cos(tilt), np.sin(tilt)
    corners = []
    for x, y in ((-.5, -.5), (.5, -.5), (.5, .5), (-.5, .5)):
        dx, dy = x * wide, y * tall
        corners.append(np.stack([cx + dx * c - dy * s, cy + dx * s + dy * c], -1))
    return np.stack(corners, -2).astype(np.float32)


def _shared_size(quads, strength):
    """Try each size seen in the photo on several cards and keep the one whose edges fit best."""
    sizes = []
    for quad in quads:
        _, _, short, tall = _shape(quad)
        side = np.sqrt(short * tall / CARD_RATIO)
        if all(abs(side / seen - 1) > 0.03 for seen in sizes):
            sizes.append(side)
    sample = [quads[i] for i in np.linspace(0, len(quads) - 1, min(len(quads), SIZE_SAMPLE)).astype(int)]
    best, best_fit = None, 0.0
    for side in sizes[:12]:
        size = np.array([side * CARD_RATIO, side])
        fits = [_search(*_shape(q)[:2], size, strength, 0.08, rounds=3) for q in sample]
        fit = float(np.median(edge_scores(fits, strength)))
        if fit > best_fit:
            best, best_fit = size, fit
    return best if best_fit >= TRUSTED_FIT else None


def _search(center, tilt, size, strength, reach, rounds=5):
    """Slide, turn and slightly resize a card of the shared size until its edges line up."""
    state = np.array([center[0], center[1], tilt, 1.0])
    step = np.array([reach * size[1], reach * size[1], 0.05, 0.0])
    # The first sweep has to be as fine as the edge band, or it steps right over the true edge.
    places = int(np.ceil(reach / EDGE_REACH)) * 2 + 1
    best = None
    for turn in range(rounds):
        counts = (places, places, 7, 1) if turn == 0 else (7, 7, 5, 3)
        if turn == 1:
            step = np.array([1.5 * EDGE_REACH * size[1], 1.5 * EDGE_REACH * size[1], 0.02, 0.04])
        grid = np.stack(np.meshgrid(*[np.linspace(-1, 1, n) for n in counts], indexing="ij"), -1).reshape(-1, 4)
        tries = state + grid * step
        quads = _cards(tries[:, 0], tries[:, 1], tries[:, 2], size[0] * tries[:, 3], size[1] * tries[:, 3])
        score = edge_scores(quads, strength) - 0.5 * np.abs(tries[:, 3] - 1)
        at = int(score.argmax())
        state, best = tries[at], quads[at]
        if turn:
            step = step * 0.4
    return best


def _corners(quad, strength, reach):
    """Move one corner at a time, because a camera angle makes a card slightly uneven."""
    best = quad.astype(np.float32)
    top = float(edge_scores(best, strength)[0])
    for move in (reach, reach / 2, reach / 4):
        for _ in range(2):
            for k in range(4):
                shifts = np.stack(np.meshgrid([-move, 0, move], [-move, 0, move]), -1).reshape(-1, 2)
                tries = np.repeat(best[None], len(shifts), 0)
                tries[:, k] += shifts
                score = edge_scores(tries, strength)
                at = int(score.argmax())
                if score[at] > top + 1e-4:
                    best, top = tries[at], float(score[at])
    return best


def settle(quad, strength):
    """Move a rough outline's corners onto the card's edge."""
    return _corners(quad, strength, 0.03 * float(np.sqrt(cv2.contourArea(quad) / CARD_RATIO)))


def repair(quads, strength):
    """@return the same cards with every outline the shared size, and that size (None when unknown)."""
    if len(quads) < MIN_CARDS:
        return quads, None
    size = _shared_size(quads, strength)
    if size is None:
        return quads, None
    fixed = []
    for quad in quads:
        center, tilt, short, tall = _shape(quad)
        off = max(abs(short / size[0] - 1), abs(tall / size[1] - 1))
        fitted = _search(center, tilt, size, strength, 0.04 + min(0.12, off))
        before, after = edge_scores([quad, fitted], strength)
        # A silver card on a white table has hardly any edge to fit: leave its outline alone.
        keep = fitted if after > before + CLEARLY_BETTER else quad
        fixed.append(_corners(keep, strength, 0.012 * size[1]))
    return fixed, size


def missed(quads, size, strength, shared):
    """Look everywhere else in the photo for cards of the shared size."""
    not_table = strength[2]
    h, w = not_table.shape
    tilt = float(np.median([_shape(q)[1] for q in quads]))
    stride = max(6, int(size[0] * 0.06))
    xs = np.arange(size[0] * 0.45, w - size[0] * 0.45, stride)
    ys = np.arange(size[1] * 0.45, h - size[1] * 0.45, stride)
    cx, cy, turn = [v.ravel() for v in np.meshgrid(xs, ys, tilt + np.linspace(-0.12, 0.12, 7))]
    # Skip places already covered by a card, and places that are mostly table.
    sums = np.pad(not_table.astype(np.float64).cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    half = size * 0.4
    x0, x1 = np.clip(cx - half[0], 0, w).astype(int), np.clip(cx + half[0], 0, w).astype(int)
    y0, y1 = np.clip(cy - half[1], 0, h).astype(int), np.clip(cy + half[1], 0, h).astype(int)
    filled = (sums[y1, x1] - sums[y0, x1] - sums[y1, x0] + sums[y0, x0]) / np.maximum(1, (x1 - x0) * (y1 - y0))
    centers = np.array([q.mean(0) for q in quads])
    clear = np.hypot(cx[:, None] - centers[None, :, 0], cy[:, None] - centers[None, :, 1]).min(1) > size[0] * 0.75
    use = clear & (filled > MIN_NOT_TABLE)
    if not use.any():
        return []
    cx, cy, turn = cx[use], cy[use], turn[use]
    score = edge_scores(_cards(cx, cy, turn, size[0], size[1]), strength)
    added = []
    for at in np.argsort(-score)[:60]:
        if any(np.hypot(*(np.array([cx[at], cy[at]]) - q.mean(0))) < size[0] * 0.5 for q in added):
            continue
        quad = _corners(_search((cx[at], cy[at]), turn[at], size, strength, 0.08), strength, 0.012 * size[1])
        if edge_scores(quad, strength)[0] < NEW_CARD_SCORE:
            continue
        if all(shared(quad, other) < NEW_CARD_OVERLAP for other in list(quads) + added):
            added.append(quad)
    return added
