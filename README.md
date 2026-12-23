# Prayer Status for Slack

When it is time to pray, your Slack status changes to 🕌 **At prayer** and your notifications pause. When you are back, your old status returns. It runs every day on its own, using the prayer times for your city.

It costs nothing to run. It uses only free services:

| Part | Service | Free limit | This app uses |
| --- | --- | --- | --- |
| Code and cron | Cloudflare Workers (Free plan) | 100,000 requests/day, 5 cron triggers | about 1,500 runs/day, 2 cron triggers |
| Database | Cloudflare D1 | 5 GB, 5 million reads/day | a few MB |
| Prayer times | [Aladhan API](https://aladhan.com/prayer-times-api) | free, no key | 1 request per city per day |
| Slack app | Slack | free | — |

No credit card is needed for any of them.

## What each user can set

Type `/prayer` in Slack:

| Command | What it does |
| --- | --- |
| `/prayer settings` | Show your settings |
| `/prayer today` | Show today's prayer times |
| `/prayer pause` / `/prayer resume` | Stop or restart it |
| `/prayer prayers dhuhr, asr, maghrib` | Choose prayers (`all`, or Arabic names: `الظهر العصر`) |
| `/prayer duration 20` | Minutes per prayer (5–120) |
| `/prayer jumuah 60` | Minutes for Jumu'ah on Friday (10–180) |
| `/prayer offset 5` | Start this many minutes after the adhan (0–30) |
| `/prayer city` | Pick your governorate (all 27 in Egypt) from a dropdown |
| `/prayer city Dubai, UAE` | A city outside Egypt, typed as city and country |
| `/prayer method 5` | [Calculation method](https://aladhan.com/calculation-methods) (Egypt = 5) |
| `/prayer emoji :mosque:` | Status emoji |
| `/prayer text At prayer` | Status text |
| `/prayer dnd on` / `off` | Pause notifications too, or only set the status |
| `/prayer disconnect` | Revoke access and delete your data |

Defaults: Cairo, Egypt, method 5, Dhuhr + Asr + Maghrib, 20 minutes, Jumu'ah 60 minutes, Do Not Disturb on.

If you already have a status (for example "Vacation"), it is saved and put back after the prayer. If you change your status during the prayer, your change is kept.

## Set it up (about 15 minutes, once per workspace)

You need Node.js 20 or newer, a free [Cloudflare account](https://dash.cloudflare.com/sign-up) and a Slack workspace where you can add apps.

1. **Get the code and log in to Cloudflare**

   ```bash
   git clone https://github.com/BNhashem16/prayer-status.git
   cd prayer-status
   npm install
   npx wrangler login
   ```

2. **Create the database.** Copy the `database_id` it prints into `wrangler.toml`.

   ```bash
   npx wrangler d1 create prayer-status
   npm run db:migrate:remote
   ```

3. **Deploy once to get your URL.**

   ```bash
   npm run deploy
   ```

   It prints a URL like `https://prayer-status.<your-subdomain>.workers.dev`. Put it in `APP_URL` in `wrangler.toml`.

4. **Create the Slack app.** Open [api.slack.com/apps](https://api.slack.com/apps), click **Create New App → From a manifest**, pick your workspace and paste `slack-manifest.yaml`. First replace every `YOUR-WORKER-URL` with your URL.

5. **Add the secrets.** Copy the Client ID, Client Secret and Signing Secret from the Slack app's **Basic Information** page:

   ```bash
   npx wrangler secret put SLACK_CLIENT_ID
   npx wrangler secret put SLACK_CLIENT_SECRET
   npx wrangler secret put SLACK_SIGNING_SECRET
   openssl rand -base64 32 | npx wrangler secret put TOKEN_ENCRYPTION_KEY
   openssl rand -hex 32 | npx wrangler secret put APP_SECRET
   npm run deploy
   ```

6. **Share the link.** Each person opens `https://<your-worker-url>/install` once and clicks **Allow**. Use this link, not Slack's own "Install" button: only the link saves the user's settings.

To let other workspaces install it, open the Slack app's **Manage Distribution** page and turn on public distribution. Slack does not review apps that are shared through a link.

### More than 15 people praying at the same minute

On the free plan one run may make only 50 outside requests, so one run handles 15 people. The rest start in the next minutes, up to 10 minutes late. To handle up to 465 people in the same minute, uncomment the `[[services]]` block in `wrangler.toml` after your first deploy, then deploy again.

## Privacy and security

- Each user gives the app only three permissions: read and write their own status, and turn on Do Not Disturb. The app cannot read messages.
- User tokens are encrypted with AES-256-GCM before they are stored.
- Every request from Slack is checked against the signing secret. The install link is protected against CSRF.
- `/prayer disconnect`, removing the app, or revoking access deletes the user's token and settings.
- Logs hold Slack IDs and error codes only. They never hold tokens or message text.

## Develop

```bash
cp .dev.vars.example .dev.vars   # fill in test values
npm run db:migrate:local
npm run dev                       # http://localhost:8787, cron test: /__scheduled?cron=*+*+*+*+*
npm test                          # unit tests and full cron runs against SQLite
npm run typecheck
```

## License

MIT
