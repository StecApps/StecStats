#!/bin/bash
# Sets up the zoomed copy on a Mac, then tries it on one film and shows how long it took.
#
#   V=<commit>; curl -fsSL https://raw.githubusercontent.com/StecApps/StecStats/$V/services/film-zoom/mac/install.sh | bash -s $V
#
# Everything goes in one folder, ~/stecstats-zoom. It needs no password, and changes nothing else on the Mac.
# Run it again any time: it keeps what it already has, and picks up a download that broke off.
set -euo pipefail

UV_URL="https://files.pythonhosted.org/packages/4f/b6/53273f03693939d28b735d44d37dadd578187efefab8f91e1b3fdfb5dbfe/uv-0.14.0-py3-none-macosx_11_0_arm64.whl"
UV_SHA256="facb765f1064d5831935155ff350e181a691aeb57671edac3df03e4fc19c43ee"
MODEL_URL="https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx"
MODEL_SHA256="c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063"
FILES=(README.md requirements.txt mac/zoom mac/install.sh film_zoom/{__init__,__main__,analyze,colors,finder,job,plan,render,tryout,worker}.py)

say() { printf '\n%s\n' "$1"; }
stop() { printf '\n%s\n' "$1" >&2; exit 1; }
is() { [[ -f "$1" ]] && echo "$2  $1" | shasum -a 256 -c - >/dev/null 2>&1; }

# With a bar that moves. Keeps the part it has when the connection drops, and goes on from there.
get() {
  local url="$1" to="$2" sha="$3"
  if is "$to" "$sha"; then return; fi
  if is "$to.part" "$sha"; then mv "$to.part" "$to"; return; fi
  curl -fL -# --retry 8 --retry-delay 5 --retry-all-errors -C - -o "$to.part" "$url" || stop "The connection dropped. Paste the same line again, and it carries on from here."
  mv "$to.part" "$to"
  is "$to" "$sha" || { rm -f "$to"; stop "A download was not what it should be, so it was thrown away. Paste the same line to try again."; }
}

# True when the Python from an earlier run already has exactly these tools.
ready() {
  [[ -x "$1/env/bin/python" ]] && "$1/env/bin/python" - "$2" >/dev/null 2>&1 <<'P'
import sys
from importlib.metadata import version
for line in open(sys.argv[1]):
    name, _, wanted = line.split("#")[0].strip().partition("==")
    assert not name or version(name) == wanted
P
}

# The first version of this script left its own temporary folder behind. Removes that one, and nothing else.
tidy_first_version() {
  local old
  for old in "${TMPDIR:-/tmp}"/tmp.*; do
    if [[ -d "$old" && ! -L "$old" && -O "$old" && -f "$old/code.tgz" && -f "$old/uv.zip" && -f "$old/code/services/film-zoom/mac/install.sh" ]]; then
      rm -rf "${old:?}"
    fi
  done
}

# One function, called on the last line, so a download that breaks off halfway runs nothing.
main() {
  local version="${1:-}" home="$HOME/stecstats-zoom" file
  [[ "$version" =~ ^[0-9a-f]{40}$ ]] || stop "The end of the line is missing. Copy the whole line and paste it again."
  [[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || stop "This needs a Mac with an Apple chip."
  (( $(sw_vers -productVersion | cut -d. -f1) >= 15 )) || stop "This needs macOS 15 or newer."
  (( $(df -g "$HOME" | awk 'NR==2 {print $4}') >= 6 )) || stop "This needs 6 GB of free space on the Mac."
  local keep="$home/downloads"
  mkdir -p "$keep"

  say "1 of 3: Getting the StecStats zoom code"
  rm -rf "$home/code.new"
  for file in "${FILES[@]}"; do
    mkdir -p "$home/code.new/$(dirname "$file")"
    curl -fsSL --retry 8 --retry-delay 5 --retry-all-errors -o "$home/code.new/$file" \
      "https://raw.githubusercontent.com/StecApps/StecStats/$version/services/film-zoom/$file" || stop "The connection dropped. Paste the same line again."
    printf '.'
  done
  echo " done"

  if ready "$home" "$home/code.new/requirements.txt"; then
    say "2 of 3: Python and the video tools are already here, so nothing to download"
  else
    say "2 of 3: Getting its own copy of Python and the video tools. This is about 140 MB, so it can take a while on slow internet."
    get "$UV_URL" "$keep/uv.zip" "$UV_SHA256"
    unzip -qo "$keep/uv.zip" -d "$keep/uv"
    local uv="$keep/uv/uv-0.14.0.data/scripts/uv"
    chmod +x "$uv"
    # What is already downloaded stays in the cache until everything is in, so a second try is short.
    export UV_NO_CONFIG=1 UV_CACHE_DIR="$keep/cache" UV_PYTHON_INSTALL_DIR="$home/python" UV_LINK_MODE=copy UV_HTTP_TIMEOUT=300 UV_CONCURRENT_DOWNLOADS=2
    "$uv" venv --clear --managed-python --python 3.13 "$home/env" &&
      "$uv" pip install --python "$home/env/bin/python" --no-deps --only-binary :all: -r "$home/code.new/requirements.txt" ||
      stop "The connection dropped. Paste the same line again, and it keeps what it already has."
  fi
  is "$home/yolox_s.onnx" "$MODEL_SHA256" || { echo "Getting the player finder (34 MB)"; get "$MODEL_URL" "$home/yolox_s.onnx" "$MODEL_SHA256"; }
  rm -rf "$home/code"
  mv "$home/code.new" "$home/code"
  cp "$home/code/mac/zoom" "$home/zoom"
  chmod +x "$home/zoom"
  rm -rf "$keep"
  tidy_first_version

  say "3 of 3: Trying it on a film"
  "$home/zoom" try ${2:+"$2"}
}

main "$@"
