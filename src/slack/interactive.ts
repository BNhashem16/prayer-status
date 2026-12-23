import { getInstall, updateSettings } from '../db';
import { log, type Env } from '../env';
import { EGYPT, findGovernorate, governorateByKey, governorateLabel, GOVERNORATES, type Governorate } from '../prayer/governorates';
import { ensureLocationTimes } from '../prayer/sync';
import { asString, isRecord } from '../util';

export const GOVERNORATE_ACTION_ID = 'choose_governorate';

interface PlainText {
  type: 'plain_text';
  text: string;
}

interface SelectOption {
  text: PlainText;
  value: string;
}

export interface PickerMessage {
  response_type: 'ephemeral';
  text: string;
  blocks: unknown[];
}

function option(governorate: Governorate): SelectOption {
  return { text: { type: 'plain_text', text: governorateLabel(governorate) }, value: governorate.key };
}

/** Ephemeral message with a dropdown of Egypt's governorates. Pre-selects the current one. */
export function governoratePicker(currentCity: string, currentCountry: string): PickerMessage {
  const current = findGovernorate(currentCity, currentCountry);
  const select: Record<string, unknown> = {
    type: 'static_select',
    action_id: GOVERNORATE_ACTION_ID,
    placeholder: { type: 'plain_text', text: 'المحافظة - Governorate' },
    options: GOVERNORATES.map(option),
  };
  if (current) {
    select.initial_option = option(current);
  }
  return {
    response_type: 'ephemeral',
    text: 'Choose your governorate',
    blocks: [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: '*اختار محافظتك* - Choose your governorate.\nPrayer times follow its capital city.' },
        accessory: select,
      },
    ],
  };
}

interface GovernorateChoice {
  teamId: string;
  userId: string;
  responseUrl: string;
  governorate: Governorate;
}

/** Only Slack's own response URLs are called, so a payload cannot point the Worker elsewhere. */
function isSlackResponseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'hooks.slack.com';
  } catch {
    return false;
  }
}

export function parseGovernorateChoice(rawPayload: string): GovernorateChoice | null {
  let payload: unknown;
  try {
    payload = JSON.parse(rawPayload);
  } catch {
    return null;
  }
  if (!isRecord(payload) || payload.type !== 'block_actions' || !Array.isArray(payload.actions)) {
    return null;
  }
  const action: unknown = payload.actions.find((candidate: unknown) => isRecord(candidate) && candidate.action_id === GOVERNORATE_ACTION_ID);
  const selected = isRecord(action) && isRecord(action.selected_option) ? asString(action.selected_option.value) : '';
  const governorate = governorateByKey(selected);
  const user = isRecord(payload.user) ? payload.user : {};
  const team = isRecord(payload.team) ? payload.team : {};
  const teamId = asString(team.id) || asString(user.team_id);
  const userId = asString(user.id);
  const responseUrl = asString(payload.response_url);

  if (!governorate || teamId === '' || userId === '' || !isSlackResponseUrl(responseUrl)) {
    return null;
  }
  return { teamId, userId, responseUrl, governorate };
}

async function respond(responseUrl: string, text: string): Promise<void> {
  const response = await fetch(responseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response_type: 'ephemeral', replace_original: true, text }),
  });
  if (!response.ok) {
    log('interactive.respond_failed', { status: response.status });
  }
}

/**
 * POST /slack/interactive. The request signature is already checked.
 * Slack wants a reply within 3 seconds, so the slow work runs after the response.
 */
export async function handleInteraction(env: Env, form: URLSearchParams, now: number, waitUntil: (work: Promise<unknown>) => void): Promise<Response> {
  const choice = parseGovernorateChoice(form.get('payload') ?? '');
  if (!choice) {
    return new Response(null, { status: 200 });
  }

  const install = await getInstall(env.DB, choice.teamId, choice.userId);
  if (!install) {
    waitUntil(respond(choice.responseUrl, `You are not connected yet. <${env.APP_URL}/install|Connect Prayer Status> to start.`));
    return new Response(null, { status: 200 });
  }

  await updateSettings(env.DB, choice.teamId, choice.userId, { city: choice.governorate.key, country: EGYPT }, now);

  waitUntil(
    (async () => {
      try {
        await ensureLocationTimes(env.DB, { city: choice.governorate.key, country: EGYPT, method: install.method }, new Date(now * 1000), { remaining: 3 });
      } catch (failure) {
        // why: the hourly sync retries; the saved choice stays valid.
        log('interactive.times_failed', { city: choice.governorate.key, error: String(failure) });
      }
      await respond(choice.responseUrl, `Governorate set to ${governorateLabel(choice.governorate)}. Type \`/prayer today\` to see the times.`);
    })(),
  );
  return new Response(null, { status: 200 });
}
