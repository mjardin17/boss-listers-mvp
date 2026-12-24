#!/usr/bin/env python3
"""
scripts/bg_remove_service.py
Free LOCAL background removal for Boss Listers Photo Studio (Step 1).

Uses the `rembg` package (MIT) with an Apache-2.0 model:
  - isnet-general-use (default)
  - u2net (alternative, set REMBG_MODEL=u2net or pass --model u2net)
The model downloads ONCE on first use into rembg's cache (~/.u2net) and is
then reused. CPU-only: no GPU required (works in ~8GB RAM).

BRIA RMBG models are deliberately NOT allowed here: their license bars
commercial use.

Only the background is removed: source RGB pixels are passed through
unchanged; rembg only supplies the alpha mask. The item itself is never
altered besides the cutout.

Setup (once):
  pip install -r scripts/requirements-bg-removal.txt

Usage:
  1. HTTP sidecar (model stays loaded between requests):
       python scripts/bg_remove_service.py --serve --port 8765
       POST /remove-bg  {"input_path": "...", "output_path": "..."}
       POST /remove-bg  {"image_base64": "...", "output_path": "..."}
       GET  /health     -> {"status": "ok", "engine": ..., "model": ...}

  2. One-shot CLI (what lib/backgroundRemoval.js spawns by default):
       python scripts/bg_remove_service.py --input in.jpg --output out.png
"""

import sys
import os
import time
import json
import base64
import argparse
from pathlib import Path
from http.server import HTTPServer, BaseHTTPRequestHandler

# Commercial-use-safe models only (Apache-2.0). Never add BRIA RMBG here.
ALLOWED_MODELS = ("isnet-general-use", "u2net")
DEFAULT_MODEL = "isnet-general-use"

_SESSION = None
_SESSION_MODEL = None


def resolve_model(requested=None):
    """Requested model > REMBG_MODEL env > default. Reject non-allowed models."""
    model = (requested or os.environ.get("REMBG_MODEL") or DEFAULT_MODEL).strip()
    if model not in ALLOWED_MODELS:
        raise ValueError(
            f"Model '{model}' is not allowed. Use one of: {', '.join(ALLOWED_MODELS)} "
            "(free local Apache-2.0 models; BRIA RMBG is not permitted for commercial use)."
        )
    return model


def get_session(model):
    """Create (once, lazily) and cache the rembg inference session."""
    global _SESSION, _SESSION_MODEL
    if _SESSION is None or _SESSION_MODEL != model:
        from rembg import new_session

        _SESSION = new_session(model_name=model)
        _SESSION_MODEL = model
    return _SESSION


def process_cutout(input_path, output_path, model=None):
    """Run local rembg cutout; return coverage stats. RGB pixels untouched."""
    from PIL import Image
    import numpy as np
    from rembg import remove

    model = resolve_model(model)
    input_path = Path(input_path).resolve()
    output_path = Path(output_path).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)

    start_time = time.time()
    source_bytes = input_path.read_bytes()
    # only_mask=False: rembg applies its mask to the ORIGINAL RGB pixels.
    cutout_bytes = remove(source_bytes, session=get_session(model), only_mask=False)
    if not cutout_bytes:
        raise RuntimeError("rembg returned an empty cutout")
    output_path.write_bytes(cutout_bytes)
    elapsed = round(time.time() - start_time, 2)

    with Image.open(output_path) as img:
        rgba = img.convert("RGBA")
        width, height = rgba.size
        alpha = np.array(rgba.split()[-1])
        total_pixels = int(alpha.size)
        foreground_pixels = int(np.count_nonzero(alpha > 128))
        any_alpha_pixels = int(np.count_nonzero(alpha > 10))
        coverage_pct = round((foreground_pixels / total_pixels) * 100, 2) if total_pixels else 0.0
        loose_coverage_pct = round((any_alpha_pixels / total_pixels) * 100, 2) if total_pixels else 0.0

    return {
        "ok": True,
        "engine": "rembg (local, free)",
        "model": model,
        "input_path": str(input_path),
        "output_path": str(output_path),
        "width": width,
        "height": height,
        "elapsed_sec": elapsed,
        "foreground_pixels": foreground_pixels,
        "total_pixels": total_pixels,
        "coverage_pct": coverage_pct,
        "loose_coverage_pct": loose_coverage_pct,
    }


class BgRemoveHandler(BaseHTTPRequestHandler):
    def _send_json(self, status, payload):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(json.dumps(payload).encode("utf-8"))

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            try:
                model = resolve_model()
            except ValueError:
                model = DEFAULT_MODEL
            self._send_json(200, {"status": "ok", "engine": "rembg (local, free)", "model": model})
        else:
            self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        if self.path != "/remove-bg":
            return self._send_json(404, {"error": "Not found"})

        try:
            content_length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(content_length).decode("utf-8"))

            input_path = body.get("input_path")
            image_base64 = body.get("image_base64")
            output_path = body.get("output_path")
            model = body.get("model")

            if not output_path:
                output_path = Path("public/cutouts") / f"cutout-{int(time.time()*1000)}.png"

            output_path = Path(output_path)
            output_path.parent.mkdir(parents=True, exist_ok=True)

            if image_base64:
                temp_in = output_path.parent / f"temp-{int(time.time()*1000)}.jpg"
                with open(temp_in, "wb") as f:
                    f.write(base64.b64decode(image_base64))
                input_path = temp_in

            if not input_path or not Path(input_path).exists():
                return self._send_json(400, {"ok": False, "error": f"Input file not found: {input_path}"})

            result = process_cutout(input_path, output_path, model=model)

            try:
                rel = Path(output_path).resolve().relative_to(Path("public").resolve())
                result["url"] = f"/{rel.as_posix()}"
            except Exception:
                result["url"] = f"/cutouts/{Path(output_path).name}"

            self._send_json(200, result)

        except Exception as e:
            self._send_json(500, {"ok": False, "error": str(e)})


def main():
    parser = argparse.ArgumentParser(description="Boss Listers free local rembg background removal")
    parser.add_argument("--serve", action="store_true", help="Run HTTP sidecar server")
    parser.add_argument("--port", type=int, default=8765, help="Port to listen on")
    parser.add_argument("--input", type=str, help="Input image path for CLI run")
    parser.add_argument("--output", type=str, help="Output PNG path for CLI run")
    parser.add_argument("--model", type=str, help=f"rembg model: {', '.join(ALLOWED_MODELS)} (default {DEFAULT_MODEL}, or REMBG_MODEL env)")

    args = parser.parse_args()

    if args.serve:
        model = resolve_model(args.model)
        server = HTTPServer(("127.0.0.1", args.port), BgRemoveHandler)
        print(f"[bg_remove_service] rembg (local, free) model={model} on http://127.0.0.1:{args.port}")
        server.serve_forever()
    elif args.input and args.output:
        res = process_cutout(args.input, args.output, model=args.model)
        print(json.dumps(res, indent=2))
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
