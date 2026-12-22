import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '../shared/database';
import { findAuthUserByEmail } from '../src/server/deleteUserTeardown';

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'Owner@example.invalid',
};

function lookupClient(response: Response) {
  return createClient<Database>('http://127.0.0.1:54321', 'local-test-only', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        assert.equal(request.method, 'POST');
        assert.equal(
          request.url,
          'http://127.0.0.1:54321/rest/v1/rpc/find_purge_user_by_email',
        );
        assert.deepEqual(await request.json(), {
          p_email: 'owner@example.invalid',
        });
        return response;
      },
    },
  });
}

test('purge looks up one address and preserves the stored billing email', async () => {
  const client = lookupClient(Response.json([user]));
  assert.deepEqual(
    await findAuthUserByEmail(client, ' OWNER@example.invalid '),
    user,
  );
});

test('an empty lookup confirms the account is already absent', async () => {
  const client = lookupClient(Response.json([]));
  assert.equal(await findAuthUserByEmail(client, user.email), null);
});

test('purge rejects ambiguous, malformed, mismatched and failed lookups', async () => {
  const other = { ...user, id: '00000000-0000-4000-8000-000000000002' };
  for (const data of [
    [user, other],
    null,
    [null],
    [{ ...user, id: 'invalid' }],
    [{ ...user, email: null }],
  ]) {
    await assert.rejects(
      findAuthUserByEmail(lookupClient(Response.json(data)), user.email),
      /Invalid or ambiguous purge lookup/,
    );
  }
  const mismatch = Response.json([{ ...user, email: 'other@example.invalid' }]);
  await assert.rejects(
    findAuthUserByEmail(lookupClient(mismatch), user.email),
    /Expected a unique matching purge user/,
  );
  const denied = Response.json({ message: 'denied' }, { status: 403 });
  await assert.rejects(
    findAuthUserByEmail(lookupClient(denied), user.email),
    /Failed to look up purge user/,
  );
});
