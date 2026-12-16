import { ShareNotFound } from '@/hooks/sharedAssets';
import type { ShareCredentials, SharedConversation } from '@shared/share';
import { apiUrl } from './api';

async function postShare(path: string, body: ShareCredentials) {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (response.status === 404) throw new ShareNotFound();
  if (!response.ok) throw new Error('Shared conversation unavailable');
  return response;
}

export async function loadShare(
  credentials: ShareCredentials,
): Promise<SharedConversation> {
  return (await postShare('share', credentials)).json();
}

export async function loadSharedAsset(
  credentials: ShareCredentials,
  bucket: 'images' | 'meshes',
  id: string,
) {
  const body = {
    conversationId: credentials.conversationId,
    key: credentials.key,
    bucket,
    id,
  };
  return (await postShare('share-asset', body)).blob();
}
