# LibreTV v2 Cloudflare Workers 自动部署

分支 `libretv-v2` 由 Cloudflare Workers Builds 监听：push 后自动构建部署到 Worker `libretv-v2-preview`。
构建脚本拉取上游 LibreSpark/LibreTV v2.24.5，覆盖 `deploy/ssrf.ts`（Workers 上改走全局 fetch，修复 undici ALPNProtocols 报错），用 OpenNext 构建，wrangler deploy 部署（保留现有 PASSWORD secret）。
