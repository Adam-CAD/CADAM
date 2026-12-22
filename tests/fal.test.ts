import { strict as assert } from 'node:assert';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { afterEach, mock, test } from 'node:test';
import { GoogleGenAI } from '@google/genai';
import { zipSync } from 'fflate';
import { handleFalWebhookRequest } from '../src/server/falWebhook';
import { handleMeshRequest, recordFalJob } from '../src/server/mesh';
import {
  assertImageReferences,
  generateImageWithFalFlux,
  generateImageWithGeminiMultiTurn,
} from '../src/server/imageGen';
import { getServiceRoleSupabaseClient } from '../src/server/supabaseClient';
import {
  fetchFalModel,
  InvalidFalOutput,
  readBounded,
} from '../src/server/falModel';

afterEach(() => mock.restoreAll());

const modelUrl = 'https://fal.media/files/fixture.glb';
const payload = { model_glb: { url: modelUrl } };
const callbackUrl = 'https://callback.invalid/cadam/api/fal-webhook';
const keyPair = generateKeyPairSync('ed25519');
const account = 'fixture-account';
process.env.VITE_SUPABASE_URL = 'https://storage.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test-only';

test('a mesh request requires an owned conversation before billing or submission', async () => {
  const user = randomUUID();
  const conversation = randomUUID();
  const paths: string[] = [];
  mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'storage.invalid');
    paths.push(url.pathname);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: user, email: 'fixture@example.invalid' });
    }
    assert.equal(url.searchParams.get('id'), 'eq.' + conversation);
    assert.equal(url.searchParams.get('user_id'), 'eq.' + user);
    return Response.json([]);
  });
  const result = await handleMeshRequest(
    new Request('https://callback.invalid/cadam/api/mesh', {
      method: 'POST',
      headers: { Authorization: 'Bearer local-fixture' },
      body: JSON.stringify({ conversationId: conversation, text: 'cube' }),
    }),
  );
  assert.equal(result.status, 404);
  assert.deepEqual(paths, ['/auth/v1/user', '/rest/v1/conversations']);
});

test('reference meshes are scoped to the caller and conversation before billing', async () => {
  const user = randomUUID();
  const conversation = randomUUID();
  const mesh = randomUUID();
  const paths: string[] = [];
  mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'storage.invalid');
    paths.push(url.pathname);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: user, email: 'fixture@example.invalid' });
    }
    if (url.pathname === '/rest/v1/conversations') {
      return Response.json([{ id: conversation }]);
    }
    assert.equal(url.pathname, '/rest/v1/meshes');
    assert.equal(url.searchParams.get('id'), 'eq.' + mesh);
    assert.equal(url.searchParams.get('user_id'), 'eq.' + user);
    assert.equal(url.searchParams.get('conversation_id'), 'eq.' + conversation);
    return Response.json([]);
  });
  const result = await handleMeshRequest(
    new Request('https://callback.invalid/cadam/api/mesh', {
      method: 'POST',
      headers: { Authorization: 'Bearer local-fixture' },
      body: JSON.stringify({
        conversationId: conversation,
        mesh,
        text: 'cube',
      }),
    }),
  );
  assert.equal(result.status, 404);
  assert.deepEqual(paths, [
    '/auth/v1/user',
    '/rest/v1/conversations',
    '/rest/v1/meshes',
  ]);
});

test('image references remain flat conversation filenames before billing or Storage', async () => {
  const user = randomUUID();
  const conversation = randomUUID();
  const image = randomUUID();
  assertImageReferences([image, `preview-${image}`, 'preview-call_123']);
  for (const reference of [
    '../other',
    'a/b',
    '%2e%2e',
    'image?x',
    'image#x',
    '',
    null,
  ]) {
    assert.throws(
      () => assertImageReferences([reference]),
      /Invalid image reference/,
    );
  }
  const paths: string[] = [];
  mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'storage.invalid');
    paths.push(url.pathname);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: user, email: 'fixture@example.invalid' });
    }
    assert.equal(url.pathname, '/rest/v1/conversations');
    return Response.json([{ id: conversation }]);
  });
  const result = await handleMeshRequest(
    new Request('https://callback.invalid/cadam/api/mesh', {
      method: 'POST',
      headers: { Authorization: 'Bearer local-fixture' },
      body: JSON.stringify({
        conversationId: conversation,
        images: ['../other'],
      }),
    }),
  );
  assert.equal(result.status, 400);
  assert.deepEqual(paths, ['/auth/v1/user', '/rest/v1/conversations']);
  await assert.rejects(
    generateImageWithFalFlux(
      getServiceRoleSupabaseClient(),
      user,
      conversation,
      'cube',
      ['../other'],
    ),
    /Invalid image reference/,
  );
  assert.equal(paths.length, 2);
});

function fixtureModel() {
  const json = '{"asset":{"version":"2.0"}} ';
  const bytes = Buffer.alloc(20 + json.length);
  bytes.write('glTF');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(json.length, 12);
  bytes.write('JSON', 16);
  bytes.write(json, 20);
  return bytes;
}

function localDelivery(requestId: string, status = 'OK', ageSeconds = 0) {
  const body = JSON.stringify({ status, request_id: requestId, payload });
  const timestamp = String(Math.floor(Date.now() / 1000) - ageSeconds);
  const digest = createHash('sha256').update(body).digest('hex');
  const signature = sign(
    null,
    Buffer.from([requestId, account, timestamp, digest].join('\n')),
    keyPair.privateKey,
  );
  return new Request(callbackUrl, {
    method: 'POST',
    body,
    headers: {
      'x-fal-webhook-request-id': requestId,
      'x-fal-webhook-timestamp': timestamp,
      'x-fal-webhook-user-id': account,
      'x-fal-webhook-signature': signature.toString('hex'),
    },
  });
}

test('missing authentication and expired deliveries stop before any outbound call', async () => {
  const calls = mock.method(globalThis, 'fetch', () =>
    assert.fail('unexpected fetch'),
  );
  assert.equal(
    (
      await handleFalWebhookRequest(
        new Request(callbackUrl, { method: 'POST', body: '{}' }),
      )
    ).status,
    401,
  );
  const missingAccount = localDelivery(randomUUID());
  missingAccount.headers.delete('x-fal-webhook-user-id');
  assert.equal((await handleFalWebhookRequest(missingAccount)).status, 401);
  assert.equal(
    (await handleFalWebhookRequest(localDelivery(randomUUID(), 'OK', 600)))
      .status,
    401,
  );
  assert.equal(calls.mock.callCount(), 0);
});

test('an unlisted host is rejected before network access', async () => {
  const calls = mock.method(globalThis, 'fetch', () =>
    assert.fail('unexpected fetch'),
  );
  await assert.rejects(
    fetchFalModel({ glb: 'https://example.invalid/model.glb' }, 'glb'),
    InvalidFalOutput,
  );
  assert.equal(calls.mock.callCount(), 0);
});

test('declared and actual body sizes are bounded', async () => {
  const signal = AbortSignal.timeout(500);
  await assert.rejects(
    readBounded(
      new Response('a', { headers: { 'content-length': '5' } }),
      4,
      signal,
    ),
    InvalidFalOutput,
  );
  await assert.rejects(
    readBounded(new Response('five!'), 4, signal),
    InvalidFalOutput,
  );
  assert.equal((await readBounded(new Response('four'), 4, signal)).length, 4);
});

test('unavailable model files fail the job while temporary errors allow retries', async () => {
  let status = 404;
  mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
  for (status of [302, 403, 404, 410]) {
    await assert.rejects(fetchFalModel(payload, 'glb'), InvalidFalOutput);
  }
  for (status of [408, 429, 503]) {
    await assert.rejects(
      fetchFalModel(payload, 'glb'),
      (error) => error instanceof Error && !(error instanceof InvalidFalOutput),
    );
  }
});

test('FBX requests keep the delivered file type when only GLB is available', async () => {
  const fbx = Buffer.alloc(28);
  fbx.write('Kaydara FBX Binary  \0\x1a\0');
  fbx.writeUInt32LE(7400, 23);
  const fbxUrl = 'https://fal.media/files/fixture.fbx';
  mock.method(
    globalThis,
    'fetch',
    async (url: URL) =>
      new Response(url.href === fbxUrl ? fbx : fixtureModel()),
  );
  const both = { ...payload, model_fbx: { url: fbxUrl } };
  assert.equal((await fetchFalModel(both, 'fbx')).fileType, 'fbx');
  const formats = {
    model_urls: { fbx: { url: fbxUrl }, glb: { url: modelUrl } },
  };
  assert.equal((await fetchFalModel(formats, 'fbx')).fileType, 'fbx');
  assert.equal((await fetchFalModel(formats, 'glb')).fileType, 'glb');
  assert.equal((await fetchFalModel(payload, 'fbx')).fileType, 'glb');
});

test('model download forbids redirects, validates content, and accepts the normal archive wrapper', async () => {
  const glb = fixtureModel();
  let body = zipSync({
    'asset/scene.GLB': glb,
    'asset/readme.txt': Buffer.from('fixture'),
  });
  mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    assert.equal(init.redirect, 'manual');
    return new Response(Buffer.from(body));
  });
  assert.deepEqual((await fetchFalModel(payload, 'glb')).bytes, glb);
  body = zipSync(
    Object.fromEntries(
      Array.from({ length: 65 }, (_, n) => [String(n), Buffer.alloc(0)]),
    ),
  );
  await assert.rejects(fetchFalModel(payload, 'glb'), InvalidFalOutput);
  body = Buffer.from('an ordinary text document');
  await assert.rejects(fetchFalModel(payload, 'glb'), InvalidFalOutput);
});

for (const table of ['meshes', 'previews']) {
  test(
    'a signed ' +
      table +
      ' delivery uses the recorded target, and retry is idempotent',
    async () => {
      const requestId = randomUUID();
      const id = randomUUID();
      const user = randomUUID();
      const conversation = randomUUID();
      let finished = false;
      let status = 'pending';
      let uploads = 0;
      let eventCount = 0;
      const glb = fixtureModel();
      mock.method(
        globalThis,
        'fetch',
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input));
          if (url.hostname === 'rest.fal.ai') {
            assert.equal(url.pathname, '/.well-known/jwks.json');
            return Response.json({
              keys: [keyPair.publicKey.export({ format: 'jwk' })],
            });
          }
          if (url.href === modelUrl) return new Response(glb);
          assert.equal(url.hostname, 'storage.invalid');
          if (url.pathname === '/rest/v1/fal_jobs') {
            assert.equal(url.searchParams.get('request_id'), 'eq.' + requestId);
            if (init?.method === 'GET') return Response.json([{ finished }]);
            const update = JSON.parse(String(init?.body));
            if (update.finished) {
              finished = true;
              return new Response(null, { status: 204 });
            }
            assert.ok(url.searchParams.get('lease_until')?.startsWith('lt.'));
            assert.equal(url.searchParams.get('finished'), 'eq.false');
            return Response.json(
              finished
                ? []
                : [
                    {
                      [table === 'meshes' ? 'mesh_id' : 'preview_id']: id,
                      user_id: user,
                      conversation_id: conversation,
                      preferred_format: 'glb',
                    },
                  ],
            );
          }
          if (url.pathname === '/rest/v1/' + table) {
            assert.equal(url.searchParams.get('id'), 'eq.' + id);
            assert.equal(url.searchParams.get('user_id'), 'eq.' + user);
            assert.equal(
              url.searchParams.get('conversation_id'),
              'eq.' + conversation,
            );
            assert.equal(url.searchParams.get('status'), 'eq.pending');
            if (init?.method === 'PATCH')
              status = JSON.parse(String(init.body)).status;
            return Response.json([{ id, status }]);
          }
          if (url.pathname === '/rest/v1/conversations') {
            assert.equal(url.searchParams.get('id'), 'eq.' + conversation);
            assert.equal(url.searchParams.get('user_id'), 'eq.' + user);
            return Response.json([{ id: conversation }]);
          }
          if (url.pathname.startsWith('/storage/v1/object/')) {
            assert.equal(
              url.pathname,
              [
                '/storage/v1/object',
                table,
                user,
                conversation,
                id + '.glb',
              ].join('/'),
            );
            assert.ok(init?.body instanceof Uint8Array);
            assert.deepEqual(Buffer.from(init.body), glb);
            uploads++;
            return Response.json({ Key: id });
          }
          if (url.pathname.endsWith('/api/broadcast')) {
            const [event] = JSON.parse(String(init?.body)).messages;
            assert.equal(event.topic, 'mesh-updates-' + user);
            assert.equal(event.private, true);
            assert.equal(event.payload.id, id);
            eventCount++;
            return Response.json({});
          }
          assert.fail('unexpected fixture request');
        },
      );
      assert.equal(
        (await handleFalWebhookRequest(localDelivery(requestId))).status,
        204,
      );
      assert.equal(
        (await handleFalWebhookRequest(localDelivery(requestId))).status,
        204,
      );
      assert.equal(status, 'success');
      assert.equal(uploads, 1);
      assert.equal(eventCount, 1);
      assert.equal(finished, true);
    },
  );
}

for (const committed of [true, false]) {
  test(`job insert recovers after an unavailable response (committed: ${committed})`, async () => {
    const requestId = randomUUID();
    const user = randomUUID();
    const conversation = randomUUID();
    const target = { mesh_id: randomUUID() };
    let inserts = 0;
    mock.method(
      globalThis,
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        assert.equal(url.pathname, '/rest/v1/fal_jobs');
        if (init?.method === 'POST') {
          inserts++;
          assert.equal(JSON.parse(String(init.body)).request_id, requestId);
          return new Response(null, { status: inserts === 1 ? 503 : 201 });
        }
        assert.equal(init?.method, 'GET');
        assert.equal(url.searchParams.get('request_id'), 'eq.' + requestId);
        assert.equal(url.searchParams.get('mesh_id'), 'eq.' + target.mesh_id);
        assert.equal(url.searchParams.get('user_id'), 'eq.' + user);
        assert.equal(
          url.searchParams.get('conversation_id'),
          'eq.' + conversation,
        );
        return Response.json(committed ? [{ request_id: requestId }] : []);
      },
    );
    await recordFalJob(
      getServiceRoleSupabaseClient(),
      requestId,
      target,
      user,
      conversation,
      'glb',
    );
    assert.equal(inserts, committed ? 1 : 2);
  });
}

test('unknown provider job waits for submission correlation and performs no model work', async () => {
  mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'rest.fal.ai')
      return Response.json({
        keys: [keyPair.publicKey.export({ format: 'jwk' })],
      });
    assert.equal(url.hostname, 'storage.invalid');
    assert.equal(url.pathname, '/rest/v1/fal_jobs');
    return Response.json([]);
  });
  assert.equal(
    (await handleFalWebhookRequest(localDelivery(randomUUID()))).status,
    503,
  );
});

test('Nano Banana 3 keeps the final image MIME type and skips thought images', async () => {
  mock.method(
    globalThis,
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      assert.ok(
        req.url.includes('/models/gemini-nano-banana-3:generateContent'),
      );
      const body = await req.json();
      assert.equal(body.generationConfig.imageConfig.aspectRatio, '1:1');
      return Response.json({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [
                { inlineData: { mimeType: 'image/jpeg', data: 'YQ==' } },
                {
                  thought: true,
                  inlineData: { mimeType: 'image/png', data: 'Yg==' },
                },
              ],
            },
          },
        ],
      });
    },
  );
  const image = await generateImageWithGeminiMultiTurn(
    getServiceRoleSupabaseClient(),
    new GoogleGenAI({ apiKey: 'fixture' }),
    'user',
    'conversation',
    'cube',
    [],
  );
  assert.equal(image.contentType, 'image/jpeg');
  assert.deepEqual(image.imageBytes, Buffer.from('a'));
});
