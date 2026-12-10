#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8089}"
echo "MUA3 viewer: http://localhost:${PORT}"
python3 -m http.server "$PORT"
