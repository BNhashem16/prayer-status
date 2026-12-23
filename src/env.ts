export interface Env {
  DB: D1Database;
  /** Optional service binding to this same Worker, used to spread large cron runs. */
  SELF?: Fetcher;
  APP_URL: string;
  SLACK_CLIENT_ID: string;
  SLACK_CLIENT_SECRET: string;
  SLACK_SIGNING_SECRET: string;
  /** 32 random bytes, base64 encoded. Encrypts Slack user tokens at rest. */
  TOKEN_ENCRYPTION_KEY: string;
  /** Signs OAuth state values and internal fan-out requests. */
  APP_SECRET: string;
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function log(event: string, context: Record<string, string | number | boolean | null> = {}): void {
  console.log(JSON.stringify({ event, ...context }));
}
