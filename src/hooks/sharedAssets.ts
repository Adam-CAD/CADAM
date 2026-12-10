import type { SharedConversation } from '@shared/share';
import type { QueryState } from '@tanstack/react-query';

export function shareRefetchInterval({
  state: { data, status },
}: {
  state: Pick<QueryState<SharedConversation>, 'data' | 'status'>;
}) {
  if (!data || status === 'error') return false;
  const pending =
    data.images.some((image) => image.status === 'pending') ||
    data.meshes.some((mesh) => mesh.status === 'pending');
  return pending ? 3000 : false;
}

// The share query owns this metadata, including its loading and refresh lifecycle.
export function sharedAssetData<T extends { id: string }>(
  rows: T[],
  id: string,
) {
  const data = rows.find((row) => row.id === id);
  return { data, isError: !data, isLoading: false };
}
