const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function base64Encode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function base64Decode(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function importAesKey(base64Key: string): Promise<CryptoKey> {
  const raw = base64Decode(base64Key);
  if (raw.length !== 32) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Encrypts with AES-256-GCM. Output format: `v1:<iv base64>:<ciphertext base64>`. */
export async function encryptText(plainText: string, base64Key: string): Promise<string> {
  const key = await importAesKey(base64Key);
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const cipherText = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plainText));
  return `v1:${base64Encode(iv)}:${base64Encode(new Uint8Array(cipherText))}`;
}

export async function decryptText(payload: string, base64Key: string): Promise<string> {
  const [version, iv, cipherText] = payload.split(':');
  if (version !== 'v1' || !iv || !cipherText) {
    throw new Error('Unsupported encrypted payload');
  }
  const key = await importAesKey(base64Key);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64Decode(iv) }, key, base64Decode(cipherText));
  return decoder.decode(plain);
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison for signatures. */
export function timingSafeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}
