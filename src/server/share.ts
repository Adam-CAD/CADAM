import { shareAsset, shareCredentials } from '@shared/share';
import { getServiceRoleSupabaseClient } from './supabaseClient';

const privateHeaders = { 'Cache-Control': 'private, no-store' };
const missing = () =>
  new Response(null, { status: 404, headers: privateHeaders });

// Resolve a single capability server-side. Never send a Storage URL or legacy sharing columns.
export async function readShare(request: Request, asset: boolean) {
  const body: unknown = await request.json().catch(() => null);
  const input = shareCredentials.safeParse(body);
  if (!input.success) return missing();

  const db = getServiceRoleSupabaseClient();
  const { conversationId, key } = input.data;

  const lookup = () =>
    db.rpc('resolve_conversation_share', {
      target_id: conversationId,
      supplied_key: key,
    });

  if (asset) {
    const object = shareAsset.safeParse(body);
    if (!object.success) return missing();
    const { bucket, id } = object.data;
    const { data: parent, error } = await lookup()
      .select('user_id')
      .maybeSingle();
    if (error) throw error;
    if (!parent) return missing();
    // Uploads can exist in Storage before the owner commits them to the chat.
    const records =
      bucket === 'images'
        ? db.from('images').select('id')
        : db.from('meshes').select('file_type');
    const { data: record, error: recordError } = await records
      .eq('id', id)
      .eq('user_id', parent.user_id)
      .eq('conversation_id', conversationId)
      .eq('status', 'success')
      .maybeSingle();
    if (recordError) throw recordError;
    if (!record) return missing();

    const path = `${parent.user_id}/${conversationId}/${id}`;
    const name = 'file_type' in record ? `${path}.${record.file_type}` : path;
    const { data, error: downloadError } = await db.storage
      .from(bucket)
      .download(name, {}, { cache: 'no-store' })
      .asStream();
    if (downloadError || !data) return missing();
    return new Response(data, {
      headers: {
        ...privateHeaders,
        'Content-Type': 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const { data, error } = await lookup()
    .select(
      'id,user_id,created_at,updated_at,title,type,privacy,settings,current_message_leaf_id,messages(id,created_at,conversation_id,role,parts,metadata,content,rating,parent_message_id),images!images_conversation_id_fkey(id,user_id,conversation_id,created_at,status,prompt),meshes!meshes_conversation_id_fkey(id,user_id,conversation_id,created_at,status,prompt,images,file_type)',
    )
    .order('created_at', { referencedTable: 'messages', ascending: true })
    .maybeSingle();
  if (error) throw error;
  if (!data) return missing();
  const { messages, images, meshes, ...conversation } = data;
  return Response.json(
    {
      conversation,
      messages,
      images: images.filter((image) => image.user_id === conversation.user_id),
      meshes: meshes.filter((mesh) => mesh.user_id === conversation.user_id),
    },
    { headers: privateHeaders },
  );
}
