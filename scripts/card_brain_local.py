#!/usr/bin/env python3
"""Local CPU-only DINOv2/FAISS-style image retrieval for Card Brain.

Requires an operator-supplied ONNX export and locally built TCGdex catalog
index. This file downloads no model/card data and never sends user photos over
network. OCR uses the local tesseract executable when installed.
"""
import json
import os
import re
import subprocess
import sys


def env_path(name):
    value = os.environ.get(name)
    return os.path.abspath(os.path.expanduser(value)) if value else None


def ocr_image(image_path):
    try:
        result = subprocess.run([os.environ.get('CARD_BRAIN_TESSERACT', 'tesseract'), image_path, 'stdout', '--psm', '6'], check=False, capture_output=True, text=True, timeout=45)
        return result.stdout if result.returncode == 0 else ''
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return ''


def normalize_number(value):
    value = re.sub(r'\s+', '', str(value or '')).upper()
    match = re.fullmatch(r'([A-Z]*)([0-9]+)', value)
    if match:
        return match.group(1) + str(int(match.group(2)))
    return value or None


def extract_number(text):
    patterns = [r'(?<![A-Za-z0-9])([A-Z]{0,4}[0-9]{1,4})\s*/\s*([A-Z]{0,4}[0-9]{1,4})(?![A-Za-z0-9])', r'(?<![A-Za-z0-9])([A-Z]{0,4}[0-9]{1,4})\s*[-–]\s*([0-9]{1,4})(?![A-Za-z0-9])']
    for pattern in patterns:
        match = re.search(pattern, text or '', re.IGNORECASE)
        if match:
            return {'number': normalize_number(match.group(1)), 'total': normalize_number(match.group(2))}
    return None


def observed_variant(text):
    text = (text or '').upper()
    result = {}
    # Only explicit readable markings are asserted. Surface foiling is not
    # inferred from the embedding and remains unknown for manual review.
    if re.search(r'\bREVERSE\s+HOLO\b', text):
        result['variant'] = 'reverse holo'
        result['reverseHolo'] = True
    elif re.search(r'\bHOLO(?:GRAPHIC)?\b', text):
        result['variant'] = 'holo'
        result['holo'] = True
    if re.search(r'\b1ST\s+EDITION\b', text):
        result['edition'] = '1st edition'
    elif re.search(r'\bSHADOWLESS\b', text):
        result['variant'] = result.get('variant') or 'shadowless'
    if re.search(r'\bPROMO\s+STAMP\b', text):
        result['variant'] = result.get('variant') or 'promo stamp'
        result['promoStamp'] = True
    elif re.search(r'\bPROMO(?:TIONAL)?\b', text):
        result['variant'] = result.get('variant') or 'promo'
    return result


def load_embedder(model_path):
    import numpy as np
    import onnxruntime as ort
    from PIL import Image
    session = ort.InferenceSession(model_path, providers=['CPUExecutionProvider'])
    input_meta = session.get_inputs()[0]
    shape = input_meta.shape
    size = int(os.environ.get('CARD_BRAIN_IMAGE_SIZE', '518'))
    if len(shape) == 4 and isinstance(shape[-1], int) and shape[-1] > 32:
        size = shape[-1]
    def embed(image_path):
        image = Image.open(image_path).convert('RGB').resize((size, size), Image.Resampling.BICUBIC)
        pixels = np.asarray(image, dtype=np.float32) / 255.0
        mean = np.asarray([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.asarray([0.229, 0.224, 0.225], dtype=np.float32)
        tensor = ((pixels - mean) / std).transpose(2, 0, 1)[None, ...].astype(np.float32)
        result = session.run(None, {input_meta.name: tensor})[0]
        if result.ndim == 3:
            result = result[:, 0, :]  # DINOv2 CLS token; export must expose token embeddings.
        vector = result.reshape(-1).astype(np.float32)
        norm = float(np.linalg.norm(vector))
        if norm <= 0:
            raise ValueError('The ONNX model returned an empty image embedding.')
        return vector / norm
    return embed


def identify(image_path):
    import numpy as np
    model_path = env_path('CARD_BRAIN_MODEL_PATH')
    index_path = env_path('CARD_BRAIN_INDEX_PATH')
    if not model_path or not os.path.isfile(model_path):
        return {'error': 'DINOv2 ONNX model is not configured at CARD_BRAIN_MODEL_PATH.'}
    if not index_path or not os.path.isfile(index_path):
        return {'error': 'TCGdex image index is not configured at CARD_BRAIN_INDEX_PATH.'}
    try:
        with np.load(index_path, allow_pickle=False) as catalog:
            vectors = catalog['vectors'].astype(np.float32)
            records = json.loads(str(catalog['records'].item()))
    except Exception as exc:
        return {'error': 'Card catalog index could not be loaded: ' + str(exc)[:180]}
    if not len(records) or len(records) != len(vectors):
        return {'error': 'Card catalog index is empty or inconsistent.'}
    front_text = ocr_image(image_path)
    back_text = ocr_image(sys.argv[3]) if len(sys.argv) > 3 else ''
    text = '\n'.join(part for part in (front_text, back_text) if part)
    front_number, back_number = extract_number(front_text), extract_number(back_text)
    number_conflict = bool(front_number and back_number and front_number != back_number)
    number = back_number or front_number
    variants = observed_variant(text)
    try:
        query = load_embedder(model_path)(image_path)
        try:
            import faiss
            index = faiss.IndexFlatIP(vectors.shape[1])
            index.add(np.ascontiguousarray(vectors))
            faiss_scores, faiss_ids = index.search(query.reshape(1, -1).astype(np.float32), min(100, len(records)))
            visual_rank = {int(card_idx): float(score) for score, card_idx in zip(faiss_scores[0], faiss_ids[0]) if card_idx >= 0}
        except ImportError:
            # Exact flat inner-product search is the same cosine-ranking
            # operation used by FAISS IndexFlatIP on normalized vectors.
            visual_rank = {idx: float(score) for idx, score in enumerate(vectors @ query)}
    except Exception as exc:
        return {'error': 'Local DINOv2 inference failed: ' + str(exc)[:180]}
    # OCR is a tie-breaker, not an identity source: exact number gives a
    # bounded rerank bonus and is exposed separately for operator review.
    reranked = []
    for idx, score in visual_rank.items():
        row = records[idx]
        number_match = bool(number and normalize_number(row.get('number')) == number.get('number'))
        set_totals = {normalize_number(row.get('setCardCountOfficial')), normalize_number(row.get('setCardCountTotal'))}
        total_match = not number or not number.get('total') or number.get('total') in set_totals
        exact = number_match and total_match
        reranked.append((float(score) + (0.12 if exact else 0.0), float(score), exact, row))
    reranked.sort(key=lambda item: item[0], reverse=True)
    picks = []
    for rank, (_, score, exact, row) in enumerate(reranked[:3]):
        next_score = reranked[rank + 1][1] if rank + 1 < len(reranked) else -1.0
        fields = {
            'cardGame': 'Pokémon TCG', 'set': row.get('setName'), 'cardNumber': str(row.get('number')) if row.get('number') is not None else None,
            'name': row.get('name'), 'player': None, 'language': None, 'variant': None, 'holo': None, 'reverseHolo': None, 'edition': None, 'promoStamp': None,
            'frontOcrText': front_text or None, 'backOcrText': back_text or None,
        }
        if rank == 0:
            fields.update(variants)
        picks.append({'cardId': row.get('id'), 'fields': fields, 'similarity': score, 'margin': score - next_score, 'ocrNumberMatch': exact})
    return {
        'candidates': picks,
        'setNumberOcr': {'set': None, 'number': number.get('number') if number else None, 'setTotal': number.get('total') if number else None},
        'frontBackNumberConflict': number_conflict,
        'evidence': {'method': 'DINOv2-small ONNX CPU embedding cosine search with exact collector-number OCR tie-breaker', 'similarityIsProbability': False, 'ocrAvailable': bool(text), 'frontBackNumberConflict': number_conflict, 'variantEvidence': variants, 'catalogLanguage': 'en'},

    }


def main():
    if len(sys.argv) not in (3, 4) or sys.argv[1] != 'identify':
        print(json.dumps({'error': 'Usage: card_brain_local.py identify PHOTO'}))
        return 2
    try:
        result = identify(sys.argv[2])
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({'error': 'Local inference error: ' + str(exc)[:250]}))
        return 0


if __name__ == '__main__':
    sys.exit(main())
