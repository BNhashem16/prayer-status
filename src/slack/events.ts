import { deleteInstall, deleteTeam } from '../db';
import { log, type Env } from '../env';
import { asString, isRecord } from '../util';

/** POST /slack/events. The request signature is already checked. Deletes data when access is removed. */
export async function handleEvent(env: Env, payload: unknown): Promise<Response> {
  if (!isRecord(payload)) {
    return new Response('Bad request', { status: 400 });
  }
  if (payload.type === 'url_verification') {
    return Response.json({ challenge: asString(payload.challenge) });
  }
  if (payload.type !== 'event_callback' || !isRecord(payload.event)) {
    return new Response(null, { status: 200 });
  }

  const teamId = asString(payload.team_id);
  const event = payload.event;

  if (event.type === 'app_uninstalled' && teamId !== '') {
    await deleteTeam(env.DB, teamId);
    log('team.uninstalled', { team_id: teamId });
  } else if (event.type === 'tokens_revoked' && isRecord(event.tokens) && Array.isArray(event.tokens.oauth)) {
    for (const userId of event.tokens.oauth) {
      if (typeof userId === 'string' && userId !== '') {
        await deleteInstall(env.DB, teamId, userId);
        log('install.revoked', { team_id: teamId, user_id: userId });
      }
    }
  }

  return new Response(null, { status: 200 });
}
