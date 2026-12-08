#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js not found. Please install Node.js 20+ LTS."
  exit 1
fi

echo "[OK] Node $(node -v)"

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  cp ".env.example" ".env"
  echo "[OK] Created .env from .env.example"
fi

if [ ! -d "node_modules" ]; then
  echo "[1/2] Installing dependencies..."
  npm install
fi

if [ ! -f "packages/server/dist/index.js" ] || [ ! -f "packages/web/dist/index.html" ]; then
  echo "[2/2] Building workspaces..."
  npm run build
fi

echo "[OK] Launching Liora standalone desktop app..."
exec npm run desktop
