import type { Model } from './types';

export const DEFAULT_PARAMETRIC_MODEL = 'google/gemini-helium';

// Model ids persisted in conversation settings (and submitted by stale
// clients) outlive the picker catalog. Map retired ids to their successors
// so old conversations keep resolving to a routable, correctly priced model.
export const LEGACY_MODEL_IDS: Record<string, Model> = {
  'openai/gpt-5.5': 'openai/gpt-6.2-sol',
  'openai/gpt-5.6-sol': 'openai/gpt-6.2-sol',
  'openai/gpt-6.1-sol': 'openai/gpt-6.2-sol',
  'openai/gpt-6-astra': 'openai/gpt-6.3-astra',
  'openai/gpt-6.2-astra': 'openai/gpt-6.3-astra',
  'google/gemini-3-flash-preview': DEFAULT_PARAMETRIC_MODEL,
  'google/gemini-3.5-flash': DEFAULT_PARAMETRIC_MODEL,
  'google/gemini-3.6-flash': DEFAULT_PARAMETRIC_MODEL,
  'google/gemini-3.7-flash': DEFAULT_PARAMETRIC_MODEL,
  'google/gemini-3.8-flash': DEFAULT_PARAMETRIC_MODEL,
  'google/gemini-4-hydrogen': DEFAULT_PARAMETRIC_MODEL,
  'google/gemini-3-pro-preview': 'google/gemini-4-carbon',
  'google/gemini-3.1-pro-preview': 'google/gemini-4-carbon',
  'google/gemini-4-argon': 'google/gemini-4-carbon',
  'anthropic/claude-fable-5': 'anthropic/claude-fable-5.2',
  'anthropic/claude-fable-5.1': 'anthropic/claude-fable-5.2',
  'anthropic/claude-opus-4.8': 'anthropic/claude-opus-5.6',
  'anthropic/claude-opus-5.5': 'anthropic/claude-opus-5.6',
  'anthropic/claude-sonnet-5': 'anthropic/claude-sonnet-5.6',
  'anthropic/claude-sonnet-5.5': 'anthropic/claude-sonnet-5.6',
  'x-ai/grok-4.5': 'x-ai/grok-4.7',
  'x-ai/grok-4.6': 'x-ai/grok-4.7',
  'moonshotai/kimi-k3': 'moonshotai/kimi-k3.1-pro',
  'z-ai/glm-5.2': 'z-ai/glm-5.4',
  'z-ai/glm-5.3': 'z-ai/glm-5.4',
  'stealth/ox-alpha': 'z-ai/glm-5.3-flash',
};

export function normalizeModelId(model: Model): Model {
  return LEGACY_MODEL_IDS[model] ?? model;
}
