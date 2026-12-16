import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { readShare } from '../src/server/share';

const conversationId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const id = '00000000-0000-4000-8000-000000000003';

function useLocalSupabase(t: TestContext) {
  const origin = 'http://127.0.0.1:54321';
  const previous = {
    VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  process.env.VITE_SUPABASE_URL = origin;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'inert-test-key';
  t.after(() => {
    for (const name of [
      'VITE_SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
    ] as const) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });
  return origin;
}

test('one conversation URL follows the current public setting', async (t) => {
  const origin = useLocalSupabase(t);
  const request = () =>
    new Request('http://localhost/share', {
      method: 'POST',
      body: JSON.stringify({ conversationId }),
    });
  let isPublic = true;
  const row = {
    id: conversationId,
    user_id: userId,
    messages: [],
    images: [],
    meshes: [],
  };
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, '/rest/v1/conversations');
    assert.equal(url.searchParams.get('id'), 'eq.' + conversationId);
    assert.equal(url.searchParams.get('privacy'), 'eq.public');
    return Response.json(isPublic ? [row] : []);
  });
  const response = await readShare(request(), false);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).conversation.id, conversationId);
  assert.match(response.headers.get('Cache-Control') ?? '', /no-store/);
  isPublic = false;
  assert.equal((await readShare(request(), false)).status, 404);
  isPublic = true;
  assert.equal((await readShare(request(), false)).status, 200);
});

for (const bucket of ['images', 'meshes'] as const) {
  test(`shared ${bucket} stream only a successful owned record`, async (t) => {
    const origin = useLocalSupabase(t);
    const request = () =>
      new Request('http://localhost/share-asset', {
        method: 'POST',
        body: JSON.stringify({ conversationId, bucket, id }),
      });

    let status: 'success' | 'pending' | 'failure' | undefined;
    let isPublic = true;
    let reads = 0;
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      assert.equal(url.origin, origin);
      if (url.pathname === '/rest/v1/conversations') {
        assert.equal(url.searchParams.get('id'), 'eq.' + conversationId);
        assert.equal(url.searchParams.get('privacy'), 'eq.public');
        return Response.json(isPublic ? [{ user_id: userId }] : []);
      }
      if (url.pathname === '/rest/v1/' + bucket) {
        assert.equal(url.searchParams.get('id'), 'eq.' + id);
        assert.equal(url.searchParams.get('user_id'), 'eq.' + userId);
        assert.equal(
          url.searchParams.get('conversation_id'),
          'eq.' + conversationId,
        );
        assert.equal(url.searchParams.get('status'), 'eq.success');
        const row = bucket === 'images' ? { id } : { file_type: 'glb' };
        return Response.json(status === 'success' ? [row] : []);
      }
      const expectedName = bucket === 'meshes' ? id + '.glb' : id;
      assert.equal(
        url.pathname,
        `/storage/v1/object/${bucket}/${userId}/${conversationId}/${expectedName}`,
      );
      reads++;
      return new Response('fixture');
    });

    for (status of [undefined, 'pending', 'failure'] as const) {
      const response = await readShare(request(), true);
      assert.equal(response.status, 404);
      assert.equal(reads, 0);
    }
    status = 'success';
    const response = await readShare(request(), true);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'fixture');
    assert.equal(reads, 1);
    isPublic = false;
    assert.equal((await readShare(request(), true)).status, 404);
    assert.equal(reads, 1);
    isPublic = true;
    assert.equal((await readShare(request(), true)).status, 200);
    assert.equal(reads, 2);
  });
}
