import { z } from 'zod';
import type { Conversation, Message, MeshData } from './types';
import type { Database } from './database';

export const shareRequest = z.object({
  conversationId: z.string().uuid(),
});

export type SharedImage = Pick<
  Database['public']['Tables']['images']['Row'],
  'id' | 'user_id' | 'conversation_id' | 'created_at' | 'status' | 'prompt'
>;
export type SharedConversation = {
  conversation: Conversation;
  messages: Message[];
  images: SharedImage[];
  meshes: MeshData[];
};

export const shareAsset = shareRequest.extend({
  bucket: z.enum(['images', 'meshes']),
  id: z.string().uuid(),
});
