import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  isCancelledError,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { createServer, normalizePath } from 'vite';
import type { SharedConversation } from '../shared/share';
import type { GenerationStatus } from '../shared/types';
import { shareRefetchInterval } from '../src/hooks/sharedAssets';

const conversation: SharedConversation['conversation'] = {
  id: 'chat',
  user_id: 'owner',
  title: 'Example',
  privacy: 'public',
  settings: null,
  type: 'creative',
  created_at: null,
  updated_at: null,
  current_message_leaf_id: null,
};

function snapshot(
  image: GenerationStatus,
  mesh: GenerationStatus,
): SharedConversation {
  const row = {
    user_id: conversation.user_id,
    conversation_id: conversation.id,
    prompt: {},
    created_at: '2026-01-01',
  };
  return {
    conversation,
    messages: [],
    images: [{ ...row, id: 'image', status: image }],
    meshes: [
      { ...row, id: 'mesh', status: mesh, file_type: 'glb', images: null },
    ],
  };
}

test('the canonical share query polls while either asset type is pending and stops on revocation', () => {
  for (const [image, mesh, expected] of [
    ['pending', 'success', 3000],
    ['success', 'pending', 3000],
    ['failure', 'success', false],
  ] as const) {
    assert.equal(
      shareRefetchInterval({
        state: { data: snapshot(image, mesh) },
      }),
      expected,
    );
  }
  assert.equal(shareRefetchInterval({ state: { data: null } }), false);
});

async function createShareTestServer() {
  const supabaseId = normalizePath(resolve('src/lib/supabase.ts'));
  // Use Vite for the same alias and import.meta.env handling as the browser.
  return createServer({
    configFile: false,
    appType: 'custom',
    // These cache tests don't use Realtime. Avoid starting a client that
    // requires a native WebSocket implementation on Node 20.
    plugins: [
      {
        name: 'offline-share-tests',
        load(id) {
          if (id === supabaseId) {
            return 'export const supabase = {};';
          }
        },
      },
    ],
    server: { middlewareMode: true, hmr: false, watch: null },
    resolve: { alias: { '@': resolve('src'), '@shared': resolve('shared') } },
  });
}

test('a delayed editor read cannot undo a saved privacy change or branch selection', async (t) => {
  const vite = await createShareTestServer();
  t.after(() => vite.close());
  const { applySavedPrivacy } = await vite.ssrLoadModule(
    '/src/services/conversationService.ts',
  );
  const client = new QueryClient();
  t.after(() => client.clear());
  const queryKey = ['conversation', conversation.id];
  const original = { ...conversation, link_key: 'original' };
  client.setQueryData(queryKey, original);
  let finishRead: () => void = () => assert.fail('Read never started');
  const read = client.fetchQuery({
    queryKey,
    queryFn: () =>
      new Promise<typeof original>((resolve) => {
        finishRead = () => resolve(original);
      }),
  });
  const cancelled = assert.rejects(read, isCancelledError);
  const edited = { ...original, current_message_leaf_id: 'new-branch' };
  client.setQueryData(queryKey, edited);
  const privacy = { privacy: 'private', link_key: 'replacement' };
  await applySavedPrivacy(client, { ...original, ...privacy });
  finishRead();
  await cancelled;
  assert.deepEqual(client.getQueryData(queryKey), { ...edited, ...privacy });
});

test('a 404 replaces the cached share even if a later request fails', async (t) => {
  const vite = await createShareTestServer();
  t.after(() => vite.close());
  const { loadShare } = await vite.ssrLoadModule('/src/services/share.ts');
  const client = new QueryClient();
  t.after(() => client.clear());
  const queryKey = ['shared-conversation', 'chat', 'fixture'];
  const queryFn = () => loadShare({ conversationId: 'chat', key: 'fixture' });
  const query = { queryKey, queryFn, retry: false };
  let status = 503;
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status }),
  );
  const pending = snapshot('success', 'pending');
  client.setQueryData(queryKey, pending);
  await assert.rejects(client.fetchQuery(query));
  assert.deepEqual(client.getQueryData(queryKey), pending);
  status = 404;
  assert.equal(await client.fetchQuery(query), null);
  status = 503;
  await assert.rejects(client.fetchQuery(query));
  assert.equal(client.getQueryData(queryKey), null);
});

test('image, image list and mesh hooks use each refreshed share snapshot', async (t) => {
  const vite = await createShareTestServer();
  t.after(() => vite.close());
  const { ConversationContext } = await vite.ssrLoadModule(
    '/src/contexts/ConversationContext.tsx',
  );
  const { useImageData, useImagesData } = await vite.ssrLoadModule(
    '/src/hooks/useImageData.ts',
  );
  const { useMeshData } = await vite.ssrLoadModule('/src/hooks/useMeshData.ts');
  assert.equal(typeof useImageData, 'function');
  assert.equal(typeof useImagesData, 'function');
  assert.equal(typeof useMeshData, 'function');
  assert.ok(ConversationContext.Provider);

  const client = new QueryClient();
  t.after(() => client.clear());
  // Populate the owner cache to ensure it cannot shadow the share's metadata.
  client.setQueryData(
    ['meshData', 'mesh'],
    snapshot('success', 'success').meshes[0],
  );
  function Inspect() {
    const image = useImageData('image');
    const list = useImagesData(['image']);
    const mesh = useMeshData({ id: 'mesh' });
    return [
      image.data.data?.status,
      list.data[0].data?.status,
      mesh.data.data?.status,
      image.url.isLoading,
      list.url[0].isLoading,
      mesh.blob.isLoading,
    ].join(',');
  }
  function render(data: SharedConversation) {
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          ConversationContext.Provider,
          {
            value: {
              conversation,
              share: {
                conversationId: conversation.id,
                key: 'fixture',
                images: data.images,
                meshes: data.meshes,
              },
            },
          },
          createElement(Inspect),
        ),
      ),
    );
  }
  assert.equal(
    render(snapshot('pending', 'pending')),
    'pending,pending,pending,false,false,false',
  );
  assert.equal(
    render(snapshot('success', 'failure')),
    'success,success,failure,true,true,false',
  );
  assert.equal(
    render(snapshot('success', 'success')),
    'success,success,success,true,true,true',
  );
});
