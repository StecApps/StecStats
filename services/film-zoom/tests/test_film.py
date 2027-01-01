"""Real files through the whole job, with a stand-in for the finder so no model is needed."""
import io
import json
import tempfile
import threading
import unittest
import urllib.error
from contextlib import redirect_stdout
from fractions import Fraction
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import av
import cv2
import numpy as np
from made_up import BLUE, WHITE

from film_zoom import tryout, worker
from film_zoom.analyze import _background_points, _phone_move, frames
from film_zoom.job import make
from film_zoom.render import render

KEY = "k" * 40


def spot(t):
    return 960 + 550 * np.sin(t / 2)


def write_film(path: Path, seconds=8) -> None:
    """An uneven recording like a browser makes: gaps of 40 and 60 ms, and a beep every second with a hole in the sound from 3.5 to 4.5 s."""
    rng = np.random.default_rng(3)
    floor = cv2.resize(rng.integers(90, 170, (68, 120, 3), np.uint8), (1920, 1080), interpolation=cv2.INTER_NEAREST)
    with av.open(str(path), "w") as box:
        s = box.add_stream("libx264", rate=25, options={"preset": "ultrafast"})
        s.codec_context.width, s.codec_context.height, s.codec_context.pix_fmt = 1920, 1080, "yuv420p"
        s.codec_context.time_base = Fraction(1, 1000)
        a = box.add_stream("libopus", rate=48000, layout="mono")
        for start in range(0, seconds * 48000, 960):
            at = start / 48000
            if 3.5 <= at < 4.5:
                continue
            wave = .5 * np.sin(2 * np.pi * 440 * (start + np.arange(960)) / 48000) * (at % 1 < .1)
            f = av.AudioFrame.from_ndarray(wave.astype(np.float32)[None], format="flt", layout="mono")
            f.sample_rate, f.pts, f.time_base = 48000, start, Fraction(1, 48000)
            box.mux(a.encode(f))
        box.mux(a.encode())
        ms, n = 0, 0
        while ms < seconds * 1000:
            t, im = ms / 1000, floor.copy()
            for k in range(6):
                x = int(spot(t) + 70 * (k - 2.5) + 40 * np.sin(3 * t + k))
                cv2.rectangle(im, (x - 22, 500), (x + 22, 640), BLUE if k % 2 else WHITE, -1)
            f = av.VideoFrame.from_ndarray(im, format="bgr24")
            f.pts, f.time_base = ms, Fraction(1, 1000)
            box.mux(s.encode(f))
            ms += 40 if n % 2 else 60
            n += 1
        box.mux(s.encode())


def beeps(path: Path) -> list[float]:
    """When each beep starts, in seconds."""
    with av.open(str(path)) as f:
        starts, quiet = [], True
        for frame in f.decode(audio=0):
            wave = np.abs(frame.to_ndarray()).max(0)
            for k in range(0, len(wave), 64):
                loud = wave[k:k + 64].max() > .1
                if loud and quiet and (not starts or frame.time + k / 48000 - starts[-1] > .5):
                    starts.append(frame.time + k / frame.sample_rate)
                quiet = not loud
        return starts


def finder(picture):
    """Finds the boxes by their exact colors."""
    rows = []
    for color in (BLUE, WHITE):
        close = (np.abs(picture.astype(int) - color).sum(2) < 60).astype(np.uint8)
        count, _, stats, _ = cv2.connectedComponentsWithStats(close)
        rows += [(x, y, x + w, y + h, .9, 0) for x, y, w, h, area in stats[1:count] if area > 300]
    return np.array(rows, np.float32).reshape(-1, 6)


class Film(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cls.film = Path(cls.folder.name) / "game.mkv"
        write_film(cls.film)
        cls.before = cls.film.read_bytes()

    @classmethod
    def tearDownClass(cls):
        cls.folder.cleanup()

    def check(self, out: Path):
        wide, zoomed = [t for t, _ in frames(str(self.film))], list(frames(str(out)))
        self.assertEqual(len(wide), len(zoomed))
        # Every picture keeps its own time, so taps and plays line up in both films.
        np.testing.assert_allclose([t for t, _ in zoomed], wide, atol=.002)
        self.assertEqual((zoomed[0][1].width, zoomed[0][1].height), (1280, 720))
        with av.open(str(out)) as f:
            self.assertEqual([s.codec_context.name for s in f.streams], ["h264", "aac"])
        # The sound stays with the picture, also after the hole in it.
        np.testing.assert_allclose(beeps(out), [0, 1, 2, 3, 5, 6, 7], atol=.03)
        # The players are in the zoomed picture, and bigger than in the wide one.
        seen = [finder(f.to_ndarray(format="bgr24")) for _, f in zoomed[::20]]
        self.assertGreaterEqual(np.mean([len(s) >= 4 for s in seen]), .9)
        self.assertGreater(np.median([s[:, 3].max() - s[:, 1].min() for s in seen if len(s)]), 140 * 1280 / 1920 * 1.3)
        self.assertLess(out.read_bytes().index(b"moov"), out.read_bytes().index(b"mdat"))    # starts playing at once

    def test_makes_a_zoomed_copy_and_leaves_the_film_alone(self):
        out, shares = Path(self.folder.name) / "zoomed.mp4", []
        result = make(str(self.film), str(out), {"filmed": "hand", "teams": []}, progress=shares.append, finder=finder)
        self.check(out)
        self.assertEqual(result["note"], "Jersey colors picked from the film: blue and white.")
        self.assertEqual(shares, sorted(shares))
        self.assertEqual(self.film.read_bytes(), self.before)

    def test_the_worker_does_a_job_for_the_site(self):
        film, calls = self.before, []
        folder = Path(self.folder.name)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_): pass

            def reply(self, code, body=b""):
                self.send_response(code)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                # The first try breaks off halfway, and the second asks for the rest.
                start = int((self.headers.get("Range") or "bytes=0-")[6:-1])
                calls.append(("GET", start))
                self.send_response(206 if start else 200)
                self.send_header("Content-Length", str(len(film) - start))
                self.end_headers()
                self.wfile.write(film[start:] if start else film[: len(film) // 2])
                self.close_connection = True

            def do_PUT(self):
                if not any(c[0] == "refused" for c in calls):
                    calls.append(("refused",))
                    self.rfile.read(1000)
                    self.close_connection = True
                    return
                calls.append(("PUT", self.headers["Content-Type"], self.headers.get("Authorization")))
                (folder / "uploaded.mp4").write_bytes(self.rfile.read(int(self.headers["Content-Length"])))
                self.reply(200)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.headers["Authorization"] != f"Bearer {KEY}":
                    return self.reply(401)
                step = self.path.rsplit("/", 1)[1]
                calls.append((step, body))
                address = f"http://127.0.0.1:{self.server.server_port}"
                if step == "claim":
                    if sum(c[0] == "claim" for c in calls) > 1:
                        return self.reply(204)
                    return self.reply(200, json.dumps({"gameId": 7, "runToken": "t", "filmUrl": f"{address}/film?s=1", "settings": {"filmed": "hand", "teams": ["blue", "white"]}}).encode())
                self.reply(200, json.dumps({"uploadUrl": f"{address}/up?s=2"} if step == "upload" else {"ok": True}).encode())

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            self.enterContext(mock.patch.object(worker, "PAUSE", 0))
            site = worker.Site(f"http://127.0.0.1:{server.server_port}", KEY)
            self.assertTrue(worker.run_one(site, finder))
            self.assertFalse(worker.run_one(site, finder))
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual([c[0] for c in calls if c[0] != "progress"], ["claim", "GET", "GET", "upload", "refused", "upload", "PUT", "done", "claim"])
        self.assertEqual([c[1] for c in calls if c[0] == "GET"], [0, len(film) // 2])
        self.assertIn(("PUT", "video/mp4", None), calls)    # the key never goes to storage
        self.assertTrue(all(c[1]["runToken"] == "t" for c in calls if c[0] in ("progress", "upload", "done")))
        self.check(folder / "uploaded.mp4")

    def test_a_part_of_a_film_keeps_its_sound_in_time(self):
        out = Path(self.folder.name) / "part.mp4"
        render(str(self.film), str(out), np.array([0., 8]), np.array([[960., 540, 1920, 0]] * 2), start=2.5, stop=6.5)
        np.testing.assert_allclose(beeps(out), [.5, 2.5, 3.5], atol=.03)
        self.assertAlmostEqual(list(frames(str(out)))[0][0], 0, delta=.06)

    def test_sees_a_quick_pinch_to_zoom_and_ignores_a_cut(self):
        rng = np.random.default_rng(5)
        gym = cv2.GaussianBlur(cv2.resize(rng.integers(0, 255, (90, 160), np.uint8), (640, 360), interpolation=cv2.INTER_CUBIC), (0, 0), 1)
        for zoom in (.66, 1.02, 1.5):
            m = np.array([[zoom, 0, 320 * (1 - zoom) + 20], [0, zoom, 180 * (1 - zoom)]])
            move = _phone_move(gym, cv2.warpAffine(gym, m, (640, 360)), _background_points(gym, np.zeros((0, 6))))
            self.assertAlmostEqual(np.hypot(move[0, 0], move[1, 0]), zoom, delta=.02)
        other = cv2.GaussianBlur(cv2.resize(rng.integers(0, 255, (90, 160), np.uint8), (640, 360), interpolation=cv2.INTER_CUBIC), (0, 0), 1)
        cut = _phone_move(gym, other, _background_points(gym, np.zeros((0, 6))))
        self.assertLess(abs(np.hypot(cut[0, 0], cut[1, 0]) - 1), .45)

    def test_a_film_without_sound(self):
        silent, out = Path(self.folder.name) / "silent.mkv", Path(self.folder.name) / "silent.mp4"
        with av.open(str(self.film)) as film, av.open(str(silent), "w") as box:
            stream = box.add_stream_from_template(film.streams.video[0])
            for packet in film.demux(video=0):
                if packet.dts is not None:
                    packet.stream = stream
                    box.mux(packet)
        render(str(silent), str(out), np.array([0., 8]), np.array([[960., 540, 1920, 0]] * 2))
        with av.open(str(out)) as f:
            self.assertEqual([s.type for s in f.streams], ["video"])

    def test_the_tryout_says_how_long_it_took(self):
        said = io.StringIO()
        with tempfile.TemporaryDirectory() as home, redirect_stdout(said), mock.patch.object(tryout.sys, "argv", ["tryout", str(self.film)]), \
                mock.patch.object(tryout.Path, "home", lambda: Path(home)), mock.patch.object(tryout, "Finder", lambda: finder), \
                mock.patch.object(tryout.subprocess, "run"):
            tryout.main()
            self.assertTrue((Path(home) / "stecstats-zoom" / "zoomed-clip.mp4").exists())
        self.assertRegex(said.getvalue(), r"Done\. 8 s of film took \d+ s\.\nA 40-minute recording would take about ")
        self.assertEqual([tryout.spoken(s) for s in (8, 75, 3700)], ["8 s", "1 min 15 s", "1 h 1 min"])

    def test_waits_quietly_and_says_why_without_secrets(self):
        errors = [urllib.error.HTTPError("https://site.test/secret", 404, "x", {}, None)] * 2 + [
            urllib.error.HTTPError("https://site.test/secret", 401, "x", {}, None), ConnectionResetError("https://site.test/secret"), False, KeyboardInterrupt()]
        said = io.StringIO()
        with redirect_stdout(said), mock.patch.dict("os.environ", {"FILM_ZOOM_WORKER_KEY": KEY, "FILM_ZOOM_SITE": "https://site.test"}), \
                mock.patch.object(worker, "run_one", side_effect=errors), mock.patch.object(worker, "Finder"), mock.patch.object(worker.time, "sleep"):
            with self.assertRaises(KeyboardInterrupt):
                worker.main()
        lines = said.getvalue().splitlines()
        self.assertEqual(len(lines), 4)    # said once, not every minute
        for line, words in zip(lines, ["not turned on", "different key", "can't be reached", "ready"]):
            self.assertIn(words, line)
        self.assertNotIn("secret", said.getvalue())
        self.assertNotIn(KEY, said.getvalue())

    def test_refuses_to_send_the_key_without_https(self):
        with self.assertRaises(SystemExit):
            worker.Site("http://example.com", KEY)


if __name__ == "__main__":
    unittest.main()
