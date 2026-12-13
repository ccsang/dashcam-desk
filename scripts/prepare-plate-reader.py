"""Prepare a local recognition-only ONNX model from the pinned GPL source.

Setup operation only: never called by the application, never downloads models.
"""
import argparse
import ast
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil

SOURCE = 'https://github.com/we0091234/Chinese_license_plate_detection_recognition'
REVISION = '670b765c09fff11850a7b1c542787ad66c24ae50'
HASHES = {
    'LICENSE': 'c3bc1fd94148c28485e8bab1d5a28edbc8e3870f2bd9be7127c68c8b7a0ea5df',
    'plate_recognition/plateNet.py': '96aeb88788e0b8d1de18636683d012f1a6eead13a4ff136ea92d3e8696c1fb54',
    'plate_recognition/plate_rec.py': 'ef2b6b1d9bc06c5957a5acc222d8f62b392dcfcfb32cc4169cb221bfeb9f84cd',
    'weights/plate_rec_color.pth': '786833c12c05aaaabf62db4e1acc94a83f72891c79ad22c1809389b26d802187',
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-root', required=True)
    parser.add_argument('--output', required=True, help='New local model directory, outside app bundle')
    args = parser.parse_args()
    source = Path(args.source_root).resolve()
    for name, expected in HASHES.items():
        if hashlib.sha256((source / name).read_bytes()).hexdigest() != expected:
            raise ValueError('Unreviewed source/model: ' + name)
    characters = None
    tree = ast.parse((source / 'plate_recognition/plate_rec.py').read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'plateName' for t in node.targets):
            characters = ast.literal_eval(node.value)
    if not isinstance(characters, str) or not characters.startswith('#京沪津'):
        raise ValueError('Unexpected character dictionary')
    import torch
    import numpy as np
    import onnxruntime as ort
    torch.set_num_threads(4)
    spec = importlib.util.spec_from_file_location('pinned_plate_net', source / 'plate_recognition/plateNet.py')
    net = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(net)
    checkpoint = torch.load(source / 'weights/plate_rec_color.pth', map_location='cpu', weights_only=True)
    model = net.myNet_ocr_color(num_classes=len(characters), export=True, cfg=checkpoint['cfg'], color_num=5)
    model.load_state_dict(checkpoint['state_dict'], strict=True)
    model.eval()
    class RecognitionOnly(torch.nn.Module):
        def __init__(self, reader):
            super().__init__()
            self.reader = reader
        def forward(self, image):
            return self.reader(image)[0]
    wrapper = RecognitionOnly(model).eval()
    output = Path(args.output).resolve()
    output.mkdir(parents=True, exist_ok=False)
    model_path = output / 'plate-rec.onnx'
    example = torch.linspace(-1, 1, 3 * 48 * 168).reshape(1, 3, 48, 168)
    with torch.inference_mode():
        torch.onnx.export(wrapper, example, str(model_path), opset_version=17, dynamo=False,
                          input_names=['image'], output_names=['logits'])
        expected = wrapper(example).numpy()
    session = ort.InferenceSession(str(model_path), providers=['CPUExecutionProvider'])
    actual = session.run(None, {'image': example.numpy()})[0]
    np.testing.assert_allclose(actual, expected, rtol=1e-4, atol=1e-4)
    model_hash = hashlib.sha256(model_path.read_bytes()).hexdigest()
    manifest = {
        'schemaVersion': 1, 'modelId': 'we0091234-plate-rec-color-v1',
        'modelFile': model_path.name, 'modelSha256': model_hash,
        'characters': characters, 'inputSize': [168, 48], 'mean': .588, 'std': .193,
        'source': SOURCE, 'sourceRevision': REVISION, 'license': 'GPL-3.0',
        'sourceHashes': HASHES, 'exporterSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'exportParityMaxAbs': float(np.abs(actual - expected).max()),
    }
    (output / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    shutil.copyfile(source / 'LICENSE', output / 'LICENSE')
    for name in ['plate_recognition/plateNet.py', 'plate_recognition/plate_rec.py']:
        target = output / 'source' / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / name, target)
    print(json.dumps({'modelSha256': model_hash, 'bytes': model_path.stat().st_size,
                      'parityMaxAbs': manifest['exportParityMaxAbs'], 'license': manifest['license']}))


if __name__ == '__main__':
    main()
