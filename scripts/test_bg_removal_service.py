#!/usr/bin/env python3
"""Tests for scripts/bg_remove_service.py (free local rembg cutout).

Always runs (stdlib only):
  - model allowlist: isnet-general-use / u2net only; BRIA RMBG rejected.

Runs the REAL model on a REAL repo fixture photo when rembg is installed
and its model cache exists (model downloads once on first use via
`pip install -r scripts/requirements-bg-removal.txt`); otherwise skipped
with a clear reason. Asserts the cutout has transparency and that opaque
foreground RGB pixels are byte-identical to the original photo (the item
is never altered besides the cutout).
"""

import importlib.util
import os
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location(
    "bg_remove_service", ROOT / "scripts" / "bg_remove_service.py"
)
svc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(svc)

FIXTURE = ROOT / "scripts" / "fixtures" / "bg-removal" / "oddish-handheld-test.png"
WC_SHORTS = ROOT / "public" / "wc-shorts.jpg"


def rembg_model_cached():
    cache = Path(os.environ.get("U2NET_HOME", Path.home() / ".u2net"))
    return (cache / "isnet-general-use.onnx").exists()


class TestModelAllowlist(unittest.TestCase):
    def test_default_model_is_isnet_general_use(self):
        os.environ.pop("REMBG_MODEL", None)
        self.assertEqual(svc.resolve_model(), "isnet-general-use")

    def test_u2net_allowed(self):
        self.assertEqual(svc.resolve_model("u2net"), "u2net")

    def test_bria_and_unknown_models_rejected(self):
        for bad in ("bria-rmbg", "bria-rmbg-2.0", "rmbg-2.0", "isnet-anime"):
            with self.assertRaises(ValueError):
                svc.resolve_model(bad)


try:
    import PIL  # noqa: F401

    HAS_PIL = True
except ImportError:
    HAS_PIL = False


@unittest.skipUnless(HAS_PIL, "Pillow not installed (pip install -r scripts/requirements-bg-removal.txt)")
@unittest.skipUnless(
    FIXTURE.exists() and WC_SHORTS.exists(),
    "real fixture photos missing",
)
class TestRealPhotoCutout(unittest.TestCase):
    def test_fixtures_are_real_images(self):
        from PIL import Image

        for path in (FIXTURE, WC_SHORTS):
            with Image.open(path) as img:
                self.assertGreater(img.width, 100)
                self.assertGreater(img.height, 100)

    @unittest.skipUnless(
        rembg_model_cached(),
        "rembg model not downloaded yet; run once with "
        "`pip install -r scripts/requirements-bg-removal.txt` (first use downloads it)",
    )
    def test_real_cutout_preserves_item_pixels(self):
        import tempfile

        from PIL import Image
        import numpy as np

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "cutout.png"
            result = svc.process_cutout(FIXTURE, out)
            self.assertTrue(result["ok"])
            self.assertEqual(result["model"], "isnet-general-use")
            self.assertGreater(result["coverage_pct"], 0)
            self.assertLess(result["coverage_pct"], 100)

            with Image.open(FIXTURE) as src, Image.open(out) as cut:
                src_rgb = np.array(src.convert("RGB"))
                cut_rgba = np.array(cut.convert("RGBA"))
            self.assertEqual(src_rgb.shape[:2], cut_rgba.shape[:2])
            opaque = cut_rgba[:, :, 3] > 250
            self.assertGreater(int(opaque.sum()), 0)
            # Item pixels untouched: RGB under fully-opaque mask == original RGB.
            self.assertTrue(
                bool(np.array_equal(cut_rgba[:, :, :3][opaque], src_rgb[opaque]))
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
