"""Makes one zoomed copy, start to finish."""
from __future__ import annotations

import time
from typing import Callable, Sequence

import numpy as np

from .analyze import Analysis, analyze
from .colors import NAMES
from .finder import Finder
from .plan import phone_moved_at, plan, suggest_teams
from .render import render


class NothingToFollow(Exception):
    """No players could be found, so there is nothing to zoom in on. Trying again would not help."""


def clock(seconds: float) -> str:
    return f"{int(seconds // 60)}:{int(seconds % 60):02d}"


def choose(a: Analysis, settings: dict) -> tuple[np.ndarray, str | None]:
    """The camera path, and a short note for the parent when something is worth knowing."""
    seen = sum(look is not None and ((look.boxes[:, 5] == 0) & (look.boxes[:, 4] > .3)).sum() >= 3 for look in a.looks)
    if seen < .1 * max(1, sum(look is not None for look in a.looks)):
        raise NothingToFollow("No players were found in this recording.")
    if settings["filmed"] == "stand":
        moved = phone_moved_at(a)
        if moved is None:
            return plan(a, outline=settings["outline"]), None
        teams = suggest_teams(a)
        return (plan(a, teams, settings["outline"], outline_until=moved),
                f"The phone moved at {clock(moved)}, so the court outline was only used up to there.")
    teams = [t for t in settings.get("teams") or [] if t in NAMES]
    if teams:
        return plan(a, teams, turned=True), None
    teams = suggest_teams(a)
    return plan(a, teams, turned=True), f"Jersey colors picked from the film: {' and '.join(teams)}." if teams else None


def make(film: str, out: str, settings: dict, start: float = 0, stop: float | None = None,
         progress: Callable[[float], None] = lambda share: None, length: float | None = None,
         finder: Finder | None = None) -> dict:
    """`progress` gets 0 to 1. Returns the note and how long each part took."""
    span = max(1.0, (stop or length or _length(film)) - start)
    t0 = time.time()
    a = analyze(film, finder or Finder(), start, stop, lambda t: progress(.7 * min(1, (t - start) / span)))
    if len(a.times) == 0:
        raise NothingToFollow("This recording could not be read.")
    t1 = time.time()
    crops, note = choose(a, settings)
    t2 = time.time()
    render(film, out, a.times, crops, start, stop, lambda t: progress(.75 + .24 * min(1, (t - start) / span)))
    t3 = time.time()
    return {"note": note, "film_seconds": round(float(a.times[-1] - a.times[0]), 1), "find_seconds": round(t1 - t0, 1),
            "plan_seconds": round(t2 - t1, 1), "write_seconds": round(t3 - t2, 1),
            "typical_zoom": round(float(np.median(1920 / crops[:, 2])), 2)}


def _length(film: str) -> float:
    import av

    with av.open(film) as f:
        return (f.duration or 0) / av.time_base
