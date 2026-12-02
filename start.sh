#!/bin/sh
# YuntechTTY 啟動程式（macOS／Linux）：./start.sh [--dev | --rebuild]
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "[YuntechTTY] 找不到 Node.js，請先安裝 Node.js 22 LTS：https://nodejs.org/"; exit 1; }
exec node scripts/start.mjs "$@"
