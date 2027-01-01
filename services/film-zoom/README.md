# Zoomed copy that follows the play

Makes a second film from a saved game recording, closer in on the play. The recording itself is only read.

- **On this computer:** `python -m film_zoom game.webm zoomed.mp4 --colors blue white` (leave `--colors` out to have them picked from the film). For a phone on a stand: `--court "0.1,0.4 0.9,0.4 1,0.95 0,0.95"`, the court's corners as shares of the picture.
- **For the website:** `FILM_ZOOM_SITE=https://... FILM_ZOOM_WORKER_KEY=... python -m film_zoom.worker`. It asks the site for waiting films, one at a time. `--once` stops when none are left. It only reaches out, so nothing needs to be opened to the internet.

## Setup on a Mac

`mac/install.sh` does everything (Apple chip, macOS 15 or newer). Its first lines show the one line to paste in Terminal. It makes one folder, `~/stecstats-zoom`, then zooms up to 90 seconds of a film and says how long it took. Running it again keeps what is already downloaded. After that:

- `~/stecstats-zoom/zoom try` zooms a clip again.
- `~/stecstats-zoom/zoom on` makes the key, copies it for pasting into the site's secrets, and keeps the worker running while the Mac is awake.
- `key` copies the key again, `status` shows what it is doing, `off` stops it.

## Setup anywhere else

Python 3.12 or newer. ffmpeg isn't needed.

```
python3 -m venv .venv && . .venv/bin/activate
pip install --no-deps -r requirements.txt
```

The player-finding model (YOLOX-s, Apache-2.0, 34 MB) downloads by itself the first time and is checked against a fixed fingerprint.

## Turning it on for the website

Nothing shows and no table is made until the server has `FILM_ZOOM_WORKER_KEY` (32 characters or more). The next start creates one new table, `game_film_zooms`. Give the worker the same key. On Replit, first run `node lib/db/scripts/apply-dev-recording-schema.mjs` in the Shell: a publish copies the development database, and would offer to drop a table that only production has. Removing the key hides the feature again; copies already made stay in storage.

## How it decides where to look

1. About 8 times a second, find people and the ball. In between, measure how the phone itself moved from the walls and floor.
2. Join people over time. Count those who move, and leave out people standing around.
3. Phone on a stand: count only feet inside the court outline, until the phone moves. Held by hand: count mostly the two jersey colors, and lean halfway toward where the person was pointing the phone.
4. Frame that group, never closer than 3x, and smooth it using both past and future. When nothing is happening, show the whole picture, or a little less when the phone is held by hand.
5. Find the steadiest path that stays inside the film. The phone's own shaking and tilting are taken out, and the picture eases away from the film's edge instead of bumping into it.

It follows the group around the play, not one player, and it can only show what the phone was pointed at.

## Tests

`PYTHONPATH=.:tests python -m unittest discover -s tests`. They use made-up film. Never put real game film, frames or names in this repository, because it is public.
