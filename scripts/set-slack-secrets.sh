#!/usr/bin/env bash
# Asks for the three Slack values and saves each under the right name.
# Run: npm run slack-secrets
# Optional: pass the names of wrongly named secrets to delete them first.
set -euo pipefail
cd "$(dirname "$0")/.."

for wrong_name in "$@"; do
  echo "Deleting wrongly named secret: ${wrong_name:0:6}..."
  echo y | npx wrangler secret delete "$wrong_name" >/dev/null 2>&1 || echo "  (already gone)"
done

save() {
  local name="$1" label="$2" value=""
  while [ -z "$value" ]; do
    read -rsp "Paste the Slack ${label}, then press Enter (hidden): " value
    echo
  done
  printf '%s' "$value" | npx wrangler secret put "$name" >/dev/null
  echo "  saved ${name} (${#value} characters)"
}

echo "Slack app > Basic Information > App Credentials"
save SLACK_CLIENT_ID "Client ID"
save SLACK_CLIENT_SECRET "Client Secret"
save SLACK_SIGNING_SECRET "Signing Secret"

echo "Deploying..."
npx wrangler deploy >/dev/null
echo "Done."
