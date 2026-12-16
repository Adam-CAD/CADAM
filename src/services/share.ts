import type { ShareCredentials, SharedConversation } from '@shared/share';
import { apiUrl } from './api';

async function postShare(path: string, body: ShareCredentials) {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Shared conversation unavailable');
  return response;
}

export async function loadShare(
  credentials: ShareCredentials,
): Promise<SharedConversation | null> {
  // A 404 must replace any successful React Query snapshot. Throwing would
  // preserve previously loaded data when a later refresh fails.
  const response = await postShare('share', credentials);
  return response ? response.json() : null;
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
  const response = await postShare('share-asset', body);
  if (!response) throw new Error('Shared asset unavailable');
  return response.blob();
}
