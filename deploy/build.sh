#!/usr/bin/env bash
set -euo pipefail
# Cloudflare Workers Builds: fetch upstream LibreTV, apply local fixes, build with OpenNext
rm -rf /tmp/libretv-build
git clone --depth 1 --branch v2.24.5 https://github.com/LibreSpark/LibreTV.git /tmp/libretv-build || git clone --depth 1 https://github.com/LibreSpark/LibreTV.git /tmp/libretv-build
cp deploy/api-guard.ts /tmp/libretv-build/src/lib/api-guard.ts
cp deploy/ssrf.ts /tmp/libretv-build/src/lib/ssrf.ts
cp deploy/m3u8.ts /tmp/libretv-build/src/lib/m3u8.ts
cp deploy/hls-loader.ts /tmp/libretv-build/src/lib/hls-loader.ts
cp deploy/video-cache.ts /tmp/libretv-build/src/lib/video-cache.ts
cp deploy/store.ts /tmp/libretv-build/src/lib/store.ts
cp deploy/types.ts /tmp/libretv-build/src/lib/types.ts
cp deploy/client-api.ts /tmp/libretv-build/src/lib/client-api.ts
cp deploy/page.tsx /tmp/libretv-build/src/app/page.tsx
cp deploy/source-home.tsx /tmp/libretv-build/src/components/source-home.tsx
cp deploy/layout.tsx /tmp/libretv-build/src/app/layout.tsx
cp deploy/manifest.ts /tmp/libretv-build/src/app/manifest.ts
cp deploy/globals.css /tmp/libretv-build/src/app/globals.css
cp deploy/header.tsx /tmp/libretv-build/src/components/header.tsx
cp deploy/source-manager.tsx /tmp/libretv-build/src/components/source-manager.tsx
cp deploy/live-source-manager.tsx /tmp/libretv-build/src/components/live-source-manager.tsx
cp deploy/live-player.tsx /tmp/libretv-build/src/components/live-player.tsx
cp deploy/player-shell.tsx /tmp/libretv-build/src/components/player-shell.tsx
cp deploy/video-card.tsx /tmp/libretv-build/src/components/video-card.tsx
mkdir -p /tmp/libretv-build/src/app/watch
cp deploy/watch-page.tsx /tmp/libretv-build/src/app/watch/page.tsx
cp deploy/music-source-manager.tsx /tmp/libretv-build/src/components/music-source-manager.tsx
cp deploy/lx-runner.ts /tmp/libretv-build/src/lib/lx-runner.ts
cp deploy/book-source-manager.tsx /tmp/libretv-build/src/components/book-source-manager.tsx
cp deploy/comic-source-manager.tsx /tmp/libretv-build/src/components/comic-source-manager.tsx
cp deploy/subscription-sync.ts /tmp/libretv-build/src/lib/subscription-sync.ts
cp deploy/site-footer.tsx /tmp/libretv-build/src/components/site-footer.tsx
cp deploy/about-page.tsx /tmp/libretv-build/src/app/about/page.tsx
cp deploy/favicon.svg /tmp/libretv-build/public/favicon.svg
cp deploy/robots.txt /tmp/libretv-build/public/robots.txt
mkdir -p /tmp/libretv-build/src/app/api/home
cp deploy/home-route.ts /tmp/libretv-build/src/app/api/home/route.ts
mkdir -p /tmp/libretv-build/src/app/api/search
cp deploy/search-route.ts /tmp/libretv-build/src/app/api/search/route.ts
mkdir -p /tmp/libretv-build/src/app/api/detail
cp deploy/detail-route.ts /tmp/libretv-build/src/app/api/detail/route.ts
mkdir -p /tmp/libretv-build/src/app/api/source/test
cp deploy/source-test-route.ts /tmp/libretv-build/src/app/api/source/test/route.ts
cp deploy/art-lib.ts /tmp/libretv-build/src/lib/art-lib.ts
mkdir -p /tmp/libretv-build/src/app/api/art-detail
cp deploy/art-detail-route.ts /tmp/libretv-build/src/app/api/art-detail/route.ts
cp deploy/env-sources.ts /tmp/libretv-build/src/lib/env-sources.ts
cp deploy/env-live-sources.ts /tmp/libretv-build/src/lib/env-live-sources.ts
cp deploy/env-music-sources.ts /tmp/libretv-build/src/lib/env-music-sources.ts
mkdir -p /tmp/libretv-build/src/app/api/music
cp deploy/music-route.ts /tmp/libretv-build/src/app/api/music/route.ts
mkdir -p /tmp/libretv-build/src/app/music
cp deploy/music-page.tsx /tmp/libretv-build/src/app/music/page.tsx
cp deploy/env-book-sources.ts /tmp/libretv-build/src/lib/env-book-sources.ts
cp deploy/legado.ts /tmp/libretv-build/src/lib/legado.ts
mkdir -p /tmp/libretv-build/src/app/api/novel
cp deploy/novel-route.ts /tmp/libretv-build/src/app/api/novel/route.ts
mkdir -p /tmp/libretv-build/src/app/novel
cp deploy/novel-page.tsx /tmp/libretv-build/src/app/novel/page.tsx
cp deploy/env-comic-sources.ts /tmp/libretv-build/src/lib/env-comic-sources.ts
mkdir -p /tmp/libretv-build/src/app/api/comic
cp deploy/comic-route.ts /tmp/libretv-build/src/app/api/comic/route.ts
mkdir -p /tmp/libretv-build/src/app/comic
cp deploy/comic-page.tsx /tmp/libretv-build/src/app/comic/page.tsx
mkdir -p /tmp/libretv-build/src/app/api/status
cp deploy/status-route.ts /tmp/libretv-build/src/app/api/status/route.ts
cp deploy/proxy-handlers.ts /tmp/libretv-build/src/lib/proxy-handlers.ts
cp deploy/next.config.ts /tmp/libretv-build/next.config.ts
cp deploy/robots.ts /tmp/libretv-build/src/app/robots.ts
mkdir -p /tmp/libretv-build/src/app/api/auth
cp deploy/auth-route.ts /tmp/libretv-build/src/app/api/auth/route.ts
mkdir -p /tmp/libretv-build/src/app/api/stats
cp deploy/stats-route.ts /tmp/libretv-build/src/app/api/stats/route.ts
cp deploy/wrangler.jsonc deploy/open-next.config.ts /tmp/libretv-build/
cd /tmp/libretv-build
npm install --no-audit --no-fund
npm install -D @opennextjs/cloudflare@^1.21.2 wrangler@^4 --no-audit --no-fund
npx opennextjs-cloudflare build
