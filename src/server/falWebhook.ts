import {
  getServiceRoleSupabaseClient,
  type SupabaseClient,
} from './supabaseClient';
import { verifyFalSignature } from './falSignature';
import { fetchFalModel, InvalidFalOutput, readBounded } from './falModel';
import { isRecord } from './api';

const MAX_CALLBACK_BYTES = 256 * 1024;
const retry = () => new Response('Retry delivery', { status: 503 });
const acknowledge = () => new Response(null, { status: 204 });

async function processDelivery(
  client: SupabaseClient,
  requestId: string,
  body: { status: 'OK' | 'ERROR'; payload: unknown },
) {
  // Claim by the signed provider ID alone. Ignore query parameters entirely.
  // An expired lease permits recovery after an interrupted function invocation.
  const now = Date.now();
  const lease = new Date(now + 120000).toISOString();
  const { data: job, error } = await client
    .from('fal_jobs')
    .update({ lease_until: lease })
    .eq('request_id', requestId)
    .eq('finished', false)
    .lt('lease_until', new Date(now).toISOString())
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!job) {
    const { data, error: lookupError } = await client
      .from('fal_jobs')
      .select('finished')
      .eq('request_id', requestId)
      .maybeSingle();
    if (lookupError) throw lookupError;
    return data?.finished ? acknowledge() : retry();
  }

  const id = job.mesh_id ?? job.preview_id;
  if (!id) throw new Error('FAL job has no target');
  const table = job.mesh_id ? 'meshes' : 'previews';
  try {
    const { data: row, error: rowError } = await client
      .from(table)
      .select('status')
      .eq('id', id)
      .eq('user_id', job.user_id)
      .eq('conversation_id', job.conversation_id)
      .eq('status', 'pending')
      .maybeSingle();
    if (rowError) throw rowError;

    const { data: owner, error: ownerError } = await client
      .from('conversations')
      .select('id')
      .eq('id', job.conversation_id)
      .eq('user_id', job.user_id)
      .maybeSingle();
    if (ownerError) throw ownerError;

    if (row && owner) {
      let fileType = job.preferred_format;
      let status: 'success' | 'failure' = 'failure';
      if (body.status === 'OK') {
        try {
          const model = await fetchFalModel(
            body.payload,
            job.preferred_format === 'fbx' ? 'fbx' : 'glb',
          );
          fileType = model.fileType;
          // Deterministic destination from server-recorded submission metadata.
          // Upsert allows retry after storage succeeded but the DB update failed.
          const { error: uploadError } = await client.storage
            .from(table)
            .upload(
              `${job.user_id}/${job.conversation_id}/${id}.${fileType}`,
              model.bytes,
              {
                contentType: model.contentType,
                upsert: true,
              },
            );
          if (uploadError) throw uploadError;
          status = 'success';
        } catch (error) {
          if (!(error instanceof InvalidFalOutput)) throw error;
        }
      }

      const update = job.mesh_id
        ? client.from('meshes').update({ status, file_type: fileType })
        : client.from('previews').update({ status });
      const { data: updated, error: updateError } = await update
        .eq('id', id)
        .eq('user_id', job.user_id)
        .eq('conversation_id', job.conversation_id)
        .eq('status', 'pending')
        .select('id')
        .maybeSingle();
      if (updateError) throw updateError;
      if (updated) {
        const channel = client.channel(`mesh-updates-${job.user_id}`, {
          config: { private: true },
        });
        try {
          await channel.send({
            type: 'broadcast',
            event: 'mesh-updated',
            payload: {
              kind: job.mesh_id ? 'mesh' : 'preview',
              id,
              status,
              conversation_id: job.conversation_id,
            },
          });
        } finally {
          await client.removeAllChannels();
        }
      }
    }
    const { error: finishError } = await client
      .from('fal_jobs')
      .update({ finished: true })
      .eq('request_id', requestId)
      .eq('lease_until', lease);
    if (finishError) throw finishError;
    return acknowledge();
  } catch (error) {
    await client
      .from('fal_jobs')
      .update({ lease_until: '-infinity' })
      .eq('request_id', requestId)
      .eq('lease_until', lease);
    throw error;
  }
}

export async function handleFalWebhookRequest(request: Request) {
  try {
    const raw = await readBounded(
      request,
      MAX_CALLBACK_BYTES,
      AbortSignal.timeout(5000),
    );
    const signedId = await verifyFalSignature(request, raw);
    if (!signedId) return new Response('Unauthorized', { status: 401 });
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return new Response('Invalid callback', { status: 400 });
    }
    if (
      !isRecord(body) ||
      typeof body.request_id !== 'string' ||
      !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body.request_id) ||
      (signedId !== body.request_id && signedId !== body.gateway_request_id) ||
      (body.status !== 'OK' && body.status !== 'ERROR')
    ) {
      return new Response('Invalid callback', { status: 400 });
    }
    return await processDelivery(
      getServiceRoleSupabaseClient(),
      body.request_id,
      {
        status: body.status,
        payload: body.payload,
      },
    );
  } catch (error) {
    if (error instanceof InvalidFalOutput)
      return new Response('Invalid body size', { status: 413 });
    console.error('FAL delivery processing unavailable');
    return retry();
  }
}
