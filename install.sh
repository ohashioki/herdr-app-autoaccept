#!/usr/bin/env bash
# Install (or update) the "autoaccept" mod into the Herdr desktop app.
#
#   ./install.sh [--home DIR] [--force] [--no-check]
#
# It only ever writes inside <home>/mods/autoaccept/. It does not touch layouts, keys.json,
# settings.json or any other mod. Remove it again with ./uninstall.sh.
set -euo pipefail

NAME="autoaccept"
VERSION="0.1.1"
FILES=(main.js detect.js limiter.js state.js mod.json)
MARKER=".managed-by-herdr-app-autoaccept"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
src="$here/mods/$NAME"
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
force=0
check=1

usage() {
  cat <<EOF
Usage: ./install.sh [--home DIR] [--force] [--no-check]

  --home DIR   Herdr app home (default: \$HERDR_APP_HOME or ~/.config/herdr-app)
  --force      take over an existing mods/$NAME that this installer did not create
               (the old folder is moved aside to mods/$NAME.bak-<time>, never deleted)
  --no-check   skip \`herdr-app check\` on the files before installing
EOF
}

die() {
  echo "install: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --home) [ $# -ge 2 ] || die "--home needs a directory"; home="$2"; shift 2 ;;
    --force) force=1; shift ;;
    --no-check) check=0; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

for f in "${FILES[@]}"; do
  [ -f "$src/$f" ] || die "missing source file: $src/$f"
done
[ -d "$home" ] || die "Herdr app home not found: $home (start the Herdr app once, or pass --home)"

dest="$home/mods/$NAME"
mkdir -p "$home/mods"

updating=0
if [ -e "$dest" ] || [ -L "$dest" ]; then
  if [ -f "$dest/$MARKER" ]; then
    updating=1
  elif [ "$force" -eq 1 ]; then
    backup="$dest.bak-$(date +%Y%m%d-%H%M%S)"
    mv -- "$dest" "$backup"
    echo "install: moved the existing folder to $backup"
  else
    die "$dest already exists and was not created by this installer (use --force to move it aside)"
  fi
fi

# Verify the files in a scratch copy first, so a broken build never reaches the live app.
stage_root=""
cleanup() {
  [ -n "$stage_root" ] && [ -d "$stage_root/$NAME" ] || return 0
  # Only the files we put there, plus the ones the Herdr app generates; never a recursive delete.
  for f in "${FILES[@]}" gpui-kit.d.ts herdr.d.ts jsconfig.json; do
    if [ -f "$stage_root/$NAME/$f" ]; then rm -- "$stage_root/$NAME/$f"; fi
  done
  rmdir -- "$stage_root/$NAME" "$stage_root" 2>/dev/null || true
}
trap cleanup EXIT

if [ "$check" -eq 1 ]; then
  if command -v herdr-app >/dev/null 2>&1; then
    stage_root="$(mktemp -d "${TMPDIR:-/tmp}/herdr-autoaccept.XXXXXX")"
    stage="$stage_root/$NAME"
    mkdir -p "$stage"
    for f in "${FILES[@]}"; do cp -- "$src/$f" "$stage/$f"; done
    echo "install: herdr-app check ..."
    herdr-app check "$stage" || die "herdr-app check failed; nothing was installed"
  else
    echo "install: herdr-app not on PATH; skipping the check (use --no-check to silence this)" >&2
  fi
fi

mkdir -p "$dest"

# Update: drop files an earlier version of this installer put there that we no longer ship.
if [ "$updating" -eq 1 ]; then
  while IFS= read -r line; do
    case "$line" in
      file=*)
        old="${line#file=}"
        case "$old" in */* | "" | . | ..) continue ;; esac # only plain names inside the folder
        keep=0
        for f in "${FILES[@]}"; do [ "$f" = "$old" ] && keep=1; done
        if [ "$keep" -eq 0 ] && [ -f "$dest/$old" ]; then rm -- "$dest/$old"; fi
        ;;
    esac
  done <"$dest/$MARKER"
fi

for f in "${FILES[@]}"; do cp -- "$src/$f" "$dest/$f"; done
{
  echo "version=$VERSION"
  for f in "${FILES[@]}"; do echo "file=$f"; done
} >"$dest/$MARKER"

if [ "$updating" -eq 1 ]; then echo "install: updated $dest (v$VERSION)"; else echo "install: installed $dest (v$VERSION)"; fi
cat <<EOF

Next:
  1. In the Herdr app open the command palette and run  "Auto-accept: open panel".
     (The app reloads mod files on its own; no restart needed.)
  2. Click an agent in the panel to watch it. Nothing is accepted until you do.
  3. The mode in the panel (Off / Watchlist / All) is the on/off switch. The header's  –  (mini
     window) and  ×  (hide) only change what you see: it keeps running. Get the panel back with
     "Auto-accept: open panel"; "Auto-accept: stop" turns it off and closes the window.
     (If you updated, run "Auto-accept: open panel" once so the new window size applies.)

Remove:  ./uninstall.sh
EOF
