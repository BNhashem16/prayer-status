import { encryptText, hmacHex, timingSafeEqual } from '../crypto';
import { getInstall, saveInstallToken } from '../db';
import { log, type Env } from '../env';
import { ensureLocationTimes } from '../prayer/sync';
import { htmlPage } from '../util';
import { exchangeOAuthCode } from './api';

const BOT_SCOPES = ['commands'];
const USER_SCOPES = ['users.profile:read', 'users.profile:write', 'dnd:write'];
const STATE_TTL_SECONDS = 600;
const STATE_COOKIE = 'ps_oauth';
const COOKIE_ATTRIBUTES = 'Path=/slack/oauth; HttpOnly; Secure; SameSite=Lax';

export function redirectUri(env: Env): string {
  return `${env.APP_URL}/slack/oauth/callback`;
}

/** GET /install: sends the user to Slack's approval screen. */
export async function handleInstall(env: Env, now: number): Promise<Response> {
  const nonce = crypto.randomUUID();
  const signature = await hmacHex(env.APP_SECRET, `oauth:${nonce}:${now}`);

  const authorizeUrl = new URL('https://slack.com/oauth/v2/authorize');
  authorizeUrl.searchParams.set('client_id', env.SLACK_CLIENT_ID);
  authorizeUrl.searchParams.set('scope', BOT_SCOPES.join(','));
  authorizeUrl.searchParams.set('user_scope', USER_SCOPES.join(','));
  authorizeUrl.searchParams.set('redirect_uri', redirectUri(env));
  authorizeUrl.searchParams.set('state', `${nonce}.${now}.${signature}`);

  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl.toString(),
      // The nonce cookie ties the callback to this browser (stops login CSRF).
      'Set-Cookie': `${STATE_COOKIE}=${nonce}; Max-Age=${STATE_TTL_SECONDS}; ${COOKIE_ATTRIBUTES}`,
      'Cache-Control': 'no-store',
    },
  });
}

function readCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) {
      return value.join('=');
    }
  }
  return null;
}

async function isValidState(env: Env, state: string, cookieHeader: string | null, now: number): Promise<boolean> {
  const [nonce, issuedAt, signature] = state.split('.');
  if (!nonce || !issuedAt || !signature || !/^\d+$/.test(issuedAt)) {
    return false;
  }
  const age = now - Number(issuedAt);
  if (age < -60 || age > STATE_TTL_SECONDS) {
    return false;
  }
  const expected = await hmacHex(env.APP_SECRET, `oauth:${nonce}:${issuedAt}`);
  if (!timingSafeEqual(expected, signature)) {
    return false;
  }
  const cookieNonce = readCookie(cookieHeader, STATE_COOKIE);
  return cookieNonce !== null && timingSafeEqual(cookieNonce, nonce);
}

/** GET /slack/oauth/callback: Slack sends the user back here after approval. */
export async function handleOAuthCallback(request: Request, env: Env, now: number): Promise<Response> {
  const url = new URL(request.url);
  const clearCookie = { 'Set-Cookie': `${STATE_COOKIE}=; Max-Age=0; ${COOKIE_ATTRIBUTES}`, 'Cache-Control': 'no-store' };

  if (url.searchParams.get('error') !== null) {
    return htmlPage('Not connected', 'You cancelled the Slack approval. Nothing was saved. <a href="/install">Try again</a>.', 400, clearCookie);
  }

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state || !(await isValidState(env, state, request.headers.get('Cookie'), now))) {
    return htmlPage('Link expired', 'This approval link expired or was opened in another browser. <a href="/install">Start again</a>.', 400, clearCookie);
  }

  try {
    const result = await exchangeOAuthCode(env.SLACK_CLIENT_ID, env.SLACK_CLIENT_SECRET, code, redirectUri(env));
    const encryptedToken = await encryptText(result.userToken, env.TOKEN_ENCRYPTION_KEY);
    await saveInstallToken(env.DB, result.teamId, result.userId, encryptedToken, now);
    log('install.connected', { team_id: result.teamId, user_id: result.userId });

    const install = await getInstall(env.DB, result.teamId, result.userId);
    if (install) {
      try {
        await ensureLocationTimes(env.DB, install, new Date(now * 1000), { remaining: 3 });
      } catch (error) {
        // The hourly job fills the times later.
        log('prayer_times.first_sync_failed', { error: String(error) });
      }
    }
  } catch (error) {
    log('install.failed', { error: String(error) });
    return htmlPage('Something went wrong', 'Slack did not accept the approval. <a href="/install">Try again</a>.', 502, clearCookie);
  }

  return htmlPage(
    'Prayer Status is on',
    'Your Slack status now changes at prayer times. The default is Cairo, Egypt, for Dhuhr, Asr and Maghrib. In Slack, type <code>/prayer city</code> to choose your governorate, or <code>/prayer</code> to see all settings.',
    200,
    clearCookie,
  );
}
