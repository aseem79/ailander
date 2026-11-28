#!/usr/bin/env sh
# ailander launcher for Linux/macOS.  Usage: public/ailander.sh <profile_path>
set -e
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
command -v node >/dev/null 2>&1 || { echo "[ailander] Node.js 18+ is required: https://nodejs.org" >&2; exit 1; }
exec node "$DIR/.ailander/cli.mjs" "$@"
