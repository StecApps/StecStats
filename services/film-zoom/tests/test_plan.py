import unittest

import cv2
import numpy as np
from made_up import BLUE, RED, WHITE, game, runner, stander, worn

from film_zoom.analyze import Analysis
from film_zoom.colors import NAMES, match, shares, suggest
from film_zoom.job import NothingToFollow, choose
from film_zoom.plan import SHAPE, phone_moved_at, plan, suggest_teams


def share_inside(a, crops, x):
    left, right = crops[:, 0] - crops[:, 2] / 2, crops[:, 0] + crops[:, 2] / 2
    at = np.array([x(t) for t in a.times])
    return np.mean((at > left) & (at < right))


class Following(unittest.TestCase):
    def test_follows_the_group_from_end_to_end_and_stays_in_the_picture(self):
        middle = lambda t: 960 + 700 * np.sin(t / 5)
        a = game(40, [runner(lambda t, k=k: middle(t) + k * 60, at=k, color=c, swing=60) for k, c in enumerate(["blue", "white"] * 3)])
        crops = plan(a, ["blue", "white"])
        self.assertGreater(share_inside(a, crops, middle), .97)
        self.assertGreater(np.median(1920 / crops[:, 2]), 1.3)
        w, h = crops[:, 2], crops[:, 2] / SHAPE
        self.assertTrue((crops[:, 0] - w / 2 >= -.01).all() and (crops[:, 0] + w / 2 <= 1920.01).all())
        self.assertTrue((crops[:, 1] - h / 2 >= -.01).all() and (crops[:, 1] + h / 2 <= 1080.01).all())

    def test_zooms_in_more_when_players_are_far_away(self):
        near = plan(game(12, [runner(960 + k * 50, tall=420, y=900, at=k) for k in range(5)]))
        far = plan(game(12, [runner(960 + k * 20, tall=100, y=500, at=k, swing=60) for k in range(5)]))
        self.assertLess(np.median(far[:, 2]), .6 * np.median(near[:, 2]))
        self.assertGreaterEqual(far[:, 2].min(), 1920 / 3 - 1)

    def test_takes_out_the_shake_even_when_the_play_is_at_the_edge_of_the_film(self):
        shake = lambda t: 25 * np.sin(2 * np.pi * 3 * t) + 120 * np.sin(t / 2)
        a = game(20, [runner(1750 + k * 20, at=k, swing=60) for k in range(6)], phone=shake)
        crops = plan(a, turned=True)
        self.assertTrue((crops[:, 0] + crops[:, 2] / 2 > 1800).mean() > .5)    # really is at the edge
        seen = crops[:, 0] - np.array([shake(t) for t in a.times])    # where it looks in the gym, without the phone's own movement
        fast = lambda path: np.abs(np.diff(path, 2)).mean()
        self.assertLess(fast(seen), .05 * fast(np.array([shake(t) for t in a.times])))

    def test_levels_a_wobbling_phone(self):
        a = game(10, [runner(960 + k * 40, at=k) for k in range(6)])
        wobble = np.radians(.8) * np.sin(2 * np.pi * 2 * a.times)
        for i in range(1, len(a.times)):
            c, s = np.cos(wobble[i] - wobble[i - 1]), np.sin(wobble[i] - wobble[i - 1])
            a.moves[i] = [[c, -s, 960 - c * 960 + s * 540], [s, c, 540 - s * 960 - c * 540]]
        tilt = plan(a)[:, 3]
        self.assertLess((tilt + wobble)[20:-20].std(), .2 * wobble.std())

    def test_moves_smoothly(self):
        rng = np.random.default_rng(1)
        jump = rng.normal(0, 40, 2000)
        a = game(20, [lambda t, k=k: (960 + 200 * np.sin(t + k) + jump[int(t * 20) + k], 600, 180, "blue") for k in range(6)])
        x = plan(a)[:, 0]
        self.assertLess(np.abs(np.diff(x, 2)).max(), 4)

    def test_a_shaking_phone_is_steadied(self):
        shake = lambda t: 25 * np.sin(17 * t)
        a = game(15, [runner(960 + k * 40, at=k) for k in range(6)], phone=shake)
        world = plan(a)[:, 0] - np.array([shake(t) for t in a.times])    # what the viewer sees move
        self.assertLess(np.abs(np.diff(world, 2)).max(), 3)

    def test_a_turned_phone_says_where_the_play_is(self):
        # Two groups move. The person filming turned the phone so one of them is in the middle.
        a = game(15, [runner(600 + 40 * k, at=k) for k in range(4)] + [runner(1300 + 40 * k, at=k) for k in range(4)], phone=lambda t: 300)
        self.assertLess(np.median(plan(a, turned=True)[:, 0]), np.median(plan(a)[:, 0]) - 50)

    def test_people_standing_around_are_ignored(self):
        a = game(15, [runner(500 + k * 30, at=k, color="blue") for k in range(4)] + [stander(1500 + 40 * k) for k in range(10)])
        self.assertLess(np.median(plan(a)[:, 0]), 800)

    def test_shows_the_whole_picture_when_nothing_is_happening(self):
        quiet = plan(game(15, [stander(300 + 100 * k) for k in range(8)]))
        np.testing.assert_allclose(quiet, np.tile([960, 540, 1920, 0], (len(quiet), 1)), atol=1)

    def test_an_empty_film_and_one_with_nobody(self):
        self.assertEqual(plan(Analysis(1080, np.zeros(0), np.zeros((0, 2, 3)), [])).shape, (0, 4))
        self.assertTrue((plan(game(5, []))[:, 2] > 1919).all())
        with self.assertRaises(NothingToFollow):
            choose(game(5, []), {"filmed": "hand", "teams": []})

    def test_long_films_have_no_jump_where_pieces_meet(self):
        middle = lambda t: 960 + 600 * np.sin(t / 9)
        a = game(150, [runner(lambda t, k=k: middle(t) + 50 * k, at=k, swing=50) for k in range(5)], fps=10, phone=lambda t: 100 * np.sin(t / 7))
        step = np.abs(np.diff(plan(a)[:, 0]))
        for joint in (60, 120):
            near = np.abs(a.times[1:] - joint) < 5
            self.assertLess(step[near].max(), 25)


class Colors(unittest.TestCase):
    def test_names_plain_jerseys(self):
        for color, name in ((BLUE, "blue"), (WHITE, "white"), (RED, "red"), ((20, 20, 20), "black"), ((60, 150, 30), "green")):
            share = shares(np.full((30, 20, 3), color, np.uint8))
            self.assertEqual(match(share, name), 1, name)
        self.assertEqual(shares(np.zeros((0, 0, 3), np.uint8)).sum(), 0)

    def test_a_referee_is_not_a_white_jersey(self):
        stripes = np.zeros((40, 40, 3), np.uint8)
        stripes[:, ::2] = 245
        self.assertLess(match(shares(stripes), "white"), .1)

    def test_suggests_the_two_teams_not_the_crowd(self):
        moving = [(1, worn("red"))] * 50 + [(.9, worn("white"))] * 40 + [(.1, worn("green"))] * 60 + [(1, worn(None))] * 30
        self.assertEqual(suggest(moving), ["red", "white"])
        self.assertEqual(suggest([]), [])
        a = game(60, [runner(700 + 60 * k, at=k, color=c) for k, c in enumerate(["gold", "navy"] * 4)] + [stander(1700, color="pink")])
        self.assertEqual(set(suggest_teams(a)), {"gold", "navy"})

    def test_colors_keep_the_next_court_out(self):
        ours = [runner(500 + 40 * k, at=k, color=c) for k, c in enumerate(["blue", "white"] * 3)]
        theirs = [runner(1500 + 40 * k, at=k, color="pink") for k in range(8)]
        a = game(15, ours + theirs)
        self.assertLess(np.median(plan(a, ["blue", "white"])[:, 0]), 750)
        self.assertGreater(np.median(plan(a)[:, 0]), 900)


class Outline(unittest.TestCase):
    court = [[.05, .5], [.55, .5], [.6, .98], [0, .98]]

    def test_only_people_on_the_court_count(self):
        ours = [runner(500 + 40 * k, y=800, at=k, color=None) for k in range(5)]
        a = game(15, ours + [runner(1500 + 40 * k, y=800, at=k, color=None) for k in range(8)])
        self.assertLess(np.median(plan(a, outline=self.court)[:, 0]), 750)

    def test_a_still_phone_is_still_even_with_a_little_shake(self):
        self.assertIsNone(phone_moved_at(game(60, [runner(960)], phone=lambda t: 6 * np.sin(9 * t))))

    def test_stops_using_the_outline_once_the_phone_moves(self):
        a = game(60, [runner(500 + 40 * k, y=800, at=k, color=c) for k, c in enumerate(["red", "white"] * 3)], phone=lambda t: 0 if t < 30 else min(400, 200 * (t - 30)))
        self.assertAlmostEqual(phone_moved_at(a), 30.5, delta=1.5)
        crops, note = choose(a, {"filmed": "stand", "outline": self.court})
        self.assertIn("The phone moved at 0:3", note)
        # After the move the players are 400 further right in the picture, off the old outline, and still followed.
        self.assertGreater(np.median(crops[a.times > 40, 0]), 850)


if __name__ == "__main__":
    unittest.main()
