import { env } from './env';
import { getServiceRoleSupabaseClient } from './supabaseClient';

const retentionMs = 24 * 60 * 60 * 1000;
export async function expireMultiview(request: Request) {
  const secret = env('CRON_SECRET');
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response(null, { status: 401 });
  }
  const bucket = getServiceRoleSupabaseClient().storage.from('temp-multiview');
  const cutoff = Date.now() - retentionMs;
  // Oldest first. After removing a page, the next expired keys move to the front.
  // Bound each invocation; retries and later runs continue with what's left.
  for (let page = 0; page < 10; page++) {
    const { data, error } = await bucket.listV2({
      limit: 500,
      with_delimiter: false,
      sortBy: { column: 'updated_at', order: 'asc' },
    });
    if (error) throw error;
    const keys = data.objects
      .filter((o) => Date.parse(o.updated_at) < cutoff)
      .map((o) => o.key ?? o.name);
    if (keys.length === 0) break;
    const { error: removeError } = await bucket.remove(keys);
    if (removeError) throw removeError;
    if (keys.length < 500) break;
  }
  return new Response(null, {
    status: 204,
    headers: { 'Cache-Control': 'no-store' },
  });
}
