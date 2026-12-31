"""A made-up court: colored boxes for players on a patterned floor. No real film is used in these tests."""
import numpy as np

from film_zoom.analyze import Analysis, Look
from film_zoom.colors import NAMES

BLUE, WHITE, RED = (200, 60, 20), (245, 245, 245), (20, 20, 210)


def worn(name):
    c = np.zeros(len(NAMES), np.float32)
    if name:
        c[NAMES.index(name)] = .9
    return c


def game(seconds, players, phone=lambda t: 0.0, fps=20, ball=None):
    """players: functions of time giving (x, feet y, height, color) in a picture 1920 wide, before the phone turns."""
    times = np.arange(0, seconds, 1 / fps)
    moves, looks, before = [], [], 0.0
    for i, t in enumerate(times):
        turn = phone(t)
        moves.append(np.array([[1, 0, turn - before], [0, 1, 0]], float) if i else np.eye(2, 3))
        before = turn
        if i % 3:
            looks.append(None)
            continue
        boxes, colors = [], []
        for p in players:
            x, y, tall, color = p(t)
            boxes.append((x + turn - tall * .2, y - tall, x + turn + tall * .2, y, .9, 0))
            colors.append(worn(color))
        if ball:
            x, y = ball(t)
            boxes.append((x + turn - 8, y - 8, x + turn + 8, y + 8, .8, 32))
            colors.append(worn(None))
        looks.append(Look(np.array(boxes, float).reshape(-1, 6), np.array(colors).reshape(-1, len(NAMES))))
    return Analysis(1080.0, times, np.array(moves), looks)


def runner(x, y=600, tall=200, color="blue", swing=150, pace=1.5, at=0.0):
    return lambda t: ((x(t) if callable(x) else x) + swing * np.sin(pace * t + at), y, tall, color)


def stander(x, y=600, tall=200, color=None):
    return lambda t: (x, y, tall, color)
