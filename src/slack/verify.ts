import { hmacHex, timingSafeEqual } from '../crypto';

const MAX_CLOCK_SKEW_SECONDS = 300;

/**
 * Checks Slack's request signature (v0 HMAC-SHA256 over "v0:<timestamp>:<body>").
 * See https://api.slack.com/authentication/verifying-requests-from-slack
 */
export async function verifySlackSignature(
  signingSecret: string,
  timestampHeader: string | null,
  signatureHeader: string | null,
  rawBody: string,
  nowSeconds: number,
): Promise<boolean> {
  if (!timestampHeader || !signatureHeader || !/^\d+$/.test(timestampHeader)) {
    return false;
  }
  if (Math.abs(nowSeconds - Number(timestampHeader)) > MAX_CLOCK_SKEW_SECONDS) {
    return false;
  }
  const expected = `v0=${await hmacHex(signingSecret, `v0:${timestampHeader}:${rawBody}`)}`;
  return timingSafeEqual(expected, signatureHeader);
}
