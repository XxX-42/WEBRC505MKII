"""Recheck the stored 5192 panel captures against eng04. Requires PyMuPDF, Pillow and NumPy."""
import hashlib
import io
import json
from pathlib import Path
import sys
from zipfile import ZipFile

import numpy as np
from PIL import Image
import pymupdf


def bitmap(data):
    with Image.open(io.BytesIO(data)) as image:
        pixels = np.asarray(image.convert("L")) > 144
    h, w = pixels.shape
    assert w >= 128 and h >= 64
    return pixels[np.ix_(((np.arange(64) + 0.5) * h / 64).astype(int),
                         ((np.arange(128) + 0.5) * w / 128).astype(int))]


def verify(pdf):
    root = Path(__file__).resolve().parent
    report = json.loads((root / "metrics.json").read_bytes())
    archive = root / "native-captures.zip"
    assert hashlib.sha256(pdf.read_bytes()).hexdigest() == report["source"]["sha256"]
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == report["captureSha256"]
    totals = np.zeros(4, dtype=int)
    with pymupdf.open(pdf) as doc, ZipFile(archive) as shots:
        for key, row in report["screens"].items():
            original = doc.extract_image(int(key))
            assert (original["width"], original["height"]) == (128, 64)
            ref = bitmap(original["image"])
            assert hashlib.sha256(ref.astype("uint8").tobytes()).hexdigest() == row["referenceSha256"], key
            old = bitmap(shots.read(f"before/{key}-128x64.png"))
            assert np.count_nonzero(ref != old) == row["before"]["different"], key
            for width, expected in zip(report["levels"], row["panel"], strict=True):
                live = bitmap(shots.read(f"final/{key}-{width}x{width//2}.png"))
                delta = ref != live
                assert np.count_nonzero(delta) == expected, (key, width)
                if width == 128:
                    assert expected == row["live"]["different"]
                    region = np.zeros(ref.shape, dtype="uint8")
                    for tag, x0, y0, x1, y1 in row["zones"]:
                        region[y0:y1, x0:x1] = tag
                    counts = np.bincount(region[delta], minlength=4)
                    assert counts.tolist() == [row["differentByRegion"][name] for name in
                                               ("outside", "values", "unconfirmed", "structure")], key
                    totals += counts
    print(len(report["screens"]), "screens.", totals.sum(), "different pixels at 128x64.", totals)


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
