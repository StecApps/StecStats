"""Writes the zoomed film. The original is only read."""
from __future__ import annotations

from fractions import Fraction
from pathlib import Path
from typing import Callable, Iterator

import av
import cv2
import numpy as np

from .analyze import UNITS, frames

SIZE = (1280, 720)
RATE = 48000    # sound samples a second


def zoomed(picture: np.ndarray, crop: np.ndarray, size: tuple[int, int] = SIZE) -> np.ndarray:
    ratio = picture.shape[1] / UNITS
    x, y, w = crop[:3] * ratio
    k = size[0] / w
    turn = k * np.array([[np.cos(crop[3]), -np.sin(crop[3])], [np.sin(crop[3]), np.cos(crop[3])]])
    m = np.c_[turn, np.array(size) / 2 - turn @ (x, y)]
    out = cv2.warpAffine(picture, m, size, flags=cv2.INTER_CUBIC if k > 1 else cv2.INTER_AREA, borderMode=cv2.BORDER_REPLICATE)
    return cv2.addWeighted(out, 1.35, cv2.GaussianBlur(out, (0, 0), 1.6), -.35, 0) if k > 1 else out


def render(film: str, out: str, times: np.ndarray, crops: np.ndarray, start: float = 0, stop: float | None = None,
           progress: Callable[[float], None] | None = None) -> None:
    """Keeps every picture at its own time, so plays, taps and sound line up with the wide film."""
    silent = Path(out).with_suffix(".silent.mp4")
    clock = Fraction(1, 90000)
    try:
        with av.open(str(silent), "w") as box:
            stream = box.add_stream("libx264", rate=30, options={"preset": "veryfast", "crf": "28"})
            stream.codec_context.width, stream.codec_context.height = SIZE
            stream.codec_context.pix_fmt = "yuv420p"
            stream.codec_context.time_base = clock
            stream.codec_context.gop_size = 60
            last = -1
            for n, (t, frame) in enumerate(frames(film, start, stop)):
                crop = np.array([np.interp(t, times, crops[:, k]) for k in range(4)])
                picture = av.VideoFrame.from_ndarray(zoomed(frame.to_ndarray(format="bgr24"), crop), format="bgr24")
                pts = max(last + 1, round((t - start) * 90000))
                picture.pts, picture.time_base, last = pts, clock, pts
                box.mux(stream.encode(picture))
                if progress and n % 200 == 0:
                    progress(t)
            box.mux(stream.encode())
        _add_sound(silent, film, out, start, stop)
    finally:
        silent.unlink(missing_ok=True)


def _add_sound(silent: Path, film: str, out: str, start: float, stop: float | None) -> None:
    """Puts the film's own sound under the new pictures, and the index first so it starts playing at once."""
    with av.open(str(silent)) as pictures, av.open(film) as source, \
            av.open(out, "w", options={"movflags": "+faststart"}) as box:
        shown = pictures.streams.video[0]
        video = box.add_stream_from_template(shown)
        sound: Iterator[av.Packet] = iter(())
        if source.streams.audio:
            audio = box.add_stream("aac", rate=RATE, layout="stereo")
            audio.codec_context.bit_rate = 96000
            sound = _sound(source, audio, start, stop)
        # Both go in side by side, in time order, so nothing big waits in memory.
        waiting = next(sound, None)
        for packet in pictures.demux(shown):
            if packet.dts is None:
                continue
            while waiting is not None and waiting.dts * waiting.time_base <= packet.dts * packet.time_base:
                box.mux(waiting)
                waiting = next(sound, None)
            packet.stream = video
            box.mux(packet)
        while waiting is not None:
            box.mux(waiting)
            waiting = next(sound, None)


def _sound(source, audio, start: float, stop: float | None) -> Iterator[av.Packet]:
    """The film's sound from `start`, as AAC. Missing stretches become silence, so it never slides off the picture."""
    stream = source.streams.audio[0]
    zero = (source.start_time or 0) / av.time_base
    if start > 0:
        source.seek(int((start + zero) * av.time_base))
    graph = None
    for frame in source.decode(stream):
        if frame.time is None or frame.time - zero < start:
            continue
        if stop is not None and frame.time - zero >= stop:
            break
        if graph is None:
            graph = av.filter.Graph()
            graph.link_nodes(
                graph.add_abuffer(sample_rate=frame.sample_rate, format=frame.format.name, layout=frame.layout.name, time_base=Fraction(1, 90000)),
                graph.add("aresample", f"{RATE}:async={RATE}:first_pts=0"),
                graph.add("aformat", f"sample_fmts=fltp:channel_layouts=stereo:sample_rates={RATE}"),
                graph.add("asetnsamples", "1024:p=0"),
                graph.add("abuffersink")).configure()
        at = round((frame.time - zero - start) * 90000)
        frame.pts, frame.time_base = at, Fraction(1, 90000)
        graph.push(frame)
        yield from _encoded(graph, audio)
    if graph is not None:
        graph.push(None)
        yield from _encoded(graph, audio)
        yield from audio.encode()


def _encoded(graph, audio) -> Iterator[av.Packet]:
    while True:
        try:
            frame = graph.pull()
        except (av.BlockingIOError, av.EOFError):
            return
        yield from audio.encode(frame)
