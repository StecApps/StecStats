"""Real files through the whole job, with a stand-in for the finder so no model is needed."""
import json
import subprocess
import tempfile
import threading
import unittest
from fractions import Fraction
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import av
import cv2
import numpy as np
from made_up import BLUE, WHITE

from film_zoom import worker
from film_zoom.analyze import frames
from film_zoom.job import make

KEY = "k" * 40


def spot(t):
    return 960 + 550 * np.sin(t / 2)


def write_film(path: Path, seconds=8) -> None:
    """An uneven recording like a browser makes: gaps of 40 and 60 ms, a beep for sound."""
    rng = np.random.default_rng(3)
    floor = cv2.resize(rng.integers(90, 170, (68, 120, 3), np.uint8), (1920, 1080), interpolation=cv2.INTER_NEAREST)
    video = path.with_suffix(".v.mkv")
    with av.open(str(video), "w") as box:
        s = box.add_stream("libx264", rate=25, options={"preset": "ultrafast"})
        s.codec_context.width, s.codec_context.height, s.codec_context.pix_fmt = 1920, 1080, "yuv420p"
        s.codec_context.time_base = Fraction(1, 1000)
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
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-f", "lavfi", "-i", f"sine=440:duration={seconds}", "-c:v", "copy", "-c:a", "libopus", str(path)], check=True)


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
                self.reply(200, film)

            def do_PUT(self):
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
            site = worker.Site(f"http://127.0.0.1:{server.server_port}", KEY)
            self.assertTrue(worker.run_one(site, finder))
            self.assertFalse(worker.run_one(site, finder))
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual([c[0] for c in calls if c[0] != "progress"], ["claim", "upload", "PUT", "done", "claim"])
        self.assertIn(("PUT", "video/mp4", None), calls)    # the key never goes to storage
        self.assertTrue(all(c[1]["runToken"] == "t" for c in calls if c[0] in ("progress", "upload", "done")))
        self.check(folder / "uploaded.mp4")

    def test_refuses_to_send_the_key_without_https(self):
        with self.assertRaises(SystemExit):
            worker.Site("http://example.com", KEY)


if __name__ == "__main__":
    unittest.main()
