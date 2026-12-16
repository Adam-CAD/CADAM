import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import { requiredEnv } from './env';

const signingKey = z.object({
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.string(),
});

const JWKS_URL = 'https://rest.fal.ai/.well-known/jwks.json';
type PublicKey = ReturnType<typeof createPublicKey>;
let cachedKeys: { expires: number; keys: PublicKey[] } | undefined;
let keyRequest: Promise<PublicKey[]> | undefined;

async function getKeys(): Promise<PublicKey[]> {
  if (cachedKeys && cachedKeys.expires > Date.now()) return cachedKeys.keys;
  if (keyRequest) return keyRequest;
  keyRequest = (async () => {
    const response = await fetch(JWKS_URL, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('FAL signing keys unavailable');
    const jwks = z
      .object({ keys: z.array(z.unknown()) })
      .parse(await response.json());
    const keys = jwks.keys.flatMap((value) => {
      const key = signingKey.safeParse(value);
      return key.success
        ? [createPublicKey({ key: key.data, format: 'jwk' })]
        : [];
    });
    if (!keys.length) throw new Error('FAL signing keys unavailable');
    cachedKeys = { keys, expires: Date.now() + 60 * 1000 };
    return keys;
  })();
  try {
    return await keyRequest;
  } finally {
    keyRequest = undefined;
  }
}

// FAL signs these headers and the hash of the exact request bytes.
// https://fal.ai/docs/documentation/model-apis/inference/webhooks
export async function verifyFalSignature(request: Request, body: Uint8Array) {
  const requestId = request.headers.get('x-fal-webhook-request-id');
  const userId = request.headers.get('x-fal-webhook-user-id');
  const timestamp = request.headers.get('x-fal-webhook-timestamp');
  const signature = request.headers.get('x-fal-webhook-signature');
  if (
    !requestId ||
    !userId ||
    !timestamp ||
    !signature ||
    userId !== requiredEnv('FAL_WEBHOOK_USER_ID') ||
    !/^\d{1,12}$/.test(timestamp) ||
    !/^[a-f\d]{128}$/i.test(signature) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
  )
    return null;

  const message = Buffer.from(
    [
      requestId,
      userId,
      timestamp,
      createHash('sha256').update(body).digest('hex'),
    ].join('\n'),
  );
  const keys = await getKeys();
  return keys.some((key) =>
    verify(null, message, key, Buffer.from(signature, 'hex')),
  )
    ? requestId
    : null;
}
