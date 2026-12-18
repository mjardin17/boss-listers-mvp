import importlib.util
import pathlib
import unittest

SCRIPT = pathlib.Path(__file__).with_name('card_brain_local.py')
SPEC = importlib.util.spec_from_file_location('card_brain_local', SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class LocalCardBrainOcrTests(unittest.TestCase):
    def test_number_and_set_total_are_read_together(self):
        self.assertEqual(MODULE.extract_number('bottom edge: 4 / 130'), {'number': '4', 'total': '130'})

    def test_alphanumeric_collector_numbers_normalize_leading_zeroes(self):
        self.assertEqual(MODULE.extract_number('TG01/TG30'), {'number': 'TG1', 'total': 'TG30'})

    def test_only_explicit_variant_words_are_reported(self):
        self.assertEqual(MODULE.observed_variant('Reverse Holo promo stamp'), {
            'variant': 'reverse holo', 'reverseHolo': True, 'promoStamp': True,
        })
        self.assertEqual(MODULE.observed_variant('bright reflective card'), {})


if __name__ == '__main__':
    unittest.main(verbosity=2)
