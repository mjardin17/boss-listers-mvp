#!/usr/bin/env python3
"""
scripts/card_brain_setup.py
One approve-first command for CARD BRAIN local downloads:
  1. facebook/dinov2-small (Apache 2.0, ~84 MB)
  2. Official English small card pictures from TCGdex (~19,800 cards, ~385 MB total, NEVER phone game tcgp sets)
  3. Plain numpy fingerprint file (vectors.npy + index.json, ~30 MB)
  4. Optional chosen TCGCSV daily price archive files (~4 MB/day)

HARD RULES:
- Without --approve, NEVER downloads anything — prints sources, sizes, and free disk check only.
- Refuses whenever free disk space is under 5 GB or would fall under 5 GB after downloading.
- Polite download speed (--delay-ms, default 120ms).
- Stop and resume: saves setup_state.json checkpoints so stopping mid-way resumes cleanly without
  redownloading already-fingerprinted cards.
- Optional --delete-images deletes each card picture right after its fingerprint is made to save disk space.

Usage:
  # Preview plan (downloads nothing):
  python scripts/card_brain_setup.py --plan

  # Run after owner approves:
  python scripts/card_brain_setup.py --approve --delete-images

  # Include chosen TCGCSV archive days behind the same approve-first command:
  python scripts/card_brain_setup.py --approve --tcgcsv-days 2026-12-01,2026-12-02 --skip-pictures
"""
import argparse
import json
import os
import re
import shutil
import signal
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timezone

import numpy as np

from card_brain_pictures import DEFAULT_DIR, MODEL_ID, compute_fingerprint, dinov2_local_ready, l2_normalize

MIN_FREE_DISK_BYTES = 5 * 1024 * 1024 * 1024  # 5 GB strict floor
DINOV2_EST_BYTES = 84 * 1024 * 1024           # ~84 MB
TCGDEX_EST_CARDS = 19800
TCGDEX_EST_IMAGE_BYTES = 385 * 1024 * 1024    # ~385 MB total for small English images
INDEX_EST_BYTES = 32 * 1024 * 1024            # ~32 MB for float32 numpy vectors + index.json
TCGCSV_ARCHIVE_DAY_BYTES = 4 * 1024 * 1024    # ~4 MB per daily archive file

TCGDEX_API = "https://api.tcgdex.net/v2/en"
TCGCSV_ARCHIVE_URL = "https://tcgcsv.com/archive/tcgplayer/prices-{day}.ppmd.7z"
USER_AGENT = "BossListers/1.0"
PHONE_SERIES_ID = "tcgp"
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

_STOP_REQUESTED = False


def _handle_stop(_signum, _frame):
    global _STOP_REQUESTED
    _STOP_REQUESTED = True


def human_mb(num_bytes):
    return round(float(num_bytes) / (1024 * 1024), 1)


def human_gb(num_bytes):
    return round(float(num_bytes) / (1024 * 1024 * 1024), 2)


def get_free_disk_bytes(target_dir, disk_usage_fn=shutil.disk_usage):
    probe = target_dir
    while probe and not os.path.exists(probe):
        parent = os.path.dirname(probe)
        if parent == probe:
            break
        probe = parent
    return int(disk_usage_fn(probe or os.getcwd()).free)


def parse_days(days_arg):
    if not days_arg:
        return []
    days = []
    for raw in str(days_arg).split(","):
        d = raw.strip()
        if not d:
            continue
        if not DATE_RE.match(d):
            raise ValueError(f"Invalid archive date '{d}'. Use YYYY-MM-DD.")
        if d not in days:
            days.append(d)
    return days


def build_plan(
    target_dir=DEFAULT_DIR,
    include_pictures=True,
    delete_images=False,
    tcgcsv_days=(),
    only_sets=(),
    disk_usage_fn=shutil.disk_usage,
):
    free_bytes = get_free_disk_bytes(target_dir, disk_usage_fn=disk_usage_fn)
    sources = []
    est_total_bytes = 0

    if include_pictures:
        model_needed = not dinov2_local_ready(target_dir)
        model_bytes = DINOV2_EST_BYTES if model_needed else 0
        sources.append({
            "id": "dinov2_small",
            "name": "facebook/dinov2-small (Hugging Face, Apache 2.0)",
            "source": "https://huggingface.co/facebook/dinov2-small",
            "estimatedBytes": model_bytes,
            "estimatedMB": human_mb(model_bytes),
            "alreadyDownloaded": not model_needed,
        })
        est_total_bytes += model_bytes

        # If delete_images is True, peak image storage is only 1 image at a time, plus the 32 MB numpy index.
        img_peak_bytes = (2 * 1024 * 1024) if delete_images else TCGDEX_EST_IMAGE_BYTES
        if only_sets:
            # Conservative ~6 MB per requested set when deleting images is off
            img_peak_bytes = (2 * 1024 * 1024) if delete_images else (len(only_sets) * 6 * 1024 * 1024)
        sources.append({
            "id": "tcgdex_english_small",
            "name": "TCGdex official English card pictures (small, never phone game tcgp)",
            "source": f"{TCGDEX_API}/cards (excluding series/{PHONE_SERIES_ID})",
            "estimatedCards": TCGDEX_EST_CARDS if not only_sets else len(only_sets) * 200,
            "downloadBytes": TCGDEX_EST_IMAGE_BYTES if not only_sets else len(only_sets) * 6 * 1024 * 1024,
            "diskKeptBytes": img_peak_bytes,
            "estimatedMB": human_mb(TCGDEX_EST_IMAGE_BYTES if not only_sets else len(only_sets) * 6 * 1024 * 1024),
            "deleteImagesAfterFingerprint": bool(delete_images),
        })
        est_total_bytes += img_peak_bytes

        sources.append({
            "id": "numpy_fingerprints",
            "name": "Local numpy fingerprint index (vectors.npy + index.json)",
            "source": os.path.join(target_dir, "vectors.npy"),
            "estimatedBytes": INDEX_EST_BYTES,
            "estimatedMB": human_mb(INDEX_EST_BYTES),
        })
        est_total_bytes += INDEX_EST_BYTES

    valid_days = parse_days(",".join(tcgcsv_days)) if isinstance(tcgcsv_days, (list, tuple)) else parse_days(tcgcsv_days)
    if valid_days:
        archive_bytes = len(valid_days) * TCGCSV_ARCHIVE_DAY_BYTES
        sources.append({
            "id": "tcgcsv_archives",
            "name": f"TCGCSV historical daily price archives ({len(valid_days)} day(s))",
            "source": "https://tcgcsv.com/archive/tcgplayer/",
            "days": valid_days,
            "urls": [TCGCSV_ARCHIVE_URL.format(day=d) for d in valid_days],
            "estimatedBytes": archive_bytes,
            "estimatedMB": human_mb(archive_bytes),
        })
        est_total_bytes += archive_bytes

    projected_free_bytes = free_bytes - est_total_bytes
    disk_ok = free_bytes >= MIN_FREE_DISK_BYTES and projected_free_bytes >= MIN_FREE_DISK_BYTES

    reason = None
    if free_bytes < MIN_FREE_DISK_BYTES:
        reason = f"Refused: only {human_gb(free_bytes)} GB free disk space (minimum 5.0 GB required)."
    elif projected_free_bytes < MIN_FREE_DISK_BYTES:
        reason = (
            f"Refused: free disk space ({human_gb(free_bytes)} GB) would fall to "
            f"{human_gb(projected_free_bytes)} GB after downloading {human_mb(est_total_bytes)} MB "
            f"(minimum 5.0 GB required)."
        )

    return {
        "ok": disk_ok,
        "approved": False,
        "reason": "low_disk" if not disk_ok else None,
        "message": reason or "Ready for your approval. Run again with --approve to start.",
        "targetDir": target_dir,
        "freeDiskBytes": free_bytes,
        "freeDiskGB": human_gb(free_bytes),
        "estimatedDiskBytes": est_total_bytes,
        "estimatedDiskMB": human_mb(est_total_bytes),
        "projectedFreeDiskBytes": projected_free_bytes,
        "projectedFreeDiskGB": human_gb(projected_free_bytes),
        "minFreeDiskGB": 5.0,
        "deleteImages": bool(delete_images),
        "resumable": True,
        "sources": sources,
    }


def _default_fetch(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _default_download_dinov2(model_dir):
    from transformers import AutoImageProcessor, AutoModel

    os.makedirs(model_dir, exist_ok=True)
    processor = AutoImageProcessor.from_pretrained(MODEL_ID)
    model = AutoModel.from_pretrained(MODEL_ID)
    processor.save_pretrained(model_dir)
    model.save_pretrained(model_dir)


def _load_state(state_path):
    if os.path.isfile(state_path):
        try:
            with open(state_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {"completedCardIds": [], "completedArchiveDays": [], "modelDownloaded": False, "updatedAt": None}


def _save_atomic_json(path, data):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


def _save_atomic_npy(path, arr):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}.npy"
    np.save(tmp, arr)
    os.replace(tmp, path)


def _set_id_of(card):
    if card.get("setId"):
        return str(card["setId"])
    cid = str(card.get("id", ""))
    local_id = str(card.get("localId", ""))
    if local_id and cid.endswith("-" + local_id):
        return cid[: -(len(local_id) + 1)]
    return cid.split("-")[0] if "-" in cid else ""


def run_setup(
    target_dir=DEFAULT_DIR,
    approve=False,
    include_pictures=True,
    delete_images=False,
    tcgcsv_days=(),
    only_sets=(),
    delay_ms=120,
    max_cards=None,
    backend="dinov2",
    disk_usage_fn=shutil.disk_usage,
    fetch_fn=_default_fetch,
    model_download_fn=_default_download_dinov2,
    embed_fn=None,
    sleep_fn=time.sleep,
    stop_after=None,
):
    """
    Executes the approved Card Brain setup with strict 5 GB free disk guard and stop/resume checkpoints.
    Without approve=True, returns the dry-run plan and downloads nothing.
    """
    global _STOP_REQUESTED
    _STOP_REQUESTED = False

    plan = build_plan(
        target_dir=target_dir,
        include_pictures=include_pictures,
        delete_images=delete_images,
        tcgcsv_days=tcgcsv_days,
        only_sets=only_sets,
        disk_usage_fn=disk_usage_fn,
    )
    if not plan["ok"]:
        return {**plan, "downloadedCards": 0, "downloadedArchives": 0, "resumed": False}
    if not approve:
        return plan

    os.makedirs(target_dir, exist_ok=True)
    state_path = os.path.join(target_dir, "setup_state.json")
    index_path = os.path.join(target_dir, "index.json")
    vectors_path = os.path.join(target_dir, "vectors.npy")
    images_dir = os.path.join(target_dir, "images")
    archives_dir = os.path.join(target_dir, "tcgcsv-archives")
    model_dir = os.path.join(target_dir, "model")

    state = _load_state(state_path)
    completed_ids = set(state.get("completedCardIds", []))
    resumed = len(completed_ids) > 0 or len(state.get("completedArchiveDays", [])) > 0

    existing_cards = []
    existing_vectors = None
    if os.path.isfile(index_path) and os.path.isfile(vectors_path):
        try:
            with open(index_path, "r", encoding="utf-8") as f:
                existing_cards = json.load(f).get("cards", [])
            existing_vectors = np.load(vectors_path)
            if existing_vectors.ndim != 2 or existing_vectors.shape[0] != len(existing_cards):
                existing_cards, existing_vectors = [], None
        except Exception:
            existing_cards, existing_vectors = [], None

    cards_list = list(existing_cards)
    vectors_list = [existing_vectors[i] for i in range(len(existing_cards))] if existing_vectors is not None else []
    for c in cards_list:
        if c.get("id"):
            completed_ids.add(c["id"])

    downloaded_cards = 0
    skipped_cards = 0
    downloaded_archives = 0
    stopped_early = False
    stop_reason = None

    def check_disk_guard():
        free_now = get_free_disk_bytes(target_dir, disk_usage_fn=disk_usage_fn)
        if free_now < MIN_FREE_DISK_BYTES:
            return False, free_now
        return True, free_now

    def flush_checkpoint():
        now_iso = datetime.now(timezone.utc).isoformat()
        state["completedCardIds"] = sorted(completed_ids)
        state["updatedAt"] = now_iso
        _save_atomic_json(state_path, state)
        if cards_list and vectors_list:
            mat = np.vstack(vectors_list).astype(np.float32)
            _save_atomic_npy(vectors_path, mat)
            _save_atomic_json(index_path, {
                "version": 1,
                "model": MODEL_ID if backend == "dinov2" else "fixture",
                "backend": backend,
                "vectorDim": int(mat.shape[1]),
                "cardCount": len(cards_list),
                "updatedAt": now_iso,
                "cards": cards_list,
            })

    # 1. Picture memory download & fingerprinting
    if include_pictures:
        if backend == "dinov2" and not dinov2_local_ready(target_dir):
            ok_disk, free_now = check_disk_guard()
            if not ok_disk:
                return {**plan, "ok": False, "reason": "low_disk", "freeDiskBytes": free_now, "downloadedCards": 0, "downloadedArchives": 0}
            model_download_fn(model_dir)
            state["modelDownloaded"] = True
            _save_atomic_json(state_path, state)

        # Fetch phone-game set IDs to exclude them strictly (never tcgp!)
        pocket = json.loads(fetch_fn(f"{TCGDEX_API}/series/{PHONE_SERIES_ID}").decode("utf-8"))
        phone_sets = {s.get("id") for s in (pocket.get("sets") or []) if s.get("id")}

        # Fetch English sets metadata (for set names + card counts)
        sets_raw = json.loads(fetch_fn(f"{TCGDEX_API}/sets").decode("utf-8"))
        set_meta = {s["id"]: s for s in (sets_raw if isinstance(sets_raw, list) else []) if s.get("id") and s["id"] not in phone_sets}

        cards_raw = json.loads(fetch_fn(f"{TCGDEX_API}/cards").decode("utf-8"))
        only_set_filter = set(only_sets) if only_sets else None

        eligible = []
        for c in (cards_raw if isinstance(cards_raw, list) else []):
            cid = c.get("id")
            if not cid or not c.get("image"):
                continue
            sid = _set_id_of(c)
            if sid in phone_sets:
                continue
            if only_set_filter and sid not in only_set_filter:
                continue
            eligible.append((c, sid))

        if max_cards is not None:
            eligible = eligible[: int(max_cards)]

        os.makedirs(images_dir, exist_ok=True)
        for c, sid in eligible:
            if _STOP_REQUESTED:
                stopped_early = True
                stop_reason = "interrupted"
                break
            if stop_after is not None and downloaded_cards >= int(stop_after):
                stopped_early = True
                stop_reason = "stop_after"
                break

            cid = str(c["id"])
            if cid in completed_ids:
                skipped_cards += 1
                continue

            ok_disk, free_now = check_disk_guard()
            if not ok_disk:
                stopped_early = True
                stop_reason = "low_disk"
                break

            img_url = c["image"]
            if not img_url.endswith((".webp", ".png", ".jpg", ".jpeg")):
                img_url = f"{img_url}/low.webp"

            img_bytes = fetch_fn(img_url)
            if delay_ms > 0:
                sleep_fn(delay_ms / 1000.0)

            safe_name = re.sub(r"[^A-Za-z0-9_.-]+", "_", cid)
            img_path = os.path.join(images_dir, f"{safe_name}.webp")
            with open(img_path, "wb") as f:
                f.write(img_bytes)

            try:
                if embed_fn is not None:
                    vec = l2_normalize(embed_fn(img_path, cid))
                else:
                    vec, _ = compute_fingerprint(img_path, memory_dir=target_dir, backend=backend)
            finally:
                if delete_images and os.path.exists(img_path):
                    os.remove(img_path)

            sinfo = set_meta.get(sid, {})
            cards_list.append({
                "id": cid,
                "name": c.get("name"),
                "localId": str(c.get("localId") or ""),
                "setId": sid,
                "set": sinfo.get("name") or c.get("set") or sid,
                "total": (sinfo.get("cardCount") or {}).get("official") if isinstance(sinfo.get("cardCount"), dict) else None,
                "image": c.get("image"),
            })
            vectors_list.append(vec)
            completed_ids.add(cid)
            downloaded_cards += 1

            if downloaded_cards % 25 == 0:
                flush_checkpoint()

        flush_checkpoint()

    # 2. Chosen TCGCSV archive days behind the same approve-first command
    valid_days = parse_days(",".join(tcgcsv_days)) if isinstance(tcgcsv_days, (list, tuple)) else parse_days(tcgcsv_days)
    if valid_days and stop_reason != "low_disk":
        os.makedirs(archives_dir, exist_ok=True)
        done_days = set(state.get("completedArchiveDays", []))
        for day in valid_days:
            if _STOP_REQUESTED:
                stopped_early = True
                stop_reason = "interrupted"
                break
            if day in done_days:
                continue
            ok_disk, free_now = check_disk_guard()
            if not ok_disk:
                stopped_early = True
                stop_reason = "low_disk"
                break
            url = TCGCSV_ARCHIVE_URL.format(day=day)
            raw = fetch_fn(url)
            if delay_ms > 0:
                sleep_fn(delay_ms / 1000.0)
            out_file = os.path.join(archives_dir, f"prices-{day}.ppmd.7z")
            with open(out_file, "wb") as f:
                f.write(raw)
            done_days.add(day)
            state["completedArchiveDays"] = sorted(done_days)
            downloaded_archives += 1
            _save_atomic_json(state_path, state)

    ok_final = stop_reason != "low_disk"
    return {
        "ok": ok_final,
        "approved": True,
        "resumed": resumed,
        "stoppedEarly": stopped_early,
        "reason": stop_reason,
        "targetDir": target_dir,
        "downloadedCards": downloaded_cards,
        "skippedCards": skipped_cards,
        "totalIndexedCards": len(cards_list),
        "downloadedArchives": downloaded_archives,
        "freeDiskGB": human_gb(get_free_disk_bytes(target_dir, disk_usage_fn=disk_usage_fn)),
    }


def main(argv=None):
    signal.signal(signal.SIGINT, _handle_stop)
    parser = argparse.ArgumentParser(description="Approve-first setup for Card Brain picture memory and TCGCSV archives.")
    parser.add_argument("--plan", action="store_true", help="Show sources, sizes and free disk without downloading (default).")
    parser.add_argument("--approve", action="store_true", help="Owner approval to start or resume downloading.")
    parser.add_argument("--dir", default=DEFAULT_DIR, help="Local picture memory folder.")
    parser.add_argument("--delete-images", action="store_true", help="Delete each downloaded picture after making its fingerprint to save disk space.")
    parser.add_argument("--skip-pictures", action="store_true", help="Skip picture memory (use with --tcgcsv-days).")
    parser.add_argument("--tcgcsv-days", default="", help="Comma-separated YYYY-MM-DD archive days to download (~4 MB/day).")
    parser.add_argument("--sets", default="", help="Optional comma-separated TCGdex set IDs to download.")
    parser.add_argument("--delay-ms", type=int, default=120, help="Polite pause between image requests in ms (default 120).")
    parser.add_argument("--max-cards", type=int, default=None, help="Optional cap on cards processed in one run.")
    parser.add_argument("--json", action="store_true", help="Emit JSON output.")
    args = parser.parse_args(argv)

    days = parse_days(args.tcgcsv_days) if args.tcgcsv_days else []
    only_sets = [s.strip() for s in args.sets.split(",") if s.strip()] if args.sets else []

    result = run_setup(
        target_dir=args.dir,
        approve=bool(args.approve),
        include_pictures=not args.skip_pictures,
        delete_images=bool(args.delete_images),
        tcgcsv_days=days,
        only_sets=only_sets,
        delay_ms=max(0, args.delay_ms),
        max_cards=args.max_cards,
    )

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(f"CARD BRAIN SETUP — {'APPROVED RUN' if args.approve else 'PLAN ONLY (nothing downloaded)'}")
        print(f"Target folder: {result.get('targetDir')}")
        print(f"Free disk now: {result.get('freeDiskGB')} GB (minimum 5.0 GB safety floor)")
        if "estimatedDiskMB" in result:
            print(f"Estimated disk needed: {result['estimatedDiskMB']} MB -> projected free: {result['projectedFreeDiskGB']} GB")
        for src in result.get("sources", []):
            print(f"  - {src['name']}: ~{src['estimatedMB']} MB ({src['source']})")
        if result.get("message"):
            print(result["message"])
        if args.approve:
            print(
                f"Done: {result.get('downloadedCards', 0)} card(s) newly fingerprinted, "
                f"{result.get('skippedCards', 0)} resumed/skipped, "
                f"{result.get('totalIndexedCards', 0)} total indexed, "
                f"{result.get('downloadedArchives', 0)} archive day(s)."
            )

    if not result.get("ok"):
        return 2 if result.get("reason") == "low_disk" else 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
