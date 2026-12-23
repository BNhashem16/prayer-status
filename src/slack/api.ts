import { asNumber, asString, isRecord } from '../util';

export interface SlackStatus {
  text: string;
  emoji: string;
  /** Unix seconds; 0 means it never expires. */
  expiration: number;
}

/** Errors that mean the token is gone for good. The install is deleted. */
const DEAD_TOKEN_ERRORS = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'user_not_found']);

export class SlackApiError extends Error {
  constructor(
    public readonly method: string,
    public readonly code: string,
  ) {
    super(`Slack ${method} failed: ${code}`);
    this.name = 'SlackApiError';
  }

  get isDeadToken(): boolean {
    return DEAD_TOKEN_ERRORS.has(this.code);
  }
}

export async function callSlack(method: string, token: string | null, params: Record<string, string>): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (token !== null) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`https://slack.com/api/${method}`, { method: 'POST', headers, body: new URLSearchParams(params) });
  if (response.status === 429) {
    throw new SlackApiError(method, 'ratelimited');
  }
  if (!response.ok) {
    throw new SlackApiError(method, `http_${response.status}`);
  }

  const data: unknown = await response.json();
  if (!isRecord(data)) {
    throw new SlackApiError(method, 'invalid_response');
  }
  if (data.ok !== true) {
    throw new SlackApiError(method, asString(data.error) || 'unknown_error');
  }
  return data;
}

export async function getStatus(token: string): Promise<SlackStatus> {
  const data = await callSlack('users.profile.get', token, {});
  const profile = isRecord(data.profile) ? data.profile : {};
  return {
    text: asString(profile.status_text),
    emoji: asString(profile.status_emoji),
    expiration: asNumber(profile.status_expiration),
  };
}

export async function setStatus(token: string, status: SlackStatus): Promise<void> {
  await callSlack('users.profile.set', token, {
    profile: JSON.stringify({ status_text: status.text, status_emoji: status.emoji, status_expiration: status.expiration }),
  });
}

/** Turns on Do Not Disturb. Slack ends it on its own after `minutes`. */
export async function snoozeNotifications(token: string, minutes: number): Promise<void> {
  await callSlack('dnd.setSnooze', token, { num_minutes: String(minutes) });
}

export async function revokeToken(token: string): Promise<void> {
  await callSlack('auth.revoke', token, {});
}

export interface OAuthResult {
  teamId: string;
  userId: string;
  userToken: string;
}

export async function exchangeOAuthCode(clientId: string, clientSecret: string, code: string, redirectUri: string): Promise<OAuthResult> {
  const data = await callSlack('oauth.v2.access', null, { client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri });
  const team = isRecord(data.team) ? data.team : {};
  const authedUser = isRecord(data.authed_user) ? data.authed_user : {};
  const result: OAuthResult = {
    teamId: asString(team.id),
    userId: asString(authedUser.id),
    userToken: asString(authedUser.access_token),
  };
  if (result.teamId === '' || result.userId === '' || result.userToken === '') {
    throw new SlackApiError('oauth.v2.access', 'missing_user_token');
  }
  return result;
}
