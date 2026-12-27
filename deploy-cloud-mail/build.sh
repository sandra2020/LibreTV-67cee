#!/bin/bash
set -e
rm -rf /tmp/cloud-mail-build
git clone https://github.com/maillab/cloud-mail.git /tmp/cloud-mail-build
cd /tmp/cloud-mail-build
git checkout 1173099728448b843038ba3a44cb78f5003c21eb
cp "$OLDPWD/deploy-cloud-mail/wrangler.toml" mail-worker/wrangler.toml
cd mail-worker
corepack enable || true
pnpm install --no-frozen-lockfile || npm install
