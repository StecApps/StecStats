"""Asks StecStats for a film to zoom, makes the copy here, and sends it back.

    FILM_ZOOM_SITE=https://... FILM_ZOOM_WORKER_KEY=... python -m film_zoom.worker [--once]

It only reaches out, so the computer needs no open ports. Film is kept in a temporary folder and deleted after each job.
"""
from __future__ import annotations

import contextlib
import http.client
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

from .finder import Finder
from .job import NothingToFollow, make

# What a broken connection looks like: refused, cut off, timed out, or an answer that is an error.
OFFLINE = (OSError, http.client.HTTPException)
TRIES, PAUSE = 5, 15    # how often to try a broken transfer again, and the seconds in between


class JobGone(Exception):
    """The site took this job back: the film was replaced, or the game was deleted."""


class Site:
    def __init__(self, address: str, key: str):
        secure = address.startswith("https://") or address.startswith("http://127.0.0.1:")
        if not secure:
            raise SystemExit("FILM_ZOOM_SITE must start with https://")
        self.address, self.key = address.rstrip("/"), key

    def post(self, path: str, body: dict | None = None) -> dict | None:
        request = urllib.request.Request(
            f"{self.address}/api/film-zoom/{path}", json.dumps(body or {}).encode(),
            {"Authorization": f"Bearer {self.key}", "Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.loads(response.read()) if response.status == 200 else None
        except urllib.error.HTTPError as error:
            if error.code == 409:
                raise JobGone from None
            raise


def download(url: str, to: Path, beat: Callable[[], None]) -> None:
    """Picks up where it stopped when the connection drops, because a game can take hours on a slow one."""
    size, stuck = None, 0
    while size is None or to.stat().st_size < size:
        have = to.stat().st_size if to.exists() else 0
        try:
            request = urllib.request.Request(url, headers={"Range": f"bytes={have}-"} if have else {})
            with urllib.request.urlopen(request, timeout=120) as response, open(to, "ab" if response.status == 206 else "wb") as f:
                if response.status != 206:
                    have = 0
                size = have + int(response.headers["Content-Length"])
                while part := response.read(1 << 20):
                    f.write(part)
                    beat()
        except urllib.error.HTTPError:
            raise    # the site said no, so asking again won't help
        except OFFLINE:
            pass
        now = to.stat().st_size if to.exists() else 0
        stuck = 0 if now > have else stuck + 1
        if stuck >= TRIES:
            raise ConnectionError("The film did not download completely.")
        if size is None or now < size:
            time.sleep(PAUSE)
            beat()


def upload(url: str, film: Path, beat: Callable[[], None]) -> None:
    """One streamed upload. Never reads the whole film into memory."""
    def parts():
        with open(film, "rb") as f:
            while piece := f.read(1 << 20):
                yield piece
                beat()

    part = urllib.parse.urlsplit(url)
    kind = http.client.HTTPSConnection if part.scheme == "https" else http.client.HTTPConnection
    connection = kind(part.netloc, timeout=600)
    try:
        connection.request("PUT", f"{part.path}?{part.query}" if part.query else part.path, parts(),
                           {"Content-Type": "video/mp4", "Content-Length": str(film.stat().st_size)})
        response = connection.getresponse()
        response.read()
        if response.status not in (200, 201):
            raise ConnectionError(f"The copy was not accepted ({response.status}).")
    finally:
        connection.close()


@contextlib.contextmanager
def stay_awake():
    """A Mac left alone goes to sleep and drops the job. This holds that off while a film is being made."""
    if sys.platform != "darwin":
        yield
        return
    keeper = subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())])
    try:
        yield
    finally:
        keeper.terminate()
        keeper.wait()


def trouble(error: BaseException) -> str:
    """Why the site can't be used right now, in words that help. Never the address, the key or a link."""
    code = error.code if isinstance(error, urllib.error.HTTPError) else None
    if code == 404:
        return "waiting: zoomed copies are not turned on at the site yet"
    if code == 401:
        return "waiting: the site has a different key"
    return f"waiting: the site can't be reached ({code or type(error).__name__})"


def run_one(site: Site, finder: Finder | None = None) -> bool:
    """False when no film is waiting."""
    job = site.post("claim")
    if not job:
        return False
    game, token = job["gameId"], job["runToken"]
    tell = lambda step, **body: site.post(f"{game}/{step}", {"runToken": token, **body})
    last = [0.0]

    def progress(share: float) -> None:
        if time.time() - last[0] > 20:
            last[0] = time.time()
            try:
                tell("progress", progress=share)
            except OFFLINE:
                pass    # a short outage is fine, the site waits ten minutes before giving the job away

    print(f"game {game}: started", flush=True)
    try:
        with stay_awake(), tempfile.TemporaryDirectory(prefix="film-zoom-") as folder:
            film, out = Path(folder) / "film", Path(folder) / "zoomed.mp4"
            download(job["filmUrl"], film, lambda: progress(0))
            result = make(str(film), str(out), job["settings"], progress=progress, finder=finder)
            tell("progress", progress=.99)
            for left in reversed(range(TRIES)):
                try:
                    upload(tell("upload")["uploadUrl"], out, lambda: progress(.99))
                    break
                except OFFLINE:
                    if not left:
                        raise
                    time.sleep(PAUSE)    # the film is made, so only send it again
            tell("done", note=result["note"])
        print(f"game {game}: done {json.dumps(result)}", flush=True)
    except JobGone:
        print(f"game {game}: no longer needed", flush=True)
    except Exception as error:
        final = isinstance(error, NothingToFollow)
        # Links in an error can open private film, so only our own words go in the log.
        print(f"game {game}: failed ({type(error).__name__})", flush=True)
        try:
            tell("failed", error=str(error) if final else "The zoomed copy could not be made.", final=final)
        except (JobGone, *OFFLINE):
            pass
    return True


def main() -> None:
    key = os.environ.get("FILM_ZOOM_WORKER_KEY", "")
    if len(key) < 32:
        raise SystemExit("Set FILM_ZOOM_WORKER_KEY to the same key the website has.")
    site, finder = Site(os.environ.get("FILM_ZOOM_SITE", ""), key), Finder()
    last = ""
    while True:
        try:
            worked, now = run_one(site, finder), "ready: watching for films to zoom"
        except OFFLINE as error:
            worked, now = False, trouble(error)
        if now != last:
            print(time.strftime("%b %d %H:%M"), now, flush=True)
            last = now
        if "--once" in sys.argv[1:] and not worked:
            return
        if not worked:
            time.sleep(60)


if __name__ == "__main__":
    main()
