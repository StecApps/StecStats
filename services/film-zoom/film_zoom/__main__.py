"""Zoom a film on this computer: python -m film_zoom game.webm zoomed.mp4 --colors blue white"""
import argparse
import json

from .colors import NAMES
from .job import make


def main() -> None:
    p = argparse.ArgumentParser(prog="film_zoom", description="Makes a zoomed copy that follows the play. The film itself is only read.")
    p.add_argument("film")
    p.add_argument("out")
    p.add_argument("--colors", nargs="+", metavar="COLOR", choices=NAMES, default=[], help="one or two jersey colors; left out, they are picked from the film")
    p.add_argument("--court", metavar="X,Y X,Y ...", help="court corners as shares of the picture, for a phone on a stand")
    p.add_argument("--start", type=float, default=0)
    p.add_argument("--stop", type=float)
    a = p.parse_args()
    settings = ({"filmed": "stand", "outline": [[float(v) for v in c.split(",")] for c in a.court.split()]} if a.court
                else {"filmed": "hand", "teams": a.colors[:2]})
    shown = [-1]

    def show(share: float) -> None:
        if int(share * 20) != shown[0]:
            shown[0] = int(share * 20)
            print(f"{share:.0%}", flush=True)

    print(json.dumps(make(a.film, a.out, settings, a.start, a.stop, show), indent=2))


if __name__ == "__main__":
    main()
