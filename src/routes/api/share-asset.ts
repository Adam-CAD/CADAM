import { createFileRoute } from '@tanstack/react-router';
import { readShare } from '@/server/share';

export const Route = createFileRoute('/api/share-asset')({
  server: { handlers: { POST: ({ request }) => readShare(request, true) } },
});
