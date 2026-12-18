import importlib.util
import pathlib
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "commercial_cutter.py"
SPEC = importlib.util.spec_from_file_location("commercial_cutter", SCRIPT)
CUTTER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CUTTER)


class FollowerCommercialInputTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.photo = pathlib.Path(self.temp.name) / "item.jpg"
        self.photo.write_bytes(b"test-only file used to check path validation; never rendered")
        self.product = {
            "title": "Vintage Camera",
            "sku": "CAM-100",
            "price": 48.5,
            "store_link": "https://shop.example/items/CAM-100",
            "stills": [str(self.photo)],
        }

    def tearDown(self):
        self.temp.cleanup()

    def test_valid_item_requires_real_image_path_and_https_listing(self):
        result = CUTTER.validate_follower_product(dict(self.product))
        self.assertEqual(result["title"], "Vintage Camera")
        self.assertEqual(result["price"], 48.5)
        self.assertEqual(len(result["stills"]), 1)

    def test_no_photo_and_non_https_listing_fail_closed(self):
        for update, expected in [({"stills": []}, "No real item photos"),
                                 ({"store_link": "http://shop.example/item"}, "HTTPS store listing URL")]:
            candidate = {**self.product, **update}
            with self.assertRaisesRegex(ValueError, expected):
                CUTTER.validate_follower_product(candidate)

    def test_missing_photo_and_invalid_price_fail_closed(self):
        missing = {**self.product, "stills": [str(pathlib.Path(self.temp.name) / "missing.jpg")]}
        with self.assertRaisesRegex(ValueError, "photo is missing"):
            CUTTER.validate_follower_product(missing)
        with self.assertRaisesRegex(ValueError, "positive saved price"):
            CUTTER.validate_follower_product({**self.product, "price": 0})

    def test_base_set_2_charizard_and_card_4_of_130_are_blocked(self):
        for title in ("Base Set 2 Charizard", "Charizard Holo 4/130"):
            with self.subTest(title=title), self.assertRaisesRegex(ValueError, "blocked"):
                CUTTER.validate_follower_product({**self.product, "title": title})

    def test_cc0_library_track_has_recorded_commercial_license(self):
        track_path, manifest = CUTTER.read_music_library_manifest()
        self.assertTrue(pathlib.Path(track_path).is_file())
        self.assertEqual(manifest["license"], "CC0-1.0")
        self.assertTrue(manifest["commercialUseAllowed"])
        self.assertTrue((CUTTER.MUSIC_LIBRARY_DIR and pathlib.Path(CUTTER.MUSIC_LIBRARY_DIR, manifest["licenseFile"]).is_file()))

    def test_vertical_output_contract_is_18_seconds_at_24_fps(self):
        self.assertEqual((CUTTER.FOLLOWER_WIDTH, CUTTER.FOLLOWER_HEIGHT), (1080, 1920))
        self.assertEqual(CUTTER.FOLLOWER_DURATION_SECONDS, 18)
        self.assertEqual(CUTTER.FOLLOWER_FPS, 24)


if __name__ == "__main__":
    unittest.main(verbosity=2)
