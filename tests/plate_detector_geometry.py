"""Coverage regression without models, OpenCV, or private source media."""
import importlib.util
import math
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('plate_detector', Path(__file__).resolve().parents[1] / 'scripts/hyperlpr-json.py')
detector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(detector)


class Image:
    def __init__(self, width, height, x=0, y=0):
        self.shape = (height, width, 3)
        self.x, self.y = x, y

    def __getitem__(self, slices):
        y, x = slices
        return Image(x.stop-x.start, y.stop-y.start, self.x+x.start, self.y+y.start)


class CoverageTests(unittest.TestCase):
    def test_full_height_and_edges_reach_original_pixel_detector(self):
        image = Image(1920, 1080)
        # Small targets vanish in the detector's full-frame resize; only a tile
        # with the complete original-pixel plate can detect them in this fixture.
        targets = [('粤B10001', 10, 5), ('粤B10002', 1890, 1060), ('粤B10003', 630, 630)]

        def catcher(crop):
            if max(crop.shape[:2]) > 640:
                return []
            return [(text, .95, 0, [x-crop.x, y-crop.y, x-crop.x+25, y-crop.y+12])
                    for text, x, y in targets
                    if crop.x <= x and crop.y <= y and x+25 <= crop.x+crop.shape[1] and y+12 <= crop.y+crop.shape[0]]

        readings = detector.recognize_image(image, catcher)
        self.assertEqual({r['text'] for r in readings}, {t[0] for t in targets})
        for r in readings:
            target = next(t for t in targets if t[0] == r['text'])
            self.assertAlmostEqual(r['box']['x'], target[1]/1920)
            self.assertAlmostEqual(r['box']['y'], 1-(target[2]+12)/1080)

    def test_overlapping_tiles_cover_boundary_plates_in_portrait_and_4k_sources(self):
        for width, height in [(3840, 2160), (1080, 1920), (641, 641), (320, 180)]:
            regions = detector.detection_regions(width, height)
            self.assertEqual(len(regions), len(set(regions)))
            self.assertIn((0, 0, width, height), regions)
            tiles = [r for r in regions if r[2]-r[0] <= 640 and r[3]-r[1] <= 640]
            for x in range(0, max(1, width-159), 79):
                for y in range(0, max(1, height-79), 39):
                    right, bottom = min(width, x+160), min(height, y+80)
                    self.assertTrue(any(a <= x and b <= y and c >= right and d >= bottom for a, b, c, d in tiles))
            self.assertTrue(all(0 <= a < c <= width and 0 <= b < d <= height for a, b, c, d in regions))

    def test_small_crop_is_scanned_once_and_invalid_outputs_are_rejected(self):
        self.assertEqual(detector.detection_regions(120, 40), [(0, 0, 120, 40)])
        outputs = [('粤B12345', .9, 0, [1, 1, 80, 20]),
                   ('粤B54321', float('nan'), 0, [1, 1, 80, 20]),
                   ('粤B54321', .9, 0, [float('nan'), 1, 80, 20]),
                   ('粤B54321', .9, 0, [-1, 1, 80, 20]),
                   ('粤B54321', 1.1, 0, [1, 1, 80, 20])]
        result = detector.recognize_image(Image(120, 40), lambda _: outputs)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['text'], '粤B12345')
        self.assertTrue(all(map(math.isfinite, result[0]['box'].values())))

    def test_partial_and_weak_reads_retain_geometry_without_becoming_accepted_plates(self):
        regions = []
        outputs = [('粤B12', .95, 0, [1, 1, 80, 20]), ('粤B12345', .55, 0, [1, 1, 80, 20])]
        accepted = detector.recognize_image(Image(120, 40), lambda _: outputs, regions)
        self.assertEqual(accepted, [])
        self.assertEqual(len(regions), 2)
        self.assertEqual(regions[0]['text'], '粤B12')

    def test_detector_only_regions_survive_upstream_discarding_short_or_empty_ocr(self):
        calls = []

        class Pipeline:
            def detector(self, image):
                calls.append(image)
                return [[1, 1, 80, 20, .93]]

        class Catcher:
            pipeline = Pipeline()

            def __call__(self, image):
                self.pipeline.detector(image)
                return []  # HyperLPR's pipeline discards empty and short OCR.

        regions = []
        accepted = detector.recognize_image(Image(120, 40), detector.LocalizedCatcher(Catcher()), regions)
        self.assertEqual(accepted, [])
        self.assertEqual(len(calls), 1)  # No second detector inference for geometry.
        self.assertEqual(len(regions), 1)
        self.assertEqual(regions[0]['text'], '')
        self.assertEqual(regions[0]['confidence'], 0)
        self.assertEqual(regions[0]['detectionConfidence'], .93)


if __name__ == '__main__':
    unittest.main()
