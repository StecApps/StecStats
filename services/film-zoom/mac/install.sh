#!/bin/bash
# Sets up the zoomed copy on a Mac, then tries it on one film and shows how long it took.
#
#   V=<commit>; curl -fsSL https://raw.githubusercontent.com/StecApps/StecStats/$V/services/film-zoom/mac/install.sh | bash -s $V
#
# Everything goes in one folder, ~/stecstats-zoom. It needs no password, and changes nothing else on the Mac.
set -euo pipefail

UV_URL="https://files.pythonhosted.org/packages/4f/b6/53273f03693939d28b735d44d37dadd578187efefab8f91e1b3fdfb5dbfe/uv-0.14.0-py3-none-macosx_11_0_arm64.whl"
UV_SHA256="facb765f1064d5831935155ff350e181a691aeb57671edac3df03e4fc19c43ee"

say() { printf '\n%s\n' "$1"; }
stop() { printf '\n%s\n' "$1" >&2; exit 1; }

# One function, called on the last line, so a download that breaks off halfway runs nothing.
main() {
  local version="${1:-}" home="$HOME/stecstats-zoom"
  [[ "$version" =~ ^[0-9a-f]{40}$ ]] || stop "The end of the line is missing. Copy the whole line and paste it again."
  [[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || stop "This needs a Mac with an Apple chip."
  (( $(sw_vers -productVersion | cut -d. -f1) >= 15 )) || stop "This needs macOS 15 or newer."
  (( $(df -g "$HOME" | awk 'NR==2 {print $4}') >= 6 )) || stop "This needs 6 GB of free space on the Mac."

  say "1 of 3: Getting the StecStats zoom code"
  mkdir -p "$home"
  local work; work="$(mktemp -d)"
  trap 'rm -rf "${work:?}"' EXIT
  curl -fsSL --retry 3 -o "$work/code.tgz" "https://codeload.github.com/StecApps/StecStats/tar.gz/$version"
  mkdir "$work/code"
  tar -xzf "$work/code.tgz" -C "$work/code" --strip-components 1
  rm -rf "$home/code.new"
  cp -R "$work/code/services/film-zoom" "$home/code.new"

  say "2 of 3: Getting its own copy of Python and the video tools (about 250 MB)"
  curl -fsSL --retry 3 -o "$work/uv.zip" "$UV_URL"
  echo "$UV_SHA256  $work/uv.zip" | shasum -a 256 -c - >/dev/null || stop "A download was not what it should be, so nothing was installed. Try again."
  unzip -q "$work/uv.zip" -d "$work/uv"
  local uv="$work/uv/uv-0.14.0.data/scripts/uv"
  chmod +x "$uv"
  export UV_NO_CONFIG=1 UV_CACHE_DIR="$work/cache" UV_PYTHON_INSTALL_DIR="$home/python" UV_LINK_MODE=copy
  "$uv" venv --quiet --clear --managed-python --python 3.13 "$home/env"
  "$uv" pip install --quiet --python "$home/env/bin/python" --no-deps --only-binary :all: -r "$home/code.new/requirements.txt"
  rm -rf "$home/code"
  mv "$home/code.new" "$home/code"
  cp "$home/code/mac/zoom" "$home/zoom"
  chmod +x "$home/zoom"

  say "3 of 3: Trying it on a film"
  "$home/zoom" try ${2:+"$2"}
}

main "$@"
