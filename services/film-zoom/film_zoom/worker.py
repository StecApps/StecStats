"""Asks StecStats for a film to zoom, makes the copy here, and sends it back.

    FILM_ZOOM_SITE=https://... FILM_ZOOM_WORKER_KEY=... python -m film_zoom.worker [--once]

It only reaches out, so the computer needs no open ports. Film is kept in a temporary folder and deleted after each job.
"""
from __future__ import annotations

import http.client
import json
import os
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .finder import Finder
from .job import NothingToFollow, make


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


def download(url: str, to: Path) -> None:
    with urllib.request.urlopen(url, timeout=120) as response, open(to, "wb") as f:
        shutil.copyfileobj(response, f, 1 << 20)
        expected = response.headers.get("Content-Length")
    if expected and to.stat().st_size != int(expected):
        raise ConnectionError("The film did not download completely.")


def upload(url: str, film: Path) -> None:
    """One streamed upload. Never reads the whole film into memory."""
    part = urllib.parse.urlsplit(url)
    kind = http.client.HTTPSConnection if part.scheme == "https" else http.client.HTTPConnection
    connection = kind(part.netloc, timeout=600)
    try:
        with open(film, "rb") as f:
            connection.request("PUT", f"{part.path}?{part.query}" if part.query else part.path, f,
                               {"Content-Type": "video/mp4", "Content-Length": str(film.stat().st_size)})
        response = connection.getresponse()
        response.read()
        if response.status not in (200, 201):
            raise ConnectionError(f"The copy was not accepted ({response.status}).")
    finally:
        connection.close()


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
            except (urllib.error.URLError, TimeoutError):
                pass    # a short outage is fine, the site waits ten minutes before giving the job away

    print(f"game {game}: started", flush=True)
    try:
        with tempfile.TemporaryDirectory(prefix="film-zoom-") as folder:
            film, out = Path(folder) / "film", Path(folder) / "zoomed.mp4"
            download(job["filmUrl"], film)
            result = make(str(film), str(out), job["settings"], progress=progress, finder=finder)
            tell("progress", progress=.99)
            upload(tell("upload")["uploadUrl"], out)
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
        except (JobGone, urllib.error.URLError, TimeoutError):
            pass
    return True


def main() -> None:
    key = os.environ.get("FILM_ZOOM_WORKER_KEY", "")
    if len(key) < 32:
        raise SystemExit("Set FILM_ZOOM_WORKER_KEY to the same key the website has.")
    site, finder = Site(os.environ.get("FILM_ZOOM_SITE", ""), key), Finder()
    while True:
        try:
            worked = run_one(site, finder)
        except (urllib.error.URLError, TimeoutError) as error:
            print(f"site not reachable ({type(error).__name__})", flush=True)
            worked = False
        if "--once" in sys.argv[1:] and not worked:
            return
        if not worked:
            time.sleep(60)


if __name__ == "__main__":
    main()
