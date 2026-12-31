"""Jersey colors. A parent picks the two teams' colors by name, or we suggest them from the film."""
from __future__ import annotations

import cv2
import numpy as np

# Hue ranges use OpenCV's 0 to 180 scale. Order only matters for the suggestions.
NAMES = ("white", "gray", "black", "red", "orange", "gold", "green", "teal", "light blue", "blue", "navy", "purple", "pink")
_HUES = {"orange": (6, 18), "gold": (18, 34), "green": (36, 82), "teal": (82, 97),
         "light blue": (92, 112), "blue": (100, 128), "navy": (100, 132), "purple": (126, 152), "pink": (150, 174)}


def shares(torso: np.ndarray) -> np.ndarray:
    """How much of a torso (BGR pixels) is each color, 0 to 1, in the order of NAMES."""
    if torso.size == 0:
        return np.zeros(len(NAMES), np.float32)
    h, s, v = cv2.cvtColor(torso, cv2.COLOR_BGR2HSV).reshape(-1, 3).T.astype(np.int16)
    out = []
    for name in NAMES:
        if name == "white":
            hit = (s < 70) & (v > 140)
        elif name == "gray":
            hit = (s < 60) & (v >= 70) & (v <= 150)
        elif name == "black":
            hit = v < 70
        elif name == "red":
            hit = ((h < 7) | (h > 172)) & (s > 120) & (v > 60)
        else:
            lo, hi = _HUES[name]
            hit = (h > lo) & (h < hi)
            if name == "navy":
                hit &= (s > 70) & (v > 25) & (v <= 90)
            elif name == "light blue":
                hit &= (s > 50) & (s <= 150) & (v > 130)
            elif name == "pink":
                hit &= (s > 50) & (v > 110)
            else:
                hit &= (s > 110) & (v > 50)
        out.append(hit.mean())
    return np.array(out, np.float32)


def torso(picture: np.ndarray, box) -> np.ndarray:
    x1, y1, x2, y2 = (int(v) for v in box[:4])
    w, h = x2 - x1, y2 - y1
    return picture[max(0, y1 + int(.18 * h)): y1 + int(.5 * h) + 1, max(0, x1 + int(.25 * w)): x1 + int(.75 * w) + 1]


def match(share: np.ndarray, team: str) -> float:
    """1 when this torso is clearly the team's color, 0 when it clearly is not."""
    amount = share[NAMES.index(team)]
    if team == "white":
        # Referees wear black and white, so a torso with a lot of black in it is not a white jersey.
        return float(np.clip((amount - .2) / .2, 0, 1) * np.clip((.45 - share[NAMES.index("black")]) / .15, 0, 1))
    if team in ("gray", "black"):
        return float(np.clip((amount - .35) / .3, 0, 1))
    return float(np.clip((amount - .15) / .25, 0, 1))


def suggest(people: list[tuple[float, np.ndarray]]) -> list[str]:
    """The two colors worn by the most moving people. `people` is (how much they move, color shares)."""
    if not people:
        return []
    weight = np.array([w for w, _ in people])
    fit = np.array([[match(s, name) for name in NAMES] for _, s in people]) * weight[:, None]
    first = int(fit.sum(0).argmax())
    # The second team is whichever color explains the most people the first one does not.
    left = np.clip(1 - fit[:, first] / np.maximum(weight, 1e-6), 0, 1)
    second = int((fit * left[:, None]).sum(0).argmax())
    return [NAMES[first]] if first == second else [NAMES[first], NAMES[second]]
