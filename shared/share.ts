import { z } from 'zod';
import type { Conversation, Message, MeshData, Prompt } from './types';
import type { Database } from './database';

export const shareCredentials = z.object({
  conversationId: z.string().uuid(),
  key: z.string().uuid(),
});

export type ShareCredentials = z.infer<typeof shareCredentials>;
export type SharedImage = Omit<
  Database['public']['Tables']['images']['Row'],
  'prompt' | 'image_generation_call_id'
> & { prompt: Prompt };
export type SharedConversation = {
  conversation: Conversation;
  messages: Message[];
  images: SharedImage[];
  meshes: MeshData[];
};

export const shareAsset = shareCredentials.extend({
  bucket: z.enum(['images', 'meshes']),
  id: z.string().uuid(),
});
