import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '../shared/database';
import { findAuthUserByEmail } from '../src/server/deleteUserTeardown';

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'Owner@example.invalid',
};

function rows(data: unknown[], total = data.length) {
  const range = data.length ? `0-${data.length - 1}` : '*';
  return Response.json(data, {
    headers: { 'Content-Range': `${range}/${total}` },
  });
}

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
  const client = lookupClient(rows([user]));
  assert.deepEqual(
    await findAuthUserByEmail(client, ' OWNER@example.invalid '),
    user,
  );
});

test('an empty lookup confirms the account is already absent', async () => {
  const client = lookupClient(rows([]));
  assert.equal(await findAuthUserByEmail(client, user.email), null);
});

test('an unconfirmed or truncated result cannot acknowledge a purge', async () => {
  for (const response of [
    Response.json([], { status: 404 }),
    Response.json([]),
    rows([user], 2),
  ]) {
    await assert.rejects(
      findAuthUserByEmail(lookupClient(response), user.email),
      /Purge lookup count mismatch/,
    );
  }
});

test('purge rejects ambiguous, malformed and mismatched lookups', async () => {
  const other = { ...user, id: '00000000-0000-4000-8000-000000000002' };
  await assert.rejects(
    findAuthUserByEmail(lookupClient(rows([user, other])), user.email),
    /Ambiguous purge lookup/,
  );
  for (const response of [
    Response.json(null),
    rows([null]),
    rows([{ ...user, id: 'invalid' }]),
    rows([{ ...user, email: null }]),
  ]) {
    await assert.rejects(
      findAuthUserByEmail(lookupClient(response), user.email),
      /Malformed purge lookup/,
    );
  }
  const mismatch = rows([{ ...user, email: 'other@example.invalid' }]);
  await assert.rejects(
    findAuthUserByEmail(lookupClient(mismatch), user.email),
    /Expected a unique matching purge user/,
  );
});

test('RPC failures identify the cause without exposing the email', async () => {
  for (const { status, code, expected } of [
    { status: 403, code: '42501', expected: '42501' },
    { status: 404, code: 'PGRST202', expected: 'PGRST202' },
    { status: 500, code: user.email, expected: 'unknown' },
  ]) {
    const failure = Response.json({ message: user.email, code }, { status });
    await assert.rejects(
      findAuthUserByEmail(lookupClient(failure), user.email),
      { message: `Purge lookup failed (HTTP ${status}, code ${expected})` },
    );
  }
});
