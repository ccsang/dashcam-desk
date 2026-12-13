"""Local-only plate OCR. Model installation is a separate setup operation."""
import json
import math
import re
import sys
from pathlib import Path

pattern = re.compile(r'^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{5,6}$')


class LocalizedCatcher:
    """Capture detector geometry in the same inference; upstream drops short/empty OCR."""
    def __init__(self, catcher):
        self.catcher = catcher
        self.detections = []
        detector = catcher.pipeline.detector

        def detect(image):
            self.detections = detector(image)
            return self.detections

        catcher.pipeline.detector = detect

    def __call__(self, image):
        self.detections = []
        return self.catcher(image)


def axis_origins(length, tile=640, stride=480):
    """Anchor the last tile at the edge instead of leaving a narrow clipped strip."""
    if length <= 0 or not 0 < stride <= tile:
        raise ValueError('Invalid image or tile dimensions')
    last = max(0, length - tile)
    return sorted(set([*range(0, last + 1, stride), last]))


def detection_regions(width, height):
    """Full-frame view for large plates, original-pixel tiles for small plates."""
    regions = [(0, 0, width, height)]
    regions.extend((x, y, min(width, x + 640), min(height, y + 640))
                   for y in axis_origins(height) for x in axis_origins(width))
    return list(dict.fromkeys(regions))


def read_region(image, catcher, region, regions=None):
    height, width = image.shape[:2]
    x, y, right, bottom = region
    crop = image[y:bottom, x:right]
    if min(crop.shape[:2]) < 32:
        return []
    observations = []
    outputs = catcher(crop)
    detected = []
    for detection in getattr(catcher, 'detections', []):
        x1, y1, x2, y2, score = map(float, detection[:5])
        if not all(map(math.isfinite, [x1, y1, x2, y2, score])) or not 0 <= score <= 1 or x1 < 0 or y1 < 0 or x2 > crop.shape[1] or y2 > crop.shape[0] or x2 <= x1 or y2 <= y1:
            continue
        region = {'text': '', 'confidence': 0, 'detectionConfidence': score, 'box': {
            'x': (x+x1)/width, 'y': 1-(y+y2)/height,
            'width': (x2-x1)/width, 'height': (y2-y1)/height}}
        detected.append(region)
        if regions is not None:
            regions.append(region)
    for text, confidence, _, box in outputs:
        if not math.isfinite(float(confidence)) or not 0 <= confidence <= 1:
            continue
        x1, y1, x2, y2 = map(float, box)
        if not all(map(math.isfinite, [x1, y1, x2, y2])) or x1 < 0 or y1 < 0 or x2 > crop.shape[1] or y2 > crop.shape[0] or x2 <= x1 or y2 <= y1:
            continue
        observation = {'text': text, 'confidence': float(confidence), 'box': {
            'x': (x + x1) / width, 'y': 1 - (y + y2) / height,
            'width': (x2 - x1) / width, 'height': (y2 - y1) / height}}
        scores = [r['detectionConfidence'] for r in detected if overlap(r['box'], observation['box']) >= .7]
        if scores:
            observation['detectionConfidence'] = max(scores)
        # Geometry is useful even when recognition is incomplete. It must never
        # enter accepted observations or acquire a guessed prefix/character.
        if regions is not None:
            regions.append(observation)
        if confidence >= .8 and pattern.fullmatch(text):
            observations.append(observation)
    return observations


def recognize_image(image, catcher, regions=None):
    height, width = image.shape[:2]
    observations = []
    for region in detection_regions(width, height):
        observations.extend(read_region(image, catcher, region, regions))
    return observations


def overlap(a, b):
    intersection = max(0, min(a['x']+a['width'], b['x']+b['width'])-max(a['x'], b['x'])) * max(0, min(a['y']+a['height'], b['y']+b['height'])-max(a['y'], b['y']))
    return intersection / max(1e-12, min(a['width']*a['height'], b['width']*b['height']))


def engine_error(error):
    """Return retryable diagnostics without leaking paths or raw engine output."""
    return f'engine_error:{type(error).__name__}'


def refine_conflicts(image, observations, catcher):
    """Reread the original complete region; retain conflicting tile results for review."""
    height, width = image.shape[:2]
    handled = set()
    refined = []
    for index, observation in enumerate(observations):
        if index in handled:
            continue
        group = [i for i, other in enumerate(observations) if overlap(observation['box'], other['box']) >= .7]
        if len({observations[i]['text'] for i in group}) < 2:
            continue
        handled.update(group)
        boxes = [observations[i]['box'] for i in group]
        left = min(b['x'] for b in boxes)
        bottom = min(b['y'] for b in boxes)
        right = max(b['x']+b['width'] for b in boxes)
        top = max(b['y']+b['height'] for b in boxes)
        region = {'x':left, 'y':bottom, 'width':right-left, 'height':top-bottom}
        # Include one plate width/height on each side, using original pixels.
        x0 = max(0, int((left-region['width'])*width))
        y0 = max(0, int((1-top-region['height'])*height))
        x3 = min(width, int((right+region['width'])*width))
        y3 = min(height, int((1-bottom+region['height'])*height))
        crop = image[y0:y3, x0:x3]
        if min(crop.shape[:2]) < 32:
            continue
        for text, confidence, _, box in catcher(crop):
            if not (.8 <= confidence <= 1) or not pattern.fullmatch(text):
                continue
            x1, y1, x2, y2 = map(float, box)
            if not all(map(math.isfinite, [x1, y1, x2, y2])) or x1 < 0 or y1 < 0 or x2 > crop.shape[1] or y2 > crop.shape[0] or x2 <= x1 or y2 <= y1:
                continue
            normalized = {'x':(x0+x1)/width, 'y':1-(y0+y2)/height, 'width':(x2-x1)/width, 'height':(y2-y1)/height}
            if overlap(normalized, region) < .7:
                continue
            refined.append({'text':text, 'confidence':float(confidence), 'box':normalized, 'recognitionPass':'full-region'})
    return refined


def main(paths):
    from importlib.metadata import version
    if version('hyperlpr3') != '0.1.3':
        raise RuntimeError('This detector adapter requires hyperlpr3==0.1.3; install requirements-plate.txt')
    model_dir = Path.home() / '.hyperlpr3' / '20230229' / 'onnx'
    if not all((model_dir / name).is_file() for name in ['y5fu_640x_sim.onnx', 'rpv3_mdict_160_r3.onnx', 'litemodel_cls_96x_r1.onnx']):
        raise RuntimeError('HyperLPR3 models missing; initialize models before analysis')
    import cv2
    import hyperlpr3
    catcher = LocalizedCatcher(hyperlpr3.LicensePlateCatcher(detect_level=hyperlpr3.DETECT_LEVEL_HIGH))
    results = []
    for path in paths:
        try:
            image = cv2.imread(path)
            if image is None:
                raise ValueError('image_unreadable')
            regions = []
            observations = recognize_image(image, catcher, regions)
            result = {'path': path, 'observations': observations, 'regions': regions, 'engine': 'hyperlpr3'}
            try:
                observations.extend(refine_conflicts(image, observations, catcher))
            except Exception as error:
                result['error'] = engine_error(error)
                result['errorSource'] = 'hyperlpr3'
            results.append(result)
        except Exception as error:
            results.append({'path': path, 'observations': [], 'error': engine_error(error), 'errorSource': 'hyperlpr3', 'engine': 'hyperlpr3'})
    print(json.dumps(results, ensure_ascii=False, allow_nan=False))


if __name__ == '__main__':
    main(sys.argv[1:])
