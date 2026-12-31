"""Writes the zoomed film. The original is only read."""
from __future__ import annotations

import subprocess
from fractions import Fraction
from pathlib import Path
from typing import Callable

import av
import cv2
import numpy as np

from .analyze import UNITS, frames

SIZE = (1280, 720)


def zoomed(picture: np.ndarray, crop: np.ndarray, size: tuple[int, int] = SIZE) -> np.ndarray:
    ratio = picture.shape[1] / UNITS
    x, y, w = crop * ratio
    k = size[0] / w
    m = np.array([[k, 0, size[0] / 2 - x * k], [0, k, size[1] / 2 - y * k]])
    out = cv2.warpAffine(picture, m, size, flags=cv2.INTER_CUBIC if k > 1 else cv2.INTER_AREA, borderMode=cv2.BORDER_REPLICATE)
    return cv2.addWeighted(out, 1.35, cv2.GaussianBlur(out, (0, 0), 1.6), -.35, 0) if k > 1 else out


def render(film: str, out: str, times: np.ndarray, crops: np.ndarray, start: float = 0, stop: float | None = None,
           progress: Callable[[float], None] | None = None) -> None:
    """Keeps every picture at its own time, so plays, taps and sound line up with the wide film."""
    silent = Path(out).with_suffix(".silent.mp4")
    clock = Fraction(1, 90000)
    try:
        with av.open(str(silent), "w") as box:
            stream = box.add_stream("libx264", rate=30, options={"preset": "veryfast", "crf": "24", "maxrate": "4M", "bufsize": "8M"})
            stream.codec_context.width, stream.codec_context.height = SIZE
            stream.codec_context.pix_fmt = "yuv420p"
            stream.codec_context.time_base = clock
            stream.codec_context.gop_size = 60
            last = -1
            for n, (t, frame) in enumerate(frames(film, start, stop)):
                crop = np.array([np.interp(t, times, crops[:, k]) for k in range(3)])
                picture = av.VideoFrame.from_ndarray(zoomed(frame.to_ndarray(format="bgr24"), crop), format="bgr24")
                pts = max(last + 1, round((t - start) * 90000))
                picture.pts, picture.time_base, last = pts, clock, pts
                box.mux(stream.encode(picture))
                if progress and n % 200 == 0:
                    progress(t)
            box.mux(stream.encode())
        cut = (["-ss", str(start)] if start else []) + (["-t", str(stop - start)] if stop is not None else [])
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(silent), *cut, "-i", film, "-map", "0:v:0", "-map", "1:a:0?",
                        "-c:v", "copy", "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-movflags", "+faststart", out], check=True)
    finally:
        silent.unlink(missing_ok=True)
