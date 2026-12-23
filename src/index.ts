import { log, nowSeconds, type Env } from './env';
import { handleInternalRun, runTick } from './jobs/tick';
import { syncAllLocations } from './prayer/sync';
import { handleCommand } from './slack/commands';
import { handleEvent } from './slack/events';
import { handleInstall, handleOAuthCallback } from './slack/oauth';
import { verifySlackSignature } from './slack/verify';
import { htmlPage } from './util';

/** Must match the second cron in wrangler.toml. */
const HOURLY_CRON = '7 * * * *';

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

async function handleSlackPost(request: Request, env: Env, pathname: string, now: number): Promise<Response> {
  const body = await request.text();
  const isSigned = await verifySlackSignature(
    env.SLACK_SIGNING_SECRET,
    request.headers.get('X-Slack-Request-Timestamp'),
    request.headers.get('X-Slack-Signature'),
    body,
    now,
  );
  if (!isSigned) {
    return new Response('Invalid signature', { status: 401 });
  }
  return pathname === '/slack/commands' ? handleCommand(env, new URLSearchParams(body), now) : handleEvent(env, parseJson(body));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const now = nowSeconds();

    try {
      if (request.method === 'GET' && pathname === '/') {
        return htmlPage(
          'Prayer Status for Slack',
          'Sets your Slack status and pauses notifications at prayer times, every day, on its own. <a href="/install">Add it to your Slack account</a>.',
        );
      }
      if (request.method === 'GET' && pathname === '/install') {
        return await handleInstall(env, now);
      }
      if (request.method === 'GET' && pathname === '/slack/oauth/callback') {
        return await handleOAuthCallback(request, env, now);
      }
      if (request.method === 'POST' && (pathname === '/slack/commands' || pathname === '/slack/events')) {
        return await handleSlackPost(request, env, pathname, now);
      }
      if (request.method === 'POST' && pathname === '/internal/run') {
        return await handleInternalRun(request, env);
      }
      return new Response('Not found', { status: 404 });
    } catch (error) {
      log('request.failed', { path: pathname, error: String(error) });
      return new Response('Internal error', { status: 500 });
    }
  },

  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const now = Math.floor(controller.scheduledTime / 1000);
    if (controller.cron === HOURLY_CRON) {
      await syncAllLocations(env.DB, now);
    } else {
      await runTick(env, now);
    }
  },
} satisfies ExportedHandler<Env>;
