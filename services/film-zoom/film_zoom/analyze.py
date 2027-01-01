"""One pass over the film: where people are, what they wear, and how the phone itself moved."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Iterator

import av
import cv2
import numpy as np

from .colors import NAMES, shares, torso

UNITS = 1920.0          # every position is stored as if the picture were 1920 wide
LOOK_WIDTH = 1280       # picture size the finder sees
FLOW_WIDTH = 640        # picture size used to measure the phone's own movement
LOOK_EVERY = 0.12       # seconds between looks for people
FLOW_EVERY = 0.012      # seconds between measurements of the phone's movement: every picture, up to 60 a second


@dataclass
class Look:
    """Everything found at one moment. boxes: x1, y1, x2, y2, score, kind. colors: one row per box."""
    boxes: np.ndarray
    colors: np.ndarray


@dataclass
class Analysis:
    height: float                                   # picture height when it is 1920 wide
    times: np.ndarray                               # seconds, one per measured frame
    moves: np.ndarray                               # (n, 2, 3), previous frame to this one
    looks: list[Look | None] = field(default_factory=list)

    def part(self, start: int, stop: int) -> "Analysis":
        moves = self.moves[start:stop].copy()
        if len(moves):
            moves[0] = np.eye(2, 3)
        return Analysis(self.height, self.times[start:stop], moves, self.looks[start:stop])

    def save(self, path: str) -> None:
        at = [i for i, look in enumerate(self.looks) if look is not None]
        count = [len(self.looks[i].boxes) for i in at]
        np.savez_compressed(
            path, height=self.height, times=self.times, moves=self.moves, at=at, count=count,
            boxes=np.concatenate([self.looks[i].boxes for i in at]) if at else np.zeros((0, 6)),
            colors=np.concatenate([self.looks[i].colors for i in at]) if at else np.zeros((0, len(NAMES))))

    @staticmethod
    def load(path: str) -> "Analysis":
        d = dict(np.load(path))
        looks: list[Look | None] = [None] * len(d["times"])
        end = np.cumsum(d["count"]).astype(int)
        for i, stop, n in zip(d["at"], end, d["count"]):
            looks[int(i)] = Look(d["boxes"][stop - n: stop], d["colors"][stop - n: stop])
        return Analysis(float(d["height"]), d["times"], d["moves"], looks)


def frames(path: str, start: float = 0, stop: float | None = None) -> Iterator[tuple[float, av.VideoFrame]]:
    """Every picture with its own time in seconds, counted from the start of the file.

    Phone and browser recordings are not evenly spaced, so times come from the file and never from a count.
    """
    with av.open(path) as film:
        stream = film.streams.video[0]
        stream.codec_context.thread_type = "AUTO"
        zero = (film.start_time or 0) / av.time_base
        if start > 0:
            film.seek(int((start + zero) * av.time_base))
        for frame in film.decode(stream):
            if frame.time is None:
                continue
            t = frame.time - zero
            if t < start:
                continue
            if stop is not None and t >= stop:
                return
            yield t, frame


def analyze(path: str, finder: Callable[[np.ndarray], np.ndarray], start: float = 0, stop: float | None = None,
            progress: Callable[[float], None] | None = None) -> Analysis:
    times: list[float] = []
    moves: list[np.ndarray] = []
    looks: list[Look | None] = []
    previous = points = None
    last_look = last_flow = -1e9
    boxes = np.zeros((0, 6), np.float32)
    height = 1080.0
    for t, frame in frames(path, start, stop):
        if t - last_flow < FLOW_EVERY:
            continue
        last_flow = t
        look_h = round(frame.height * LOOK_WIDTH / frame.width / 2) * 2
        picture = frame.to_ndarray(format="bgr24", width=LOOK_WIDTH, height=look_h, interpolation="AREA")
        height = frame.height * UNITS / frame.width
        flow_h = round(look_h * FLOW_WIDTH / LOOK_WIDTH)
        gray = cv2.resize(cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY), (FLOW_WIDTH, flow_h), interpolation=cv2.INTER_AREA)
        # Some films hold one picture two or three times. Then there is nothing new to measure.
        repeat = previous is not None and previous.shape == gray.shape and cv2.norm(previous, gray, cv2.NORM_L1) < .3 * gray.size
        move = np.eye(2, 3) if repeat else _phone_move(previous, gray, points)
        look = None
        if t - last_look >= LOOK_EVERY:
            last_look = t
            boxes = finder(picture)
            worn = np.array([shares(torso(picture, b)) for b in boxes], np.float32).reshape(-1, len(NAMES))
            boxes = boxes.copy()
            boxes[:, :4] *= UNITS / LOOK_WIDTH
            look = Look(boxes, worn)
        if not repeat:
            points = _background_points(gray, boxes)
            previous = gray
        times.append(t)
        moves.append(move)
        looks.append(look)
        if progress and len(times) % 200 == 0:
            progress(t)
    return Analysis(height, np.array(times), np.array(moves).reshape(-1, 2, 3), looks)


def _background_points(gray: np.ndarray, boxes: np.ndarray):
    """Spots on the walls and floor, never on people, that show how the phone moves."""
    mask = np.full(gray.shape, 255, np.uint8)
    for x1, y1, x2, y2 in (np.maximum(boxes[:, :4], 0) * FLOW_WIDTH / UNITS).astype(int):
        mask[y1:y2, x1:x2] = 0
    return cv2.goodFeaturesToTrack(gray, 200, 0.01, 9, mask=mask)


def _phone_move(before, after, points) -> np.ndarray:
    still = np.eye(2, 3)
    if before is None or points is None or len(points) < 20 or before.shape != after.shape:
        return still
    moved, found, _ = cv2.calcOpticalFlowPyrLK(before, after, points, None, winSize=(21, 21), maxLevel=3)
    ok = found.ravel() == 1
    m = _fit(points[ok], moved[ok], needed=.4 * len(points)) if ok.sum() >= 20 else None
    if m is None:
        # A quick pinch to zoom is too big a step to trace. Look for the same spots anywhere in the picture instead.
        m = _same_spots(before, after)
    if m is None and ok.sum() >= 20:
        m = _fit(points[ok], moved[ok], needed=0, most=1.4)    # a blurred picture: a rough answer beats none
    return still if m is None else m


def _fit(before: np.ndarray, after: np.ndarray, needed: float, most: float = 2.5) -> np.ndarray | None:
    """One shift, turn and zoom that explains enough of the spots, or None. A camera cut has no such thing."""
    scale = UNITS / FLOW_WIDTH
    m, agree = cv2.estimateAffinePartial2D(before * scale, after * scale, method=cv2.RANSAC, ransacReprojThreshold=4)
    if m is None or agree.sum() < needed or not 1 / most < np.hypot(m[0, 0], m[1, 0]) < most:
        return None
    return m


def _same_spots(before: np.ndarray, after: np.ndarray) -> np.ndarray | None:
    orb = cv2.ORB_create(1200, fastThreshold=8)
    (a, da), (b, db) = orb.detectAndCompute(before, None), orb.detectAndCompute(after, None)
    if da is None or db is None:
        return None
    pairs = [p[0] for p in cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(da, db, k=2) if len(p) == 2 and p[0].distance < .75 * p[1].distance]
    if len(pairs) < 20:
        return None
    return _fit(np.float32([a[p.queryIdx].pt for p in pairs]), np.float32([b[p.trainIdx].pt for p in pairs]), needed=max(15, .3 * len(pairs)))
