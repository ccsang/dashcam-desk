import importlib.util
from pathlib import Path
import unittest
import numpy as np

spec = importlib.util.spec_from_file_location('plate_target', Path(__file__).resolve().parents[1] / 'scripts/plate-target-json.py')
runtime = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runtime)


class PlateTargetRuntimeTests(unittest.TestCase):
    def test_rectangle_is_exact_original_pixels_and_never_wraps_negative_indices(self):
        image = np.arange(30 * 60 * 3, dtype=np.uint16).reshape(30, 60, 3)
        crop, box = runtime.crop_box(image, {'x': .2, 'y': .3, 'width': .5, 'height': .4})
        np.testing.assert_array_equal(crop, image[9:21, 12:42])
        self.assertAlmostEqual(box['y'], .3)
        with self.assertRaises(ValueError):
            runtime.crop_box(image, {'x': -.01, 'y': .3, 'width': .5, 'height': .4})
        with self.assertRaises(ValueError):
            runtime.crop_box(image, {'x': .2, 'y': .3, 'width': float('nan'), 'height': .4})

    def test_ctc_repeated_digits_and_blank_do_not_get_collapsed_together(self):
        characters = '#粤B18'
        sequence = [1, 1, 2, 3, 3, 0, 3, 4, 0, 4]
        logits = np.full((1, len(sequence), len(characters)), -20, dtype=np.float32)
        for index, symbol in enumerate(sequence):
            logits[0, index, symbol] = 20
        text, confidence = runtime.decode(logits, characters)
        self.assertEqual(text, '粤B1188')
        self.assertGreater(confidence, .99)
        with self.assertRaises(ValueError):
            runtime.decode(logits, characters[:-1])


if __name__ == '__main__':
    unittest.main()
