import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { generateText, type ModelMessage } from 'ai';
import { chatTools } from '../shared/chatAi';
import {
  DEFAULT_PARAMETRIC_MODEL,
  LEGACY_MODEL_IDS,
  normalizeModelId,
} from '../shared/models';
import { PARAMETRIC_MODELS } from '../src/lib/utils';
import { buildChatModel, priceFor } from '../src/server/aiChat';
import { thinkingEnabledFor } from '../src/server/modelCapabilities';

test('saved choices resolve directly to a priced picker model', () => {
  const ids = new Set(PARAMETRIC_MODELS.map((m) => m.id));
  assert.equal(ids.size, PARAMETRIC_MODELS.length);
  assert.ok(ids.has(DEFAULT_PARAMETRIC_MODEL));
  for (const id of ids) {
    assert.equal(normalizeModelId(id), id);
    assert.notDeepEqual(priceFor(id), priceFor('unknown'), id);
  }
  for (const id of Object.keys(LEGACY_MODEL_IDS)) {
    assert.ok(ids.has(normalizeModelId(id)), id);
  }
  assert.equal(
    normalizeModelId('google/gemini-4-hydrogen'),
    DEFAULT_PARAMETRIC_MODEL,
  );
  assert.equal(
    normalizeModelId('anthropic/claude-sonnet-5.5'),
    'anthropic/claude-sonnet-5.6',
  );
  assert.equal(priceFor('google/gemini-4-carbon').input, 4);
  assert.equal(priceFor('openai/gpt-6.3-astra', 272_001).output, 60);
});

const call = { toolCallId: 'build1', toolName: 'build_parametric_model' };
const sheet = { data: 'c2hlZXQ=', mediaType: 'image/png' };
const messages: ModelMessage[] = [
  { role: 'user', content: 'Make a cube' },
  {
    role: 'assistant',
    content: [
      {
        type: 'tool-call',
        ...call,
        input: {
          title: 'Cube',
          version: 'v1',
          code: 'cube([10, 10, 10], center=true);',
        },
        providerOptions: { google: { thoughtSignature: 'c2ln' } },
      },
    ],
  },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        ...call,
        output: {
          type: 'content',
          value: [
            { type: 'text', text: 'Rendered' },
            { type: 'image-data', ...sheet },
          ],
        },
      },
    ],
  },
];

// Exercise the installed providers without sending customer data or spending credits.
async function capture(id: string) {
  let request: Request | undefined;
  const options = {
    apiKey: 'fixture',
    fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
      request = new Request(url, init);
      return new Response('fixture', { status: 400 });
    },
  };
  const providers = {
    anthropic: () => createAnthropic(options),
    google: () => createGoogleGenerativeAI(options),
    openrouter: () => createOpenRouter(options),
  };
  const model = buildChatModel(id, providers, thinkingEnabledFor(id));
  await assert.rejects(
    generateText({
      ...model,
      messages,
      maxRetries: 0,
      maxOutputTokens: 64000,
      tools: {
        build_parametric_model: chatTools.build_parametric_model,
        answer_user: chatTools.answer_user,
      },
    }),
  );
  assert.ok(request, id);
  return {
    url: request.url,
    headers: request.headers,
    body: await request.json(),
  };
}

test('Gemini receives the rendered sheet inside the matching tool response', async () => {
  for (const id of [
    DEFAULT_PARAMETRIC_MODEL,
    'google/gemini-4-neon',
    'google/gemini-4-carbon',
  ]) {
    const { url, body } = await capture(id);
    assert.ok(
      url.includes('/models/' + id.split('/')[1] + ':generateContent'),
      url,
    );
    assert.equal(body.contents[1].parts[0].thoughtSignature, 'c2ln');
    const result = body.contents[2].parts[0].functionResponse;
    assert.equal(result.name, call.toolName);
    assert.deepEqual(result.parts[0].inlineData, {
      mimeType: sheet.mediaType,
      data: sheet.data,
    });
  }
});

test('Claude 5.6 requests opt into dropping stale thinking blocks', async () => {
  for (const tier of ['opus', 'sonnet']) {
    const { headers, body } = await capture(
      'anthropic/claude-' + tier + '-5.6',
    );
    assert.equal(body.model, 'claude-' + tier + '-5-6');
    assert.equal(body.thinking.type, 'adaptive');
    assert.equal(
      body.thinking.block_binding.prefix_mismatch_behavior,
      'drop_block',
    );
    assert.match(
      headers.get('anthropic-beta') ?? '',
      /thinking-binding-controls-2026-08-01/,
    );
  }
});

test('new OpenRouter models use the catalog id and carry inspection images', async () => {
  for (const id of [
    'openai/gpt-6.3-astra',
    'z-ai/glm-5.4',
    'deepseek/deepseek-v4.1-flash-1214',
  ]) {
    const { body } = await capture(id);
    assert.equal(body.model, id);
    assert.ok(JSON.stringify(body.messages).includes(sheet.data), id);
  }
});
