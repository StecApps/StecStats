"""Finds people and the ball in one picture, using YOLOX-s (Apache-2.0)."""
from __future__ import annotations

import hashlib
import os
import urllib.request
from pathlib import Path

import cv2
import numpy as np

MODEL_URL = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx"
MODEL_SHA256 = "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063"
PERSON, BALL = 0, 32


def model_path() -> Path:
    """The model file. Downloaded once, and only used when it is exactly the file we tested."""
    path = Path(os.environ.get("FILM_ZOOM_MODEL") or Path.home() / ".cache" / "film-zoom" / "yolox_s.onnx")
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(".part")
        urllib.request.urlretrieve(MODEL_URL, part)
        part.replace(path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != MODEL_SHA256:
        raise RuntimeError(f"{path} is not the player-finding model this was tested with. Delete it and try again.")
    return path


class Finder:
    """Boxes come back as rows of x1, y1, x2, y2, score, kind in the given picture's own pixels."""

    def __init__(self, path: Path | None = None, size: tuple[int, int] = (736, 1280)):
        import openvino as ov

        self.h, self.w = size
        core = ov.Core()
        model = core.read_model(str(path or model_path()))
        model.reshape([1, 3, self.h, self.w])
        self.net = core.compile_model(model, "CPU", {"PERFORMANCE_HINT": "LATENCY"})
        grids, strides = [], []
        for step in (8, 16, 32):
            y, x = np.mgrid[: self.h // step, : self.w // step]
            grids.append(np.stack([x, y], -1).reshape(-1, 2))
            strides.append(np.full((x.size, 1), step))
        self.grid, self.stride = np.concatenate(grids), np.concatenate(strides)

    def __call__(self, picture: np.ndarray, conf: float = 0.1, overlap: float = 0.6) -> np.ndarray:
        ratio = min(self.w / picture.shape[1], self.h / picture.shape[0])
        small = picture if ratio == 1 else cv2.resize(
            picture, (round(picture.shape[1] * ratio), round(picture.shape[0] * ratio)),
            interpolation=cv2.INTER_AREA if ratio < 1 else cv2.INTER_LINEAR)
        padded = np.full((self.h, self.w, 3), 114, np.uint8)
        padded[: small.shape[0], : small.shape[1]] = small
        out = self.net(padded.transpose(2, 0, 1)[None].astype(np.float32))[0][0]
        rows = []
        for kind in (PERSON, BALL):
            score = out[:, 4] * out[:, 5 + kind]
            keep = score > conf
            if not keep.any():
                continue
            centre = (out[keep, :2] + self.grid[keep]) * self.stride[keep]
            size = np.exp(out[keep, 2:4]) * self.stride[keep]
            boxes, scores = np.c_[centre - size / 2, size] / ratio, score[keep]
            for i in np.array(cv2.dnn.NMSBoxes(boxes.tolist(), scores.tolist(), conf, overlap)).ravel():
                x, y, w, h = boxes[i]
                rows.append((x, y, x + w, y + h, scores[i], kind))
        return np.array(rows, np.float32).reshape(-1, 6)
