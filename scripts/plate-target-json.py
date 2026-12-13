"""Offline supplemental reading of explicit source-frame rectangles; no detector.

The model is installed separately. Outputs are candidates, never confirmation.
Input boxes use normalized top-left coordinates; observations follow Vision's
bottom-left convention for the existing source geometry adapter.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path


def crop_box(image, box):
    height, width = image.shape[:2]
    x, y, w, h = (box[key] for key in ['x', 'y', 'width', 'height'])
    if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in [x, y, w, h]):
        raise ValueError('Invalid rectangle')
    if min(x, y) < 0 or min(w, h) <= 0 or x + w > 1.000001 or y + h > 1.000001:
        raise ValueError('Rectangle outside source')
    left, top = int(x * width), int(y * height)
    right, bottom = min(width, int((x + w) * width + 1e-6)), min(height, int((y + h) * height + 1e-6))
    if right - left < 2 or bottom - top < 2:
        raise ValueError('Rectangle too small')
    return image[top:bottom, left:right], {
        'x': left / width, 'y': 1 - bottom / height,
        'width': (right - left) / width, 'height': (bottom - top) / height,
    }


def decode(logits, characters):
    import numpy as np
    if logits.ndim != 3 or logits.shape[0] != 1 or logits.shape[-1] != len(characters):
        raise ValueError('Model dictionary mismatch')
    values = logits[0]
    values = values - values.max(axis=-1, keepdims=True)
    probabilities = np.exp(values)
    probabilities /= probabilities.sum(axis=-1, keepdims=True)
    indices = probabilities.argmax(axis=-1)
    keep = np.ones(len(indices), dtype=bool)
    keep[1:] = indices[1:] != indices[:-1]
    keep &= indices != 0
    scores = probabilities.max(axis=-1)[keep]
    return ''.join(characters[index] for index in indices[keep]), float(scores.mean()) if scores.size else 0.0


class Reader:
    def __init__(self, directory):
        import onnxruntime as ort
        directory = Path(directory).resolve()
        manifest = json.loads((directory / 'manifest.json').read_text())
        if (manifest.get('schemaVersion') != 1 or manifest.get('modelFile') != 'plate-rec.onnx'
                or manifest.get('inputSize') != [168, 48] or manifest.get('mean') != .588
                or manifest.get('std') != .193 or not isinstance(manifest.get('characters'), str)):
            raise ValueError('Unsupported model manifest')
        model = directory / 'plate-rec.onnx'
        if hashlib.sha256(model.read_bytes()).hexdigest() != manifest['modelSha256']:
            raise ValueError('Model content changed')
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(model), sess_options=options, providers=['CPUExecutionProvider'])
        self.manifest = manifest

    def __call__(self, image):
        import cv2
        import numpy as np
        resized = cv2.resize(image, (168, 48)).astype(np.float32)
        tensor = ((resized / 255 - .588) / .193).transpose(2, 0, 1)[None]
        logits = self.session.run(None, {self.session.get_inputs()[0].name: tensor})[0]
        return decode(logits, self.manifest['characters'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model-dir', required=True)
    parser.add_argument('--requests', required=True)
    args = parser.parse_args()
    import cv2
    import socket
    def offline(*_args, **_kwargs):
        raise OSError('Network disabled for local plate reader')
    socket.create_connection = offline
    requests = json.loads(Path(args.requests).read_text())
    if not isinstance(requests, list) or not 1 <= len(requests) <= 4:
        raise ValueError('Expected at most four source images')
    reader = Reader(args.model_dir)
    results = []
    for request in requests:
        result = {'path': request['path'], 'engine': 'plate-aux', 'observations': []}
        try:
            image = cv2.imread(request['path'])
            if image is None or not isinstance(request.get('boxes'), list) or not 1 <= len(request['boxes']) <= 12:
                raise ValueError('Invalid source or rectangles')
            for box in request['boxes']:
                crop, source_box = crop_box(image, box)
                text, confidence = reader(crop)
                result['observations'].append({'text': text, 'confidence': confidence,
                                               'box': source_box, 'recognitionPass': 'target-rectangle'})
        except Exception as error:
            result['error'] = f'plate_aux_error:{type(error).__name__}'
        results.append(result)
    print(json.dumps(results, ensure_ascii=False, allow_nan=False))


if __name__ == '__main__':
    main()
