#!/usr/bin/env bash
# Remove the "autoaccept" mod from the Herdr desktop app.
#
#   ./uninstall.sh [--home DIR] [--purge-state]
#
# Deletes only files this installer created (listed in its marker file) plus the
# files the Herdr app generates inside a mod folder. It never deletes recursively and
# leaves the folder in place, with a warning, if it still holds files it does not know.
set -euo pipefail

NAME="autoaccept"
MARKER=".managed-by-herdr-app-autoaccept"
# Written into every mod folder by the Herdr app itself.
GENERATED=(gpui-kit.d.ts herdr.d.ts jsconfig.json)

home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
purge=0

usage() {
  cat <<EOF
Usage: ./uninstall.sh [--home DIR] [--purge-state]

  --home DIR      Herdr app home (default: \$HERDR_APP_HOME or ~/.config/herdr-app)
  --purge-state   also remove the saved watchlist ("$NAME" key in shared.json).
                  Quit the Herdr app first, or it may write the key back.
EOF
}

die() {
  echo "uninstall: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --home) [ $# -ge 2 ] || die "--home needs a directory"; home="$2"; shift 2 ;;
    --purge-state) purge=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

dest="$home/mods/$NAME"

if [ ! -e "$dest" ] && [ ! -L "$dest" ]; then
  echo "uninstall: $dest does not exist; nothing to remove"
else
  [ -f "$dest/$MARKER" ] || die "$dest was not created by this installer (no $MARKER); refusing to touch it"

  echo "uninstall: if Auto-accept is running, close its window first: command palette -> \"Auto-accept: stop\" (the × button only hides it)."

  while IFS= read -r line; do
    case "$line" in
      file=*)
        name="${line#file=}"
        case "$name" in */* | "" | . | ..) continue ;; esac
        if [ -f "$dest/$name" ]; then rm -- "$dest/$name"; fi
        ;;
    esac
  done <"$dest/$MARKER"
  for name in "${GENERATED[@]}"; do
    if [ -f "$dest/$name" ]; then rm -- "$dest/$name"; fi
  done

  # Anything else in the folder is not ours: keep it, and keep the marker so a re-run
  # after you clean up still recognises the folder as this installer's.
  leftover="$(find "$dest" -mindepth 1 -maxdepth 1 ! -name "$MARKER" -print -quit)"
  if [ -n "$leftover" ]; then
    echo "uninstall: our files were removed, but $dest still holds files that are not ours; left in place:" >&2
    find "$dest" -mindepth 1 -maxdepth 1 ! -name "$MARKER" >&2
    echo "uninstall: remove them yourself, then run ./uninstall.sh again." >&2
  else
    rm -- "$dest/$MARKER"
    rmdir -- "$dest"
    echo "uninstall: removed $dest"
  fi
fi

if [ "$purge" -eq 1 ]; then
  shared="$home/shared.json"
  if [ -f "$shared" ]; then
    command -v jq >/dev/null 2>&1 || die "--purge-state needs jq"
    jq -e 'has("'"$NAME"'")' "$shared" >/dev/null 2>&1 || {
      echo "uninstall: no saved state in $shared"
      exit 0
    }
    backup="$shared.bak-$NAME-$(date +%Y%m%d-%H%M%S)"
    cp -- "$shared" "$backup"
    tmp="$shared.tmp-$$"
    jq 'del(."'"$NAME"'")' "$shared" >"$tmp" && mv -- "$tmp" "$shared"
    echo "uninstall: removed the saved watchlist (backup: $backup)"
  else
    echo "uninstall: no $shared; nothing to purge"
  fi
fi
