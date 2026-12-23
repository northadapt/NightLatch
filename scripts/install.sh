#!/bin/bash
# Installs or updates NightLatch.
#   curl -fsSL https://github.com/__REPO__/releases/latest/download/install.sh | bash
set -euo pipefail

REPO="__REPO__"   # filled in at release
APP="NightLatch.app"

say()  { printf '%s\n' "$*"; }
stop() { printf '\nNightLatch was not installed. %s\n' "$*" >&2; exit 1; }

# in a function so a half downloaded script does nothing
main() {
  [ "$(uname -s)" = "Darwin" ] || stop "It only runs on a Mac."
  local major; major="$(sw_vers -productVersion | cut -d. -f1)"
  [ "$major" -ge 13 ] || stop "It needs macOS 13 or newer."

  # uname says x86_64 under rosetta
  local arch=x64
  if [ "$(uname -m)" = arm64 ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then arch=arm64; fi

  local file="Nightlatch-$arch.zip" from="https://github.com/$REPO/releases/latest/download"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT

  say "Downloading NightLatch..."
  curl -fL --proto '=https' --progress-bar -o "$tmp/$file" "$from/$file" || stop "The download failed. Check your connection and try again."
  curl -fsSL --proto '=https' -o "$tmp/sums" "$from/SHA256SUMS.txt" || stop "The download failed. Check your connection and try again."

  local want got
  want="$(awk -v f="$file" '$2 == f { print $1 }' "$tmp/sums")"
  got="$(shasum -a 256 "$tmp/$file" | awk '{ print $1 }')"
  [ -n "$want" ] && [ "$want" = "$got" ] || stop "The download does not match the release. Try again."

  ditto -xk "$tmp/$file" "$tmp/out" || stop "The download could not be unpacked."
  codesign --verify --deep --strict "$tmp/out/$APP" || stop "The app inside the download is damaged."

  # keep it where it already is
  local dest=/Applications
  if [ ! -w "$dest" ] || { [ ! -e "$dest/$APP" ] && [ -e "$HOME/Applications/$APP" ]; }; then dest="$HOME/Applications"; fi
  mkdir -p "$dest"

  if pgrep -xiq nightlatch; then
    say "Closing the running copy..."
    osascript -e 'tell application id "io.github.nightlatch" to quit' >/dev/null 2>&1 || true
    local i=0
    while pgrep -xiq nightlatch; do
      i=$((i + 1)); [ "$i" -le 20 ] || stop "Quit NightLatch, then run this again."
      sleep 0.5
    done
  fi

  if [ -e "$dest/$APP" ]; then mv "$dest/$APP" "$tmp/old.app" || stop "The old copy in $dest could not be replaced."; fi
  if ! ditto "$tmp/out/$APP" "$dest/$APP"; then
    rm -rf "${dest:?}/$APP"
    if [ -e "$tmp/old.app" ]; then mv "$tmp/old.app" "$dest/$APP"; fi
    stop "It could not be copied to $dest."
  fi

  say "Done. NightLatch is in $dest."
  open "$dest/$APP"
}

main
