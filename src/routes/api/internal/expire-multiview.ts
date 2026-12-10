import { createFileRoute } from '@tanstack/react-router';
import { expireMultiview } from '@/server/expireMultiview';

export const Route = createFileRoute('/api/internal/expire-multiview')({
  server: { handlers: { GET: ({ request }) => expireMultiview(request) } },
});
