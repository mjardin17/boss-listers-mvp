#!/usr/bin/env python3
"""
Python unit tests for CARD BRAIN (scripts/card_brain_setup.py and scripts/card_brain_pictures.py).
Uses tiny synthetic test fixtures only — ZERO network calls and ZERO real downloads.
"""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from collections import namedtuple

import cv2
import numpy as np
from PIL import Image

# Ensure scripts/ is on sys.path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import card_brain_pictures as cbp
import card_brain_setup as cbs

DiskUsage = namedtuple("DiskUsage", ["total", "used", "free"])


def make_fixture_card_bytes(bg_bgr, accent_bgr, border_lr=(40, 40), glare=False, blur=False, corner_wear=False):
    """Creates a synthetic 300x420 card image (test fixture only, never real card art)."""
    h, w = 420, 300
    img = np.full((h, w, 3), bg_bgr, dtype=np.uint8)
    # Inner artwork frame with configurable left/right border widths
    left, right = border_lr
    cv2.rectangle(img, (left, 36), (w - right, h - 36), accent_bgr, -1)
    cv2.rectangle(img, (left, 36), (w - right, h - 36), (20, 20, 20), 3)
    # Crisp geometric pattern so sharpness is high unless blur=True
    for y in range(60, h - 60, 24):
        cv2.line(img, (left + 12, y), (w - right - 12, y), (240, 240, 240), 2)
    if glare:
        cv2.circle(img, (w - 80, 100), 55, (255, 255, 255), -1)
    if corner_wear:
        # Bright white triangular chip on top-left corner
        pts = np.array([[0, 0], [28, 0], [0, 28]], dtype=np.int32)
        cv2.fillPoly(img, [pts], (252, 252, 252))
    if blur:
        img = cv2.GaussianBlur(img, (31, 31), 12)
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, format="PNG")
    return buf.getvalue()


class TestCardBrainPython(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="bl-py-brain-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_status_when_not_set_up(self):
        status = cbp.picture_memory_status(self.tmp)
        self.assertTrue(status["ok"])
        self.assertFalse(status["setup"])
        self.assertEqual(status["message"], "picture memory not set up")

    def test_plan_and_download_refuse_on_low_disk(self):
        low_disk = lambda _p: DiskUsage(total=50 * 1024**3, used=46 * 1024**3, free=4 * 1024**3)
        plan = cbs.build_plan(target_dir=self.tmp, disk_usage_fn=low_disk)
        self.assertFalse(plan["ok"])
        self.assertEqual(plan["reason"], "low_disk")

        # Also refuses when free disk is 5.1 GB but download would push it below 5.0 GB
        borderline_disk = lambda _p: DiskUsage(total=50 * 1024**3, used=44 * 1024**3, free=int(5.1 * 1024**3))
        plan2 = cbs.build_plan(target_dir=self.tmp, delete_images=False, disk_usage_fn=borderline_disk)
        self.assertFalse(plan2["ok"])
        self.assertEqual(plan2["reason"], "low_disk")

        # Even with approve=True, low disk refuses without calling fetch_fn
        called = []
        res = cbs.run_setup(
            target_dir=self.tmp,
            approve=True,
            disk_usage_fn=low_disk,
            fetch_fn=lambda url: called.append(url),
        )
        self.assertFalse(res["ok"])
        self.assertEqual(res["reason"], "low_disk")
        self.assertEqual(len(called), 0)

    def test_setup_excludes_phone_game_resumes_and_deletes_images(self):
        plenty_disk = lambda _p: DiskUsage(total=100 * 1024**3, used=80 * 1024**3, free=20 * 1024**3)
        red_bytes = make_fixture_card_bytes((40, 40, 140), (30, 50, 220))
        blue_bytes = make_fixture_card_bytes((140, 40, 40), (220, 120, 30))
        green_bytes = make_fixture_card_bytes((40, 130, 40), (40, 210, 80))

        fetched = []

        def fake_fetch(url):
            fetched.append(url)
            if url.endswith("/series/tcgp"):
                return json.dumps({"sets": [{"id": "A1"}]}).encode()
            if url.endswith("/sets"):
                return json.dumps([
                    {"id": "sv03", "name": "Obsidian Flames", "cardCount": {"official": 197}},
                    {"id": "A1", "name": "Phone Game Set", "cardCount": {"official": 200}},
                ]).encode()
            if url.endswith("/cards"):
                return json.dumps([
                    {"id": "sv03-1", "localId": "1", "name": "Red Card", "image": "https://fixture.local/red"},
                    {"id": "sv03-2", "localId": "2", "name": "Blue Card", "image": "https://fixture.local/blue"},
                    {"id": "sv03-3", "localId": "3", "name": "Green Card", "image": "https://fixture.local/green"},
                    {"id": "A1-1", "localId": "1", "name": "Pocket Phone Card", "image": "https://fixture.local/pocket"},
                ]).encode()
            if "red" in url:
                return red_bytes
            if "blue" in url:
                return blue_bytes
            if "green" in url:
                return green_bytes
            if "prices-2026-12-10" in url:
                return b"FAKE-7Z-ARCHIVE-FIXTURE"
            raise AssertionError(f"Unexpected URL {url}")

        # First run stops after 2 cards, with delete_images=True
        first = cbs.run_setup(
            target_dir=self.tmp,
            approve=True,
            delete_images=True,
            backend="fixture",
            delay_ms=0,
            stop_after=2,
            disk_usage_fn=plenty_disk,
            fetch_fn=fake_fetch,
            sleep_fn=lambda _s: None,
        )
        self.assertTrue(first["ok"])
        self.assertEqual(first["downloadedCards"], 2)
        self.assertEqual(first["totalIndexedCards"], 2)
        self.assertTrue(first["stoppedEarly"])
        # Phone game image must NEVER be downloaded
        self.assertFalse(any("pocket" in u for u in fetched))
        # delete_images=True leaves images dir empty
        self.assertEqual(os.listdir(os.path.join(self.tmp, "images")), [])

        # Second run resumes without re-downloading sv03-1 or sv03-2, AND fetches one TCGCSV archive day
        fetched.clear()
        second = cbs.run_setup(
            target_dir=self.tmp,
            approve=True,
            delete_images=True,
            tcgcsv_days=["2026-12-10"],
            backend="fixture",
            delay_ms=0,
            disk_usage_fn=plenty_disk,
            fetch_fn=fake_fetch,
            sleep_fn=lambda _s: None,
        )
        self.assertTrue(second["ok"])
        self.assertTrue(second["resumed"])
        self.assertEqual(second["downloadedCards"], 1)
        self.assertEqual(second["skippedCards"], 2)
        self.assertEqual(second["totalIndexedCards"], 3)
        self.assertEqual(second["downloadedArchives"], 1)
        self.assertFalse(any("red" in u or "blue" in u for u in fetched))
        self.assertTrue(os.path.isfile(os.path.join(self.tmp, "tcgcsv-archives", "prices-2026-12-10.ppmd.7z")))

        # Now picture memory status is ready and search finds the closest card via plain numpy!
        status = cbp.picture_memory_status(self.tmp)
        self.assertTrue(status["setup"])
        self.assertEqual(status["cardCount"], 3)

        query_path = os.path.join(self.tmp, "query_blue.png")
        with open(query_path, "wb") as f:
            f.write(blue_bytes)
        found = cbp.search_picture_memory(query_path, memory_dir=self.tmp, top_k=10, backend="fixture")
        self.assertTrue(found["ok"])
        self.assertFalse(found["canConfirmAlone"])
        self.assertEqual(found["matches"][0]["id"], "sv03-2")

    def test_grade_hint_photo_check_flags_issues_and_never_predicts_grade(self):
        # Clean centered card
        clean_path = os.path.join(self.tmp, "clean.png")
        with open(clean_path, "wb") as f:
            f.write(make_fixture_card_bytes((60, 60, 60), (120, 90, 40), border_lr=(40, 40)))
        clean_res = cbp.analyze_grade_hint(clean_path)
        self.assertTrue(clean_res["ok"])
        self.assertTrue(clean_res["photoCheckOnly"])
        self.assertFalse(clean_res["usedInOfferMath"])
        self.assertFalse(clean_res["blur"]["flagged"])
        self.assertFalse(clean_res["glare"]["flagged"])
        # Never contains any predicted grade field
        for forbidden in ("grade", "predictedGrade", "psaGrade", "bgsGrade", "cgcGrade"):
            self.assertNotIn(forbidden, clean_res)

        # Blurry + glare + corner wear + off-center fixture
        rough_path = os.path.join(self.tmp, "rough.png")
        with open(rough_path, "wb") as f:
            f.write(make_fixture_card_bytes((50, 50, 50), (100, 80, 40), border_lr=(20, 62), glare=True, blur=True, corner_wear=True))
        rough_res = cbp.analyze_grade_hint(rough_path)
        self.assertTrue(rough_res["blur"]["flagged"])
        self.assertTrue(rough_res["glare"]["flagged"])
        self.assertTrue(rough_res["corners"]["top-left"]["flagged"])
        kinds = {item["kind"] for item in rough_res["lookHere"]}
        self.assertIn("blur", kinds)
        self.assertIn("glare", kinds)
        self.assertIn("corner_wear", kinds)


if __name__ == "__main__":
    unittest.main()
