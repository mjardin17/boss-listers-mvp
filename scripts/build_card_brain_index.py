#!/usr/bin/env python3
"""Build an on-disk TCGdex English image embedding index (nothing is vendored).
Set CARD_BRAIN_CATALOG_DIR to a persistent directory outside the repository.
"""
import concurrent.futures
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = 'https://api.tcgdex.net/v2/en'
USER_AGENT = 'BossListers-CardBrain/1.0 (local catalog index builder)'


def request_json(url):
    request = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, 'Accept': 'application/json'})
    with urllib.request.urlopen(request, timeout=25) as response:
        return json.load(response)


def download_image(record, directory):
    image = record.get('image')
    if not image:
        return None
    image_url = image + '/low.png'
    parsed = urllib.parse.urlparse(image_url)
    if parsed.scheme != 'https' or parsed.hostname != 'assets.tcgdex.net':
        return None
    target = directory / (record['id'].replace('/', '_') + '.png')
    if target.exists() and target.stat().st_size:
        return str(target)
    for attempt in range(3):
        try:
            request = urllib.request.Request(image_url, headers={'User-Agent': USER_AGENT})
            with urllib.request.urlopen(request, timeout=30) as response, target.open('wb') as output:
                output.write(response.read())
            if target.stat().st_size:
                return str(target)
            target.unlink(missing_ok=True)
        except (OSError, urllib.error.URLError):
            target.unlink(missing_ok=True)
            time.sleep(attempt + 1)
    return None


def build():
    import numpy as np
    from PIL import Image
    try:
        import onnxruntime as ort
    except ImportError as exc:
        raise SystemExit('Install requirements-card-brain.txt first: ' + str(exc))
    model = os.path.expanduser(os.environ.get('CARD_BRAIN_MODEL_PATH', ''))
    if not model or not os.path.isfile(model):
        raise SystemExit('Set CARD_BRAIN_MODEL_PATH to the operator-provided DINOv2-small ONNX model.')
    root = pathlib.Path(os.path.expanduser(os.environ.get('CARD_BRAIN_CATALOG_DIR', '~/.local/share/boss-listers/card-brain'))).resolve()
    image_dir = root / 'tcgdex-en-images'
    image_dir.mkdir(parents=True, exist_ok=True)
    print('Fetching TCGdex English set/card metadata…', flush=True)
    sets = request_json(BASE + '/sets')
    rows = []
    for set_stub in sets:
        try:
            set_data = request_json(BASE + '/sets/' + urllib.parse.quote(set_stub['id'], safe=''))
        except Exception as exc:
            print('Skipping unavailable set metadata:', set_stub.get('id'), str(exc)[:100], flush=True)
            continue
        set_info = set_data.get('name') or set_stub.get('name')
        counts = set_data.get('cardCount') or {}
        for card in set_data.get('cards', []):
            card_id = card.get('id')
            if card_id and card.get('image'):
                rows.append({'id': card_id, 'name': card.get('name'), 'number': str(card.get('localId', '')), 'setName': set_info, 'language': 'en', 'setCardCountOfficial': counts.get('official'), 'setCardCountTotal': counts.get('total'), 'image': card.get('image')})
    print(f'Image records: {len(rows)}. Downloading missing images in parallel…', flush=True)
    image_paths = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = {pool.submit(download_image, row, image_dir): row['id'] for row in rows}
        for future in concurrent.futures.as_completed(futures):
            image_paths[futures[future]] = future.result()
    input_meta = None
    session = ort.InferenceSession(model, providers=['CPUExecutionProvider'])
    input_meta = session.get_inputs()[0]
    shape = input_meta.shape
    size = int(os.environ.get('CARD_BRAIN_IMAGE_SIZE', '518'))
    if len(shape) == 4 and isinstance(shape[-1], int) and shape[-1] > 32:
        size = shape[-1]
    mean = np.asarray([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.asarray([0.229, 0.224, 0.225], dtype=np.float32)
    vectors, indexed = [], []
    for index, row in enumerate(rows):
        image_path = image_paths.get(row['id'])
        if not image_path:
            continue
        try:
            pixels = np.asarray(Image.open(image_path).convert('RGB').resize((size, size), Image.Resampling.BICUBIC), dtype=np.float32) / 255.0
            tensor = (((pixels - mean) / std).transpose(2, 0, 1)[None, ...]).astype(np.float32)
            output = session.run(None, {input_meta.name: tensor})[0]
            if output.ndim == 3:
                output = output[:, 0, :]
            vector = output.reshape(-1).astype(np.float32)
            norm = float(np.linalg.norm(vector))
            if not norm:
                continue
            vectors.append(vector / norm)
            indexed.append({key: row.get(key) for key in ('id', 'name', 'number', 'setName', 'language', 'setCardCountOfficial', 'setCardCountTotal')})
        except Exception as exc:
            print(f'Skipping unreadable card image {row["id"]}: {str(exc)[:100]}', flush=True)
        if (index + 1) % 250 == 0:
            print(f'Embedded {index + 1}/{len(rows)}', flush=True)
    if not vectors:
        raise SystemExit('No TCGdex images could be embedded; no empty index was written.')
    output = root / 'tcgdex-en-dinov2-small.npz'
    temporary = output.with_suffix('.npz.tmp')
    with temporary.open('wb') as handle:
        np.savez_compressed(handle, vectors=np.stack(vectors).astype(np.float32), records=np.asarray(json.dumps(indexed, ensure_ascii=False)))
    temporary.replace(output)
    print(f'Index ready: {output} ({len(indexed)} cards). Set CARD_BRAIN_INDEX_PATH={output}', flush=True)
    print('The downloaded TCGdex card images remain in this local data directory; do not redistribute them without rights review.', flush=True)


if __name__ == '__main__':
    import urllib.parse
    build()
