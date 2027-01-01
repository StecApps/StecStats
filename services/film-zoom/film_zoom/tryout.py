"""Zooms up to 90 seconds of a film on this computer, and says how long a whole game would take."""
from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

from .finder import Finder
from .job import NothingToFollow, _length, make

CLIP = "stecstats-wide-clip.mp4"
SECONDS = 90


def spoken(seconds: float) -> str:
    minutes, rest = divmod(round(seconds), 60)
    if minutes >= 60:
        return f"{minutes // 60} h {minutes % 60} min"
    return f"{minutes} min {rest} s" if minutes else f"{rest} s"


def pick() -> Path | None:
    """The test clip from Downloads, or any film the person chooses."""
    clip = Path.home() / "Downloads" / CLIP
    if clip.exists():
        return clip
    print("Pick a game film in the window that just opened.", flush=True)
    chosen = subprocess.run(["osascript", "-e", 'POSIX path of (choose file with prompt "Pick a game film to zoom")'],
                            capture_output=True, text=True)
    return Path(chosen.stdout.strip()) if chosen.returncode == 0 and chosen.stdout.strip() else None


def main() -> None:
    film = Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 else pick()
    if film is None or not film.exists():
        raise SystemExit("No film was picked. To try again: ~/stecstats-zoom/zoom try")
    out = Path.home() / "stecstats-zoom" / "zoomed-clip.mp4"
    out.parent.mkdir(exist_ok=True)
    print(f"Zooming the first {SECONDS} seconds of {film.name}. The film itself is only read.", flush=True)
    finder = Finder()
    shown = [0]

    def show(share: float) -> None:
        if int(share * 10) > shown[0]:
            shown[0] = int(share * 10)
            print(f"  {shown[0]}0%", flush=True)

    began = time.time()
    try:
        length = min(SECONDS, _length(str(film)) or SECONDS)
        made = make(str(film), str(out), {"filmed": "hand", "teams": []}, stop=SECONDS, progress=show, length=length, finder=finder)
    except NothingToFollow as error:
        raise SystemExit(str(error)) from None
    except PermissionError:
        raise SystemExit("The Mac didn't let Terminal open that film. Move it to your home folder, or allow Terminal under "
                         "System Settings > Privacy & Security > Files & Folders. Then: ~/stecstats-zoom/zoom try") from None
    took, seconds = time.time() - began, max(1.0, made["film_seconds"])
    print(f"\nDone. {spoken(seconds)} of film took {spoken(took)}.")
    print(f"A 40-minute recording would take about {spoken(2400 * took / seconds)} on this Mac, plus the time to download it and send the copy back.")
    print(f"(finding {made['find_seconds']} s, planning {made['plan_seconds']} s, writing {made['write_seconds']} s, typical zoom {made['typical_zoom']}x)")
    print(f"The zoomed clip is {out}")
    if sys.platform == "darwin":
        subprocess.run(["open", str(out)], check=False)


if __name__ == "__main__":
    main()
