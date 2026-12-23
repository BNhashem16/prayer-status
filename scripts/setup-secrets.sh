#!/usr/bin/env bash
# Sets every secret the Worker needs, then deploys.
# Run from the project folder: npm run setup
set -euo pipefail
cd "$(dirname "$0")/.."

echo "1/3  Creating the two random keys (nothing to type)..."
openssl rand -base64 32 | npx wrangler secret put TOKEN_ENCRYPTION_KEY
openssl rand -hex 32 | npx wrangler secret put APP_SECRET

echo
echo "2/3  Slack values. Open your Slack app > Basic Information > App Credentials,"
echo "     copy each value and paste it when asked:"
npx wrangler secret put SLACK_CLIENT_ID
npx wrangler secret put SLACK_CLIENT_SECRET
npx wrangler secret put SLACK_SIGNING_SECRET

echo
echo "3/3  Deploying..."
npx wrangler deploy
echo "Done."
