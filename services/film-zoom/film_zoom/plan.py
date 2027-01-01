"""Decides where the zoomed picture looks. Works on numbers only, so it never opens the film."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

import cv2
import numpy as np
from scipy.linalg import cho_solve_banded, cholesky_banded
from scipy.ndimage import gaussian_filter1d, median_filter
from scipy.optimize import linear_sum_assignment

from .analyze import UNITS, Analysis
from .colors import match, suggest

SHAPE = 16 / 9
MAX_ZOOM = 3.0
PIECE, OVERLAP = 60.0, 6.0      # seconds; long films are planned in pieces that overlap
FILMER = 0.5                    # how much to trust where a person turning the phone was pointing it
ROOM = 0.85                     # widest picture when the phone is held by hand; the rest is room to take out the shake
STEADY = 1.0                    # seconds; higher is steadier and slower to follow
ROUNDS = 300
MAX_TILT = 0.03                 # radians, just under two degrees
MOVED = 0.05                    # the phone counts as moved after this share of the picture's width


@dataclass
class Person:
    """One person at one moment. x, y: feet, on a picture that ignores the phone's own movement."""
    look: int
    x: float
    y: float
    tall: float
    moving: float
    score: float
    box: tuple[float, float, float, float]
    worn: np.ndarray


def _chain(moves: np.ndarray) -> np.ndarray:
    out = [np.eye(3)]
    for m in moves[1:]:
        out.append(out[-1] @ np.linalg.inv(np.vstack([m, [0, 0, 1]])))
    return np.array(out)


def _place(world: np.ndarray, x: float, y: float) -> np.ndarray:
    return world[:2, :2] @ (x, y) + world[:2, 2]


def people(a: Analysis, world: np.ndarray) -> list[Person]:
    """Joins the finder's boxes into people over time and measures how much each one moves."""
    tracks: list[dict] = []
    live: list[dict] = []
    for i, look in enumerate(a.looks):
        if look is None:
            continue
        rows = [k for k, b in enumerate(look.boxes) if b[5] == 0 and b[4] > .2 and b[3] - b[1] > 45]
        boxes, worn = look.boxes[rows], look.colors[rows]
        feet = np.c_[(boxes[:, 0] + boxes[:, 2]) / 2, boxes[:, 3]] @ world[i][:2, :2].T + world[i][:2, 2]
        tall = boxes[:, 3] - boxes[:, 1]
        t = a.times[i]
        live = [track for track in live if t - track["t"][-1] < .6]
        used = set()
        if live and rows:
            guess = np.array([track["p"][-1] + track["v"] * min(t - track["t"][-1], .25) for track in live])[:, None]
            before = np.array([track["h"][-1] for track in live])[:, None]
            wore = np.array([track["c"][-1] for track in live])[:, None]
            cost = (np.hypot(*(feet - guess).transpose(2, 0, 1)) / tall + abs(np.log(tall / before))
                    + .3 * np.abs(worn - wore).max(-1))
            for r, c in zip(*linear_sum_assignment(cost)):
                if cost[r, c] < .75:
                    track = live[r]
                    track["v"] = .7 * track["v"] + .3 * (feet[c] - track["p"][-1]) / (t - track["t"][-1])
                    _add(track, t, i, feet[c], tall[c], look, rows[c])
                    used.add(c)
        for c in range(len(rows)):
            if c not in used:
                track = dict(t=[], i=[], p=[], h=[], c=[], b=[], v=np.zeros(2))
                _add(track, t, i, feet[c], tall[c], look, rows[c])
                tracks.append(track)
                live.append(track)
    out = []
    for track in tracks:
        if len(track["t"]) < 5:
            continue
        t, tall = np.array(track["t"]), np.array(track["h"])
        x = median_filter(np.array(track["p"])[:, 0], 5, mode="nearest")
        worn = np.array(track["c"])
        for k, i in enumerate(track["i"]):
            near = slice(np.searchsorted(t, t[k] - 1.5), np.searchsorted(t, t[k] + 1.5, "right"))
            size = float(np.median(tall[near]))
            low, high = np.percentile(x[near], [5, 95])
            out.append(Person(i, *track["p"][k], size, float(np.clip(((high - low) / size - .25) / .9, 0, 1)),
                              float(track["b"][k][4]), tuple(map(float, track["b"][k][:4])), worn[max(0, k - 5): k + 6].mean(0)))
    out.sort(key=lambda p: p.look)
    return out


def _add(track, t, i, feet, tall, look, row):
    for key, value in zip("tiphcb", (t, i, feet, tall, look.colors[row], look.boxes[row])):
        track[key].append(value)


def balls(a: Analysis, world: np.ndarray, spacing: float) -> np.ndarray:
    """Likely sightings of the ball. A ball that sits still (a bag, a rack) is left out."""
    rows = []
    for i, look in enumerate(a.looks):
        if look is None:
            continue
        found = look.boxes[(look.boxes[:, 5] == 32) & (look.boxes[:, 4] > .25)]
        if len(found):
            b = found[found[:, 4].argmax()]
            rows.append((i, *_place(world[i], (b[0] + b[2]) / 2, (b[1] + b[3]) / 2), b[4]))
    b = np.array(rows).reshape(-1, 4)
    keep = []
    for row in b:
        lo, hi = np.searchsorted(b[:, 0], [row[0] - 4 / spacing, row[0] + 4 / spacing])
        near = b[lo:hi]
        keep.append(((abs(near[:, 1] - row[1]) < 25) & (abs(near[:, 2] - row[2]) < 25)).sum() < 8)
    return b[np.array(keep, bool)] if len(b) else b


def inside_outline(outline: np.ndarray, x: float, y: float, tall: float) -> float:
    """1 for feet on the court, fading to 0 well outside it. Slack grows with the person's size in the picture."""
    out = -cv2.pointPolygonTest(outline.astype(np.float32).reshape(-1, 1, 2), (float(x), float(y)), True) / tall
    return float(np.clip(1 - (out - .35) / .5, 0, 1))


def phone_moved_at(a: Analysis) -> float | None:
    """When a phone that should be still first moved, in seconds. None when it never did."""
    step = 10.0
    for start in np.arange(a.times[0], a.times[-1], step / 2):
        i, j = np.searchsorted(a.times, [start, start + step])
        if j - i < 5:
            continue
        world = _chain(a.part(i, j).moves)
        middle = world[:, :2, :2] @ (UNITS / 2, a.height / 2) + world[:, :2, 2]
        away = np.hypot(*(middle - np.median(middle[: max(3, (j - i) // 5)], 0)).T)
        if np.percentile(away, 90) > MOVED * UNITS:
            return float(a.times[i + int(np.argmax(away > MOVED * UNITS))])
    return None


def suggest_teams(a: Analysis) -> list[str]:
    """The two jersey colors seen most on moving people, from up to five minutes spread over the film."""
    seen = []
    for start in np.linspace(a.times[0], max(a.times[0], a.times[-1] - 20), 15):
        i, j = np.searchsorted(a.times, [start, start + 20])
        if j - i > 20:
            part = a.part(i, j)
            seen += [(p.moving, p.worn) for p in people(part, _chain(part.moves)) if p.moving > .3 and p.tall > 70]
    return suggest(seen)


def _weighted(values: np.ndarray, weights: np.ndarray, at) -> np.ndarray:
    order = np.argsort(values)
    total = np.cumsum(weights[order])
    return np.interp(np.array(at) * total[-1], total - .5 * weights[order], values[order])


def _plan_piece(a: Analysis, teams: Sequence[str], outline: np.ndarray | None, outline_until: float, turned: bool) -> np.ndarray:
    n, t = len(a.times), a.times
    spacing = float(np.median(np.diff(t))) if n > 1 else .05
    widest = min(UNITS, a.height * SHAPE)
    world = _chain(a.moves)
    scale = np.hypot(world[:, 0, 0], world[:, 1, 0])
    rows = []
    for p in people(a, world):
        x1, y1, x2, y2 = p.box
        if y2 > a.height - 20 and y2 - y1 < .55 * a.height:
            continue    # heads of people sitting right in front of the phone
        w = p.moving * np.clip((p.tall - 60) / 50, 0, 1) * min(1, p.score / .5)
        if outline is not None and t[p.look] < outline_until:
            w *= inside_outline(outline, (x1 + x2) / 2, y2, y2 - y1)
        elif teams:
            w *= .1 + .9 * max(match(p.worn, team) for team in teams)
        if w > .02:
            rows.append((p.look, p.x, p.y, p.tall * scale[p.look], w, 0))
    ball = balls(a, world, spacing)
    rows += [(b[0], b[1], np.nan, np.nan, 8 * b[3], 1) for b in ball]
    aim = np.full((n, 3), np.nan)
    if rows:
        r = np.array(sorted(rows, key=lambda row: row[0]))
        when = t[r[:, 0].astype(int)]
        per_second = max(1e-6, sum(look is not None for look in a.looks) / max(spacing, t[-1] - t[0]))
        for i in range(n):
            now = r[np.searchsorted(when, t[i] - .5): np.searchsorted(when, t[i] + .5, "right")]
            crowd = now[now[:, 5] == 0]
            # "Enough people moving" is per look, so it does not depend on how often we looked.
            if crowd[:, 4].sum() < .2 * per_second:
                continue
            middle = _weighted(crowd[:, 1], crowd[:, 4], [.5])[0]
            reach = 650 * scale[i]
            w = now[:, 4] * np.exp(-((now[:, 1] - middle) / reach) ** 2 / 2)
            wc = crowd[:, 4] * np.exp(-((crowd[:, 1] - middle) / reach) ** 2 / 2)
            left, right = _weighted(now[:, 1], w, [.1, .9])
            tall = _weighted(crowd[:, 3], wc, [.6])[0]
            feet = _weighted(crowd[:, 2], wc, [.7])[0]
            wide = np.clip(max(right - left + 1.4 * tall, tall * 3.3 * SHAPE), UNITS / MAX_ZOOM * scale[i], widest * scale[i])
            across = .25 * (left + right) + .5 * np.average(now[:, 1], weights=w)
            if turned:
                across += FILMER * (_place(world[i], UNITS / 2, a.height / 2)[0] - across)
            aim[i] = (across, feet - .29 * wide / SHAPE, wide)
    _fill_gaps(aim, t, world, scale, a.height, widest)
    wide = _smooth(np.log(aim[:, 2]), 1.4, 1.0, spacing)
    wide = _steady(wide, np.log(UNITS / MAX_ZOOM * scale), np.log(widest * (ROOM if turned else 1) * scale), spacing)
    wide = np.minimum(np.exp(wide) / scale, widest)
    want = np.c_[_smooth(aim[:, 0], .9, .7, spacing), _smooth(aim[:, 1], 1.4, 1.0, spacing)]
    turn = np.unwrap(np.arctan2(world[:, 1, 0], world[:, 0, 0]))
    tilt = np.clip(turn - gaussian_filter1d(turn, STEADY / spacing, mode="nearest"), -MAX_TILT, MAX_TILT)
    return np.c_[_glide(want, wide, tilt, world, a.height, spacing), wide, tilt]


def _glide(want: np.ndarray, wide: np.ndarray, tilt: np.ndarray, world: np.ndarray, height: float, spacing: float) -> np.ndarray:
    """The steadiest path for the middle of the zoomed picture that never leaves the film.

    Cutting a path off at the film's edge would pass on every shake of the phone. This one sees the edge coming
    and eases away from it. Returns middles in the film's own picture.
    """
    half = np.c_[wide / 2, wide / SHAPE / 2]
    half += np.abs(tilt)[:, None] * half[:, ::-1]    # a tilted picture reaches a little further at its corners
    half = np.minimum(half, np.array([UNITS, height]) / 2)
    low, high = half, np.array([UNITS, height]) - half
    back = np.linalg.inv(world)
    path = want.copy()
    for _ in range(2):    # the phone is hardly ever level, so across and up-down depend a little on each other
        here = np.einsum("nij,nj->ni", back[:, :2, :2], path) + back[:, :2, 2]
        for k in range(2):
            ends = []
            for side in (low, high):
                spot = here.copy()
                spot[:, k] = side[:, k]
                ends.append(np.einsum("nj,nj->n", world[:, k, :2], spot) + world[:, k, 2])
            path[:, k] = _steady(want[:, k], np.minimum(*ends), np.maximum(*ends), spacing)
    here = np.einsum("nij,nj->ni", back[:, :2, :2], path) + back[:, :2, 2]
    return np.clip(here, low, high)


def _steady(want: np.ndarray, low: np.ndarray, high: np.ndarray, spacing: float) -> np.ndarray:
    """Close to `want`, between `low` and `high`, with as little change of speed as possible."""
    n = len(want)
    if n < 4:
        return np.clip(want, low, high)
    # Smallest sum of (x - want)^2 + bend * (change of speed)^2, inside the limits, by ADMM. All matrices are narrow bands.
    bend, pull = (STEADY / spacing) ** 4, 100.0
    bands = np.zeros((3, n))
    for offset, weight in enumerate((1.0, -2.0, 1.0)):
        for other, w2 in enumerate((1.0, -2.0, 1.0)):
            if other >= offset:
                bands[other - offset, offset:offset + n - 2] += bend * weight * w2
    bands[0] += 1 + pull
    factor = cholesky_banded(bands, lower=True)
    inside, push = np.clip(want, low, high), np.zeros(n)
    for _ in range(ROUNDS):
        x = cho_solve_banded((factor, True), want + pull * (inside - push))
        inside = np.clip(x + push, low, high)
        push += x - inside
    return x


def _fill_gaps(aim, t, world, scale, height, widest):
    """Short gaps carry on between what we know. In long ones nothing is happening, so show the whole picture."""
    known = ~np.isnan(aim[:, 0])
    whole = np.array([(*_place(world[i], UNITS / 2, height / 2), widest * scale[i]) for i in range(len(t))])
    i = 0
    while i < len(t):
        if known[i]:
            i += 1
            continue
        j = i
        while j < len(t) and not known[j]:
            j += 1
        if t[min(j, len(t) - 1)] - t[i] > 2.5 or not known.any():
            aim[i:j] = whole[i:j]
            known[i:j] = True
        i = j
    at = np.arange(len(t))
    for k in range(3):
        aim[:, k] = np.interp(at, at[known], aim[known, k])


def _smooth(values, median_s, blur_s, spacing):
    return gaussian_filter1d(median_filter(values, int(median_s / spacing) | 1, mode="nearest"), blur_s / spacing, mode="nearest")


def plan(a: Analysis, teams: Sequence[str] = (), outline: Sequence[Sequence[float]] | None = None,
         outline_until: float = float("inf"), turned: bool = False) -> np.ndarray:
    """One row per measured frame: middle x, middle y, width and tilt (radians) of the zoomed picture.

    outline: court corners as shares of the picture (0 to 1), for a phone that stays still.
    turned: someone held the phone and turned it toward the play, so where they pointed it counts too.
    """
    corners = None if outline is None else np.array(outline, float) * (UNITS, a.height)
    n = len(a.times)
    if n == 0:
        return np.zeros((0, 4))
    total, weight = np.zeros((n, 4)), np.zeros((n, 1))
    start = a.times[0]
    while True:
        i, j = np.searchsorted(a.times, [start - OVERLAP, start + PIECE + OVERLAP])
        if j > i:
            t = a.times[i:j]
            # Pieces fade into each other over the overlap, so the join cannot be seen.
            fade = np.clip(np.minimum(t - (start - OVERLAP / 2), start + PIECE + OVERLAP / 2 - t) / OVERLAP, 1e-6, 1)[:, None]
            total[i:j] += fade * _plan_piece(a.part(i, j), teams, corners, outline_until, turned)
            weight[i:j] += fade
        start += PIECE
        if start > a.times[-1]:
            break
    return total / weight
