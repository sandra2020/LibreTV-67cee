#!/usr/bin/env bash
set -euo pipefail
# Cloudflare Workers Builds: fetch upstream LibreTV, apply local fixes, build with OpenNext
rm -rf /tmp/libretv-build
git clone --depth 1 --branch v2.24.5 https://github.com/LibreSpark/LibreTV.git /tmp/libretv-build || git clone --depth 1 https://github.com/LibreSpark/LibreTV.git /tmp/libretv-build
cp deploy/ssrf.ts /tmp/libretv-build/src/lib/ssrf.ts
cp deploy/store.ts /tmp/libretv-build/src/lib/store.ts
cp deploy/wrangler.jsonc deploy/open-next.config.ts /tmp/libretv-build/
cd /tmp/libretv-build
npm install --no-audit --no-fund
npm install -D @opennextjs/cloudflare@^1.21.2 wrangler@^4 --no-audit --no-fund
npx opennextjs-cloudflare build
