#!/usr/bin/env bash
set -euo pipefail
# Cloudflare Workers Builds: fetch upstream LibreTV, apply local fixes, build with OpenNext
rm -rf /tmp/libretv-build
git clone --depth 1 --branch v2.24.5 https://github.com/LibreSpark/LibreTV.git /tmp/libretv-build || git clone --depth 1 https://github.com/LibreSpark/LibreTV.git /tmp/libretv-build
cp deploy/ssrf.ts /tmp/libretv-build/src/lib/ssrf.ts
cp deploy/store.ts /tmp/libretv-build/src/lib/store.ts
cp deploy/types.ts /tmp/libretv-build/src/lib/types.ts
cp deploy/client-api.ts /tmp/libretv-build/src/lib/client-api.ts
cp deploy/page.tsx /tmp/libretv-build/src/app/page.tsx
cp deploy/source-home.tsx /tmp/libretv-build/src/components/source-home.tsx
mkdir -p /tmp/libretv-build/src/app/api/home
cp deploy/home-route.ts /tmp/libretv-build/src/app/api/home/route.ts
cp deploy/wrangler.jsonc deploy/open-next.config.ts /tmp/libretv-build/
cd /tmp/libretv-build
npm install --no-audit --no-fund
npm install -D @opennextjs/cloudflare@^1.21.2 wrangler@^4 --no-audit --no-fund
npx opennextjs-cloudflare build
