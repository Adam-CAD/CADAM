import type { Database } from '@shared/database';
import { corsHeaders, isRecord } from './api';
import { fal } from '@fal-ai/client';
import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';
import { z } from 'zod';
import {
  assertImageReferences,
  generateImageWithFalFlux,
  generateImageWithGeminiMultiTurn,
  generateImageWithGptImage,
  INSTRUCTIONS_3D as instructions3D,
  type GptImageModel,
  type GptImageQuality,
} from './imageGen';
import { Model, MeshFileType } from '@shared/types';
import {
  getServiceRoleSupabaseClient,
  type SupabaseClient,
} from './supabaseClient';
import { reformatSignedUrl } from './messageUtils';
import { billing, BillingClientError } from './billingClient';
import { logApiError, logError } from './serverLog';
import { Buffer } from 'node:buffer';
import { env, requiredEnv, webhookBaseUrl } from './env';

const MESH_TOKEN_COST = 30;
const meshReferences = z.object({
  mesh: z.string().uuid().nullish(),
  images: z.array(z.string().uuid()).nullish(),
});

// Initialize Sentry for error logging

// Constants
const TEXTURELESS_MAX_POLYGONS = 50000;

const DEBUG_LOGS =
  env('ENVIRONMENT') === 'local' || env('DEBUG_LOGS') === 'true';
const debugLog = (...args: unknown[]) => {
  if (DEBUG_LOGS) console.log(...args);
};

function optionalErrorField(error: unknown, field: 'body' | 'status') {
  return isRecord(error) ? error[field] : undefined;
}

function runBackgroundTask(task: Promise<unknown>) {
  const loggedTask = task.catch((error) => {
    console.error('Background task failed:', error);
  });
  const requestContext = Reflect.get(
    globalThis,
    Symbol.for('@vercel/request-context'),
  );
  if (isRecord(requestContext) && typeof requestContext.get === 'function') {
    const context = requestContext.get();
    if (isRecord(context) && typeof context.waitUntil === 'function') {
      context.waitUntil(loggedTask);
      return;
    }
  }
  void loggedTask;
}

// Returns the image_generation_call_id to thread into the next GPT Image
// call, or null when the prior image was produced by a fallback (Gemini/Flux)
// and has no call ID.
//
// Branch-aware: when the user is editing a specific mesh (via the `mesh`
// request param), we prefer that mesh's latest image — otherwise a global
// "most recent in conversation" lookup would grab a sibling-branch image the
// user isn't looking at, and GPT Image would silently edit the wrong
// output. Without a specific mesh in focus, fall back to conversation-wide
// latest (linear editing flow).
//
// We do NOT filter for non-null call IDs: if the last turn fell back,
// skipping its null row and surfacing an older GPT Image call ID would
// make GPT Image edit an image two turns ago while the user is looking
// at the fallback output.
async function getPriorImageCallId(
  supabaseClient: SupabaseClient,
  userId: string,
  conversationId: string,
  preferMeshId: string | undefined,
): Promise<string | null> {
  if (preferMeshId) {
    // CRITICAL: filter by user_id + conversation_id here. preferMeshId comes
    // from the untrusted request body, and the service-role client bypasses
    // RLS. Without this filter, a user could pass another user's mesh UUID
    // to thread the victim's OpenAI multi-turn continuity ID into their own
    // GPT Image call.
    const { data: meshRow } = await supabaseClient
      .from('meshes')
      .select('images')
      .eq('id', preferMeshId)
      .eq('user_id', userId)
      .eq('conversation_id', conversationId)
      .maybeSingle();
    const meshImageIds = Array.isArray(meshRow?.images)
      ? meshRow.images.filter(
          (image): image is string => typeof image === 'string',
        )
      : [];
    if (meshImageIds.length > 0) {
      const { data } = await supabaseClient
        .from('images')
        .select('image_generation_call_id')
        .in('id', meshImageIds)
        .eq('user_id', userId)
        .eq('conversation_id', conversationId)
        .eq('status', 'success')
        .order('created_at', { ascending: false })
        .limit(1);
      return data?.[0]?.image_generation_call_id ?? null;
    }
  }

  const { data } = await supabaseClient
    .from('images')
    .select('image_generation_call_id')
    .eq('conversation_id', conversationId)
    .eq('user_id', userId)
    .eq('status', 'success')
    .order('created_at', { ascending: false })
    .limit(1);

  return data?.[0]?.image_generation_call_id ?? null;
}

// Unified mesh-image generation. Every mesh mode goes through this helper:
//   1. Primary: GPT Image via OpenAI Responses API (canonical per OpenAI
//      docs, supports multi-turn via image_generation_call id)
//   2. Fallback 1: Gemini 3 Pro Image (nano banana pro)
//   3. Fallback 2: Flux (fal-ai)
//
// Flux is also the sole provider for mesh previews (see submitPreviewJob),
// which intentionally does not go through this chain.
// Per-mode GPT Image model and quality. fast mode uses Flare at `low` since
// fast-mode output is inherently draft quality. quality/ultra use Sunburst at
// `high` for final seed fidelity. See https://developers.openai.com/api/docs/guides/image-generation
// for pricing tiers.
const GPT_IMAGE_BY_MESH_MODEL: Record<
  'fast' | 'quality' | 'ultra',
  { imageModel: GptImageModel; quality: GptImageQuality }
> = {
  fast: { imageModel: 'gpt-image-2.6-flare', quality: 'low' },
  quality: { imageModel: 'gpt-image-2.6-sunburst', quality: 'high' },
  ultra: { imageModel: 'gpt-image-2.6-sunburst', quality: 'high' },
};

async function generateMeshImage(
  userId: string,
  conversationId: string,
  prompt: string,
  // Fresh references uploaded in *this* turn — take precedence for base64.
  freshUserImages: string[],
  // All available reference images in the conversation (includes mesh
  // previews and prior mesh images) — used when no fresh upload.
  allImages: string[],
  // The specific mesh the user is editing from (branch anchor), if any.
  // Makes the multi-turn lookup branch-aware.
  priorMeshId: string | undefined,
  sentryStage: { meshModel: 'fast' | 'quality' | 'ultra'; subStage?: string },
): Promise<{
  imageBytes: Buffer;
  imageCallId: string | null;
  contentType: 'image/jpeg' | 'image/png';
}> {
  const supabaseClient = getSupabaseClient();
  const hasFreshUserImages = freshUserImages.length > 0;
  // Skip the call-id lookup when the user is providing fresh reference
  // material — we want GPT Image to anchor on the new upload, not a
  // prior turn's output.
  let priorImageCallId: string | null;
  // Tri-state for observability so Sentry breadcrumbs distinguish
  // "threaded a prior id", "no prior existed" (or prior was a fallback),
  // and "prior existed but we suppressed it because the user uploaded
  // fresh reference material this turn".
  let priorImageCallIdStatus:
    | 'threaded'
    | 'none_available'
    | 'suppressed_by_fresh_upload';
  if (hasFreshUserImages) {
    priorImageCallId = null;
    priorImageCallIdStatus = 'suppressed_by_fresh_upload';
  } else {
    priorImageCallId = await getPriorImageCallId(
      supabaseClient,
      userId,
      conversationId,
      priorMeshId,
    );
    priorImageCallIdStatus =
      priorImageCallId !== null ? 'threaded' : 'none_available';
  }
  const gptImageReferenceImages = hasFreshUserImages
    ? freshUserImages
    : allImages;

  const { imageModel, quality } =
    GPT_IMAGE_BY_MESH_MODEL[sentryStage.meshModel];

  const sentryContext = {
    functionName: 'mesh' as const,
    statusCode: 500,
    userId,
    conversationId,
  };

  let provider: 'gpt-image' | 'nano-banana-pro' | 'flux';
  let result: {
    imageBytes: Buffer;
    imageCallId: string | null;
    contentType: 'image/jpeg' | 'image/png';
  };

  try {
    result = await generateImageWithGptImage(
      supabaseClient,
      getOpenAI(),
      userId,
      conversationId,
      prompt,
      gptImageReferenceImages,
      priorImageCallId,
      imageModel,
      quality,
    );
    provider = 'gpt-image';
  } catch (gptImageError) {
    logError(gptImageError, {
      ...sentryContext,
      additionalContext: {
        stage: 'gpt_image_2_fallback',
        hasFreshUserImages,
        priorImageCallIdStatus,
        ...sentryStage,
      },
    });
    try {
      const imageBytes = await generateImageWithGeminiMultiTurn(
        supabaseClient,
        getGoogleGenAI(),
        userId,
        conversationId,
        prompt,
        gptImageReferenceImages,
      );
      // Gemini Multi-Turn returns png.
      result = { imageBytes, imageCallId: null, contentType: 'image/png' };
      provider = 'nano-banana-pro';
    } catch (geminiError) {
      logError(geminiError, {
        ...sentryContext,
        additionalContext: {
          stage: 'nano_banana_pro_fallback',
          hasFreshUserImages,
          priorImageCallIdStatus,
          ...sentryStage,
        },
      });
      try {
        const imageBytes = await generateImageWithFalFlux(
          supabaseClient,
          userId,
          conversationId,
          prompt,
          gptImageReferenceImages,
        );
        // Flux returns png per its output_format config.
        result = { imageBytes, imageCallId: null, contentType: 'image/png' };
        provider = 'flux';
      } catch (fluxError) {
        logError(fluxError, {
          ...sentryContext,
          additionalContext: {
            stage: 'flux_fallback',
            hasFreshUserImages,
            priorImageCallIdStatus,
            ...sentryStage,
          },
        });
        throw fluxError;
      }
    }
  }

  // Diagnostic log — gated on DEBUG_LOGS. In prod, ground truth comes from:
  //   - images.image_generation_call_id (null = fallback ran, non-null = GPT Image)
  //   - Sentry events tagged stage=gpt_image_2_fallback / nano_banana_pro_fallback
  //     / flux_fallback with full meshModel + subStage context
  // This line stays opt-in for live debugging without polluting prod logs.
  debugLog(
    `[mesh] image_gen provider=${provider} meshModel=${sentryStage.meshModel}` +
      (sentryStage.subStage ? ` subStage=${sentryStage.subStage}` : '') +
      (provider === 'gpt-image'
        ? ` model=${imageModel} quality=${quality}`
        : '') +
      ` contentType=${result.contentType}` +
      ` callId=${result.imageCallId ?? 'none'}`,
  );

  return result;
}

// Helper function to get the most recent mesh preview from the conversation
async function getRecentMeshPreview(
  supabaseClient: SupabaseClient,
  userId: string,
  conversationId: string,
): Promise<string | null> {
  try {
    // Get the most recent mesh from this conversation
    const { data: recentMesh, error: meshError } = await supabaseClient
      .from('meshes')
      .select('id')
      .eq('user_id', userId)
      .eq('conversation_id', conversationId)
      .eq('status', 'success')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (meshError || !recentMesh) {
      return null;
    }

    // Check if a preview exists for this mesh
    const { data: previewFiles, error: previewError } =
      await supabaseClient.storage
        .from('images')
        .list(`${userId}/${conversationId}`, {
          search: `preview-${recentMesh.id}`,
          limit: 1,
        });

    if (previewError || !previewFiles || previewFiles.length === 0) {
      return null;
    }

    return previewFiles[0].name;
  } catch (error) {
    console.warn('Failed to get recent mesh preview:', error);
    return null;
  }
}

let falConfigured = false;
function ensureFalConfig() {
  if (falConfigured) return;
  requiredEnv('FAL_WEBHOOK_USER_ID');
  fal.config({ credentials: requiredEnv('FAL_KEY') });
  falConfigured = true;
}

function getGoogleGenAI() {
  return new GoogleGenAI({ apiKey: requiredEnv('GOOGLE_API_KEY') });
}

function getOpenAI() {
  return new OpenAI({ apiKey: requiredEnv('OPENAI_API_KEY') });
}

function getSupabaseClient() {
  return getServiceRoleSupabaseClient();
}

export async function handleMeshRequest(req: Request) {
  try {
    debugLog('=== DENO.SERVE MESH FUNCTION ENTRY POINT ===');
    debugLog('Mesh function called', {
      method: req.method,
      url: req.url,
      timestamp: new Date().toISOString(),
    });

    if (req.method === 'OPTIONS') {
      console.log('=== HANDLING OPTIONS REQUEST ===');
      return new Response('ok', { headers: corsHeaders });
    }

    if (req.method !== 'POST') {
      console.log('=== METHOD NOT ALLOWED ===', req.method);
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Authenticate user using bearer token
    debugLog('=== AUTHENTICATING USER ===');
    const authHeader = req.headers.get('Authorization');
    const token = authHeader?.replace('Bearer ', '');
    debugLog('Auth header present:', !!authHeader);
    if (!token) {
      return new Response(
        JSON.stringify({ error: { message: 'Unauthorized' } }),
        {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    const supabaseClient = getSupabaseClient();
    const { data: userData, error: userError } =
      await supabaseClient.auth.getUser(token);

    if (!userData.user) {
      logError(new Error('No user found in token'), {
        functionName: 'mesh',
        statusCode: 401,
      });
      return new Response(
        JSON.stringify({ error: { message: 'Unauthorized' } }),
        {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    if (userError) {
      logError(userError, {
        functionName: 'mesh',
        statusCode: 401,
      });
      return new Response(
        JSON.stringify({ error: { message: userError.message } }),
        {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    // Deduct tokens for mesh operation via adam-billing
    if (!userData.user.email) {
      return new Response(
        JSON.stringify({ error: { message: 'User email missing' } }),
        {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    const requestBody = await req.json();

    debugLog('=== MESH FUNCTION CALLED ===');
    debugLog('Mesh function request body:', {
      ...requestBody,
      text: requestBody.text
        ? requestBody.text.substring(0, 100) + '...'
        : undefined,
    });

    const {
      images,
      mesh,
      text,
      conversationId,
      model,
      meshTopology,
      polygonCount,
      preferredFormat,
    }: {
      images?: string[];
      mesh?: string;
      text?: string;
      conversationId?: string;
      model?: Model;
      meshTopology?: 'quads' | 'polys';
      polygonCount?: number;
      preferredFormat?: 'glb' | 'fbx';
    } = requestBody;

    debugLog('Model parameter extracted:', model);

    if (!conversationId) {
      logError(new Error('Conversation ID is required'), {
        functionName: 'mesh',
        statusCode: 400,
        userId: userData.user?.id,
      });
      return new Response(
        JSON.stringify({ error: { message: 'Conversation ID is required' } }),
        {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    if (
      (!images || !Array.isArray(images) || images.length === 0) &&
      !text &&
      !mesh
    ) {
      logError(new Error('Images or text not found'), {
        functionName: 'mesh',
        statusCode: 400,
        userId: userData.user?.id,
        conversationId,
        additionalContext: {
          hasImages: !!images,
          imagesLength: images?.length,
          hasText: !!text,
          hasMesh: !!mesh,
        },
      });
      return new Response(
        JSON.stringify({ error: { message: 'Images or text not found' } }),
        {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    const { data: ownedConversation, error: ownerError } = await supabaseClient
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .eq('user_id', userData.user.id)
      .maybeSingle();
    if (ownerError) throw ownerError;
    if (!ownedConversation) {
      return Response.json(
        { error: { message: 'Conversation not found' } },
        { status: 404, headers: corsHeaders },
      );
    }

    if (!meshReferences.safeParse({ mesh, images }).success) {
      return Response.json(
        { error: { message: 'Invalid mesh or image reference' } },
        { status: 400, headers: corsHeaders },
      );
    }
    if (mesh) {
      const { data: reference, error } = await supabaseClient
        .from('meshes')
        .select('id')
        .eq('id', mesh)
        .eq('user_id', userData.user.id)
        .eq('conversation_id', conversationId)
        .maybeSingle();
      if (error) throw error;
      if (!reference) {
        return Response.json(
          { error: { message: 'Reference mesh not found' } },
          { status: 404, headers: corsHeaders },
        );
      }
    }

    ensureFalConfig();
    const appBaseUrl = webhookBaseUrl();
    const meshReferenceId = crypto.randomUUID();
    try {
      const result = await billing.consume(userData.user.email, {
        tokens: MESH_TOKEN_COST,
        operation: 'mesh',
        referenceId: meshReferenceId,
      });
      if (!result.ok) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'insufficient_tokens',
              code: 'insufficient_tokens',
              tokensRequired: result.tokensRequired,
              tokensAvailable: result.tokensAvailable,
            },
          }),
          {
            status: 402,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          },
        );
      }
    } catch (err) {
      const status = err instanceof BillingClientError ? err.status : 502;
      logError(err, {
        functionName: 'mesh',
        statusCode: status,
        userId: userData.user.id,
      });
      return new Response(
        JSON.stringify({ error: { message: 'billing_unavailable' } }),
        {
          status: 502,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    // Determine file type based on model, topology, and user preference
    let fileType: MeshFileType;
    if (
      (model === 'quality' || model === 'ultra') &&
      meshTopology === 'quads'
    ) {
      // For quad topology, allow user to choose format (default to FBX for better quad support)
      fileType = preferredFormat === 'glb' ? 'glb' : 'fbx';
    } else {
      // For non-quad topology, default to GLB
      fileType = 'glb';
    }

    const { data: meshData, error: meshError } = await supabaseClient
      .from('meshes')
      .insert({
        user_id: userData.user.id,
        images: images ?? null,
        conversation_id: conversationId,
        file_type: fileType,
        prompt: {
          ...(text && { text: text }),
          ...(images && images.length > 0 && { images: images }),
          ...(mesh && { mesh: mesh }),
          ...(model && { model: model }),
        },
      })
      .select()
      .single();

    if (meshError) {
      logError(meshError, {
        functionName: 'mesh',
        statusCode: 500,
        userId: userData.user?.id,
        conversationId,
        additionalContext: {
          operation: 'insert_mesh_record',
          fileType,
          model,
        },
      });
      return new Response(
        JSON.stringify({ error: { message: meshError.message } }),
        {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    // Skip Flux-based preview for quality model - use Gemini image instead (via createHunyuanPreview)
    if (model !== 'quality') {
      runBackgroundTask(
        submitPreviewJob(
          supabaseClient,
          text,
          images,
          mesh,
          userData.user.id,
          conversationId,
          meshData.id,
          appBaseUrl,
        ),
      );
    }

    console.log('=== SUBMITTING MESH JOB ===');
    debugLog(
      'Final model parameter being passed to submitMeshJob:',
      model ?? 'quality',
    );

    runBackgroundTask(
      submitMeshJob(
        supabaseClient,
        text,
        images,
        mesh,
        userData.user.id,
        conversationId,
        meshData.id,
        model ?? 'quality',
        fileType,
        meshTopology,
        polygonCount,
        appBaseUrl,
      ),
    );

    return new Response(JSON.stringify({ id: meshData.id, fileType }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (unexpectedError) {
    console.error('=== UNEXPECTED ERROR IN MESH FUNCTION ===');
    console.error('Unexpected error:', unexpectedError);
    console.error(
      'Error stack:',
      unexpectedError instanceof Error ? unexpectedError.stack : undefined,
    );

    return new Response(
      JSON.stringify({
        error: {
          message: 'An unexpected error occurred',
          details:
            unexpectedError instanceof Error
              ? unexpectedError.message
              : String(unexpectedError),
        },
      }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  }
}

// The provider may deliver before this insert commits. An unknown signed request
// receives a retryable response; callback URLs never choose a resource or bucket.
export async function recordFalJob(
  client: SupabaseClient,
  requestId: string,
  target: { mesh_id: string } | { preview_id: string },
  userId: string,
  conversationId: string,
  preferredFormat: MeshFileType,
) {
  const job: Database['public']['Tables']['fal_jobs']['Insert'] = {
    request_id: requestId,
    ...target,
    user_id: userId,
    conversation_id: conversationId,
    preferred_format: preferredFormat,
  };
  // An insert may have committed even if its response was lost. Never replace
  // a mapping or reset a delivery lease while recovering that response.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { error } = await client.from('fal_jobs').insert(job);
    if (!error) return;
    const { data } = await client
      .from('fal_jobs')
      .select('request_id')
      .match(job)
      .maybeSingle();
    if (data) return;
    if (attempt === 2 || error.code === '23503') throw error;
    await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
  }
}

// Function that submits a mesh job to fal
async function submitMeshJob(
  supabaseClient: SupabaseClient,
  text: string | undefined,
  images: string[] | undefined,
  mesh: string | undefined,
  userId: string,
  conversationId: string,
  meshId: string,
  model: Model,
  fileType: MeshFileType,
  meshTopology: 'quads' | 'polys' | undefined,
  polygonCount: number | undefined,
  appBaseUrl: string,
) {
  ensureFalConfig();
  debugLog('=== SUBMIT MESH JOB FUNCTION CALLED ===');
  debugLog('submitMeshJob received model:', model);
  // debugLog('submitMeshJob model === ultra:', model === 'ultra');

  debugLog('Environment variables:', {
    ENVIRONMENT: env('ENVIRONMENT'),
    SUPABASE_URL: env('VITE_SUPABASE_URL') ? 'SET' : 'NOT SET',
    WEBHOOK_BASE_URL: appBaseUrl ? 'SET' : 'NOT SET',
    appBaseUrl,
  });

  let imageInputs: string[] = [];

  try {
    // Collect all available images from different sources
    let meshImages: string[] = [];

    // If mesh is provided, get images of that mesh
    if (mesh) {
      // Get the mesh data to check if it has images
      const { data: meshData, error: meshDataError } = await supabaseClient
        .from('meshes')
        .select('images')
        .eq('id', mesh)
        .eq('user_id', userId)
        .eq('conversation_id', conversationId)
        .single();

      if (meshDataError) {
        // If we can't fetch mesh data, just continue without mesh images
        console.warn(`Failed to fetch mesh data: ${meshDataError.message}`);
      } else {
        // If the mesh has images in the images column, use those
        if (
          meshData.images &&
          Array.isArray(meshData.images) &&
          meshData.images.length > 0
        ) {
          // Use the image IDs directly since generateImageWithResponses expects IDs
          meshImages = meshData.images;
        } else {
          // Otherwise, use the preview images from storage
          // Check if preview images exist in storage
          const { data: previewImageList, error: previewListError } =
            await supabaseClient.storage
              .from('images')
              .list(`${userId}/${conversationId}`, {
                search: `preview-${mesh}`,
              });

          if (previewListError) {
            // If we can't list preview images, just continue without them
            console.warn(
              `Failed to list preview images: ${previewListError.message}`,
            );
          } else if (previewImageList && previewImageList.length > 0) {
            // Just use the preview image filenames - generateImageWithResponses will handle the fallback
            meshImages = previewImageList.map((file) => file.name);
          }
        }
      }
    }

    // Get the most recent mesh preview for visual continuity
    const recentMeshPreview = await getRecentMeshPreview(
      supabaseClient,
      userId,
      conversationId,
    );

    // Combine all available images (including recent mesh preview if available)
    const allImages = [...(images || []), ...meshImages];
    if (recentMeshPreview && !allImages.includes(recentMeshPreview)) {
      allImages.push(recentMeshPreview);
    }
    assertImageReferences(allImages);

    // Skip initial image generation for ultra model - it has its own flow
    if (model === 'ultra') {
      // Ultra model handles image generation differently, skip to model-specific logic
      debugLog('Skipping initial image generation for ultra model');
    } else if (text && text.trim() !== '') {
      // Generate images for standard and textureless models
      if (model === 'quality') {
        // Use Gemini 3 Pro with fallback to Flux for quality model
        const { data: imageData, error: imageError } = await supabaseClient
          .from('images')
          .insert({
            user_id: userId,
            conversation_id: conversationId,
            status: 'pending',
            prompt: {
              ...(text && { text: text }),
              ...(allImages.length > 0 && { images: allImages }),
              ...(model && { model: model }),
            },
          })
          .select()
          .single();

        if (imageError) {
          throw new Error(imageError.message);
        }

        await supabaseClient
          .from('meshes')
          .update({
            images: [imageData.id],
          })
          .eq('id', meshId);

        const newPrompt =
          allImages.length > 0
            ? `${instructions3D} Edit the provided image(s) to: ${text}`
            : `${instructions3D} Generate a new image: ${text}`;

        const { imageBytes, imageCallId, contentType } =
          await generateMeshImage(
            userId,
            conversationId,
            newPrompt,
            images ?? [],
            allImages,
            mesh,
            { meshModel: 'quality' },
          );

        const { error: imageUploadError } = await supabaseClient.storage
          .from('images')
          .upload(`${userId}/${conversationId}/${imageData.id}`, imageBytes, {
            contentType,
          });

        if (imageUploadError) {
          throw new Error(imageUploadError.message);
        }

        await supabaseClient
          .from('images')
          .update({
            status: 'success',
            image_generation_call_id: imageCallId,
          })
          .eq('id', imageData.id);

        const { data: imageSignedUrl, error: imageSignedUrlError } =
          await supabaseClient.storage
            .from('images')
            .createSignedUrl(
              `${userId}/${conversationId}/${imageData.id}`,
              60 * 60,
            );

        if (imageSignedUrlError) {
          throw new Error(imageSignedUrlError.message);
        }

        imageInputs = [reformatSignedUrl(imageSignedUrl.signedUrl)];
      } else {
        // Standard single-image generation for fast mode
        const { data: imageData, error: imageError } = await supabaseClient
          .from('images')
          .insert({
            user_id: userId,
            conversation_id: conversationId,
            status: 'pending',
            prompt: {
              ...(text && { text: text }),
              ...(allImages.length > 0 && { images: allImages }),
              ...(model && { model: model }),
            },
          })
          .select()
          .single();

        if (imageError) {
          throw new Error(imageError.message);
        }

        await supabaseClient
          .from('meshes')
          .update({
            images: [imageData.id],
          })
          .eq('id', meshId);

        const newPrompt =
          allImages.length > 0
            ? `${instructions3D} Edit the provided image(s) to: ${text}`
            : `${instructions3D} Generate a new image: ${text}`;

        const { imageBytes, imageCallId, contentType } =
          await generateMeshImage(
            userId,
            conversationId,
            newPrompt,
            images ?? [],
            allImages,
            mesh,
            { meshModel: 'fast' },
          );

        const { error: imageUploadError } = await supabaseClient.storage
          .from('images')
          .upload(`${userId}/${conversationId}/${imageData.id}`, imageBytes, {
            contentType,
          });

        if (imageUploadError) {
          throw new Error(imageUploadError.message);
        }

        await supabaseClient
          .from('images')
          .update({
            status: 'success',
            image_generation_call_id: imageCallId,
          })
          .eq('id', imageData.id);

        const { data: imageSignedUrl, error: imageSignedUrlError } =
          await supabaseClient.storage
            .from('images')
            .createSignedUrl(
              `${userId}/${conversationId}/${imageData.id}`,
              60 * 60,
            );

        if (imageSignedUrlError) {
          throw new Error(imageSignedUrlError.message);
        }

        imageInputs = [reformatSignedUrl(imageSignedUrl.signedUrl)];
      }
    } else {
      // No text provided, use the collected images directly for mesh generation
      if (allImages.length === 0) {
        throw new Error('No images or text provided for mesh generation');
      }

      const imageFiles = allImages.map(
        (image: string) => `${userId}/${conversationId}/${image}`,
      );
      const { data: imageSignedUrls, error: imageSignedUrlsError } =
        await supabaseClient.storage
          .from('images')
          .createSignedUrls(imageFiles, 60 * 60);

      if (imageSignedUrlsError) {
        throw new Error(imageSignedUrlsError.message);
      }

      // Filter out any errors and map to just get signedURL, swap out basename for supabase host
      imageInputs = imageSignedUrls
        .filter((image) => !image.error && image.signedUrl)
        .map((image) => reformatSignedUrl(image.signedUrl!));

      if (imageInputs.length === 0) {
        throw new Error('No valid images found for mesh generation');
      }
    }

    // Only validate imageInputs for non-ultra models
    // Ultra generates its own images in its specific block
    if (imageInputs.length === 0 && model !== 'ultra') {
      throw new Error('No valid images for 3D generation');
    }

    debugLog('=== CHECKING MODEL TYPE ===');
    debugLog('model value:', model);

    if (model === 'ultra') {
      debugLog('=== ENTERING ULTRA MODEL PATH (MESHY V7.1) ===');

      // Check if this is first generation or conversational edit by looking for COMPLETED meshes (not images)
      // This properly handles branching - a branch won't have completed meshes
      const { data: existingCompletedMeshes, error: meshesError } =
        await supabaseClient
          .from('meshes')
          .select('id')
          .eq('conversation_id', conversationId)
          .eq('user_id', userId)
          .eq('status', 'success');

      if (meshesError) {
        throw new Error(meshesError.message);
      }

      const isFirstGeneration =
        !existingCompletedMeshes || existingCompletedMeshes.length === 0;
      const hasUploadedImages = allImages.length > 0;
      const hasText = text && text.trim() !== '';

      debugLog(
        `Ultra generation type: First=${isFirstGeneration}, HasImages=${hasUploadedImages}, HasText=${hasText}`,
      );

      // Validate we have something to work with
      if (!hasText && !hasUploadedImages && isFirstGeneration) {
        throw new Error('No text or images provided for ultra generation');
      }

      // Create image record
      const { data: imageData, error: imageError } = await supabaseClient
        .from('images')
        .insert({
          user_id: userId,
          conversation_id: conversationId,
          status: 'pending',
          prompt: {
            ...(text && { text: text }),
            ...(allImages.length > 0 && { images: allImages }),
            ...(model && { model: model }),
          },
        })
        .select()
        .single();

      if (imageError) {
        throw new Error(imageError.message);
      }

      await supabaseClient
        .from('meshes')
        .update({
          images: [imageData.id],
        })
        .eq('id', meshId);

      // Use the shared INSTRUCTIONS_3D preamble (imported as instructions3D).

      // Build the prompt based on conversation stage.
      let ultraPrompt: string;
      let ultraSubStage: string;
      if (isFirstGeneration && !hasUploadedImages && hasText) {
        ultraPrompt = `${instructions3D} Generate: ${text}`;
        ultraSubStage = 'first_gen_text_only';
      } else if (isFirstGeneration && hasUploadedImages) {
        ultraPrompt = hasText
          ? `${instructions3D} Edit this image to: ${text}`
          : `${instructions3D} Enhance and optimize this image for 3D model generation`;
        ultraSubStage = 'first_gen_with_upload';
      } else {
        ultraPrompt = hasUploadedImages
          ? hasText
            ? `${instructions3D} Edit the provided image(s) to: ${text}`
            : `${instructions3D} Enhance and optimize the provided image(s) for 3D model generation`
          : hasText
            ? `${instructions3D} Edit/modify the previous generation: ${text}`
            : `${instructions3D} Enhance and optimize the previous generation`;
        ultraSubStage = 'conversational';
      }

      const { imageBytes, imageCallId, contentType } = await generateMeshImage(
        userId,
        conversationId,
        ultraPrompt,
        images ?? [],
        allImages,
        mesh,
        { meshModel: 'ultra', subStage: ultraSubStage },
      );

      // Upload the generated base image
      const { error: imageUploadError } = await supabaseClient.storage
        .from('images')
        .upload(`${userId}/${conversationId}/${imageData.id}`, imageBytes, {
          contentType,
        });

      if (imageUploadError) {
        throw new Error(imageUploadError.message);
      }

      await supabaseClient
        .from('images')
        .update({
          status: 'success',
          image_generation_call_id: imageCallId,
        })
        .eq('id', imageData.id);

      // Get signed URL for the base image to send to Meshy
      const { data: imageSignedUrl, error: imageSignedUrlError } =
        await supabaseClient.storage
          .from('images')
          .createSignedUrl(
            `${userId}/${conversationId}/${imageData.id}`,
            60 * 60,
          );

      if (imageSignedUrlError) {
        throw new Error(imageSignedUrlError.message);
      }

      const baseImageUrl = reformatSignedUrl(imageSignedUrl.signedUrl);

      // Configure Meshy parameters
      // Topology: default to triangle (Meshy standard), but respect quad if requested
      const meshyTopology = meshTopology === 'quads' ? 'quad' : 'triangle';

      // Polycount: default 30000, clamp between 200 and 300000 (Meshy v7.1 API limit)
      const safePolycount = polygonCount
        ? Math.max(200, Math.min(300000, polygonCount))
        : 30000;

      debugLog('Submitting to Meshy v7.1', {
        topology: meshyTopology,
        polycount: safePolycount,
      });

      const meshyInput = {
        image_url: baseImageUrl,
        topology: meshyTopology as 'quad' | 'triangle',
        target_polycount: safePolycount,
        symmetry_mode: 'auto' as const,
        should_remesh: true,
        should_texture: true,
        enable_pbr: true, // Max quality feature
      };

      const { request_id: requestId } = await fal.queue.submit(
        'meshy/v7.1/image-to-3d',
        {
          input: meshyInput,
          webhookUrl: `${appBaseUrl}/cadam/api/fal-webhook`,
        },
      );
      await recordFalJob(
        supabaseClient,
        requestId,
        { mesh_id: meshId },
        userId,
        conversationId,
        fileType,
      );

      debugLog('Successfully submitted to Meshy v7.1');

      // Create preview using the base image
      await createHunyuanPreview(
        baseImageUrl,
        'ultra meshy v7.1',
        userId,
        conversationId,
        meshId,
        appBaseUrl,
      );
    } else if (model === 'quality') {
      debugLog('=== ENTERING QUALITY MODEL PATH (SAM 3D) ===');

      if (imageInputs.length === 0) {
        throw new Error('No valid image found for quality mesh generation');
      }

      const imageUrl = imageInputs[0];

      // ========================================================================
      // SAM 3D PIPELINE WITH MOONDREAM3 CAPTIONING
      // Strategy:
      // 1. Pre-fetch Moondream3 long caption and genericize it
      // 2. Try simple prompt "all the 3d models in the scene" first
      // 3. If low score, fallback to genericized caption
      // 4. If still no mask, use full-image box prompt as last resort
      // ========================================================================

      // ---- Step 1: Caption image with Moondream3 (long only to save CPU) ----
      let longCaption: string | null = null;

      try {
        debugLog('Step 1: Captioning image with Moondream3 (long only)...');

        const longResult = await fal.subscribe(
          'fal-ai/moondream3-preview/caption',
          {
            input: { length: 'long', image_url: imageUrl },
          },
        );

        const longData = longResult.data;
        if (longData && typeof longData === 'object' && 'output' in longData) {
          longCaption =
            typeof longData.output === 'string' ? longData.output : null;
        }

        debugLog('Moondream3 caption:', longCaption?.substring(0, 100) + '...');

        // Genericize the caption - replace character names with visual descriptions
        if (longCaption) {
          const genericizePrompt = `Replace ALL character names, brand names, IP names, and proper nouns with generic visual descriptions. Keep sentence structure intact.

Rules:
- Replace ANY character name (Pikachu, Sonic, Mario, Dexter, SpongeBob, etc.) with visual descriptions
- "Pikachu" -> "yellow creature with pointed ears"
- "Sonic" -> "blue spiky creature"  
- "Dexter" -> "boy with glasses" or "humanoid figure"
- "SpongeBob" -> "yellow sponge creature"
- Remove references like "from Dexter's Laboratory" or "from Pokemon"
- Keep color, pose, action, and position descriptions
- Keep ALL non-name words exactly the same

Input: ${longCaption}

Output:`;

          try {
            const genericResult = await getGoogleGenAI().models.generateContent(
              {
                model: 'gemini-3.5-flash-lite',
                contents: [
                  { role: 'user', parts: [{ text: genericizePrompt }] },
                ],
              },
            );
            const genericText =
              genericResult.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
            if (genericText) {
              longCaption = genericText;
              debugLog(
                'Genericized caption:',
                longCaption.substring(0, 100) + '...',
              );
            }
          } catch (genError) {
            debugLog('Failed to genericize, using original:', genError);
          }
        }
      } catch (error) {
        debugLog('Error getting Moondream3 caption:', error);
      }

      // ---- Step 2: Try prompts with SAM-3/image ----
      let maskUrl: string | null = null;
      const MIN_MASK_SCORE = 0.25;

      // Helper to try a prompt with SAM-3/image
      const tryPrompt = async (name: string, prompt: string) => {
        try {
          debugLog(`Trying prompt "${name}":`, prompt);
          const result = await fal.subscribe('fal-ai/sam-3/image', {
            input: {
              image_url: imageUrl,
              prompt: prompt,
              apply_mask: false,
              include_scores: true,
            },
          });

          const data = result.data;
          if (!data || typeof data !== 'object') {
            return { name, score: 0, url: null };
          }

          const masks =
            'masks' in data && Array.isArray(data.masks) ? data.masks : [];
          const scores =
            'scores' in data && Array.isArray(data.scores) ? data.scores : [];

          const score = typeof scores[0] === 'number' ? scores[0] : 0;
          const firstMask = masks[0];
          const url =
            firstMask &&
            typeof firstMask === 'object' &&
            'url' in firstMask &&
            typeof firstMask.url === 'string'
              ? firstMask.url
              : null;

          debugLog(`Prompt "${name}" result:`, { score, hasMask: !!url });
          return { name, score, url };
        } catch (error) {
          debugLog(`Prompt "${name}" failed:`, error);
          return { name, score: 0, url: null };
        }
      };

      // Try "simple" first, fallback to long_caption
      debugLog('Step 2: Trying "simple" prompt first...');
      let result = await tryPrompt('simple', 'all the 3d models in the image');

      if (result.url && result.score >= MIN_MASK_SCORE) {
        maskUrl = result.url;
        debugLog('SUCCESS: Using "simple" mask, score:', result.score);
      } else if (longCaption) {
        debugLog(
          '"simple" failed or low score, trying long_caption fallback...',
        );
        result = await tryPrompt('long_caption', longCaption);

        if (result.url && result.score >= MIN_MASK_SCORE) {
          maskUrl = result.url;
          debugLog(
            'SUCCESS: Using "long_caption" fallback mask, score:',
            result.score,
          );
        }
      } else {
        debugLog(
          'WARNING: Simple prompt failed and no Moondream caption available for fallback',
        );
      }

      if (maskUrl) {
        debugLog('Selected mask URL:', maskUrl.substring(0, 50) + '...');
      } else {
        debugLog('No valid mask from prompts, will use box fallback');
      }

      // Build SAM-3D input
      interface Sam3dInput {
        image_url: string;
        mask_urls?: string[];
        box_prompts?: {
          x_min: number;
          y_min: number;
          x_max: number;
          y_max: number;
          object_id: number;
        }[];
      }
      const sam3dInput: Sam3dInput = { image_url: imageUrl };

      if (maskUrl) {
        sam3dInput.mask_urls = [maskUrl];
        debugLog('Using SAM-3/image mask for SAM 3D');
      } else {
        // Fallback: full-image box prompt (5% inset, assumes 1024x1024)
        // This guarantees segmentation when text prompts fail
        sam3dInput.box_prompts = [
          { x_min: 51, y_min: 51, x_max: 973, y_max: 973, object_id: 1 },
        ];
        debugLog('No mask found, using full-image box fallback');
      }

      debugLog('SAM 3D input:', JSON.stringify(sam3dInput, null, 2));

      const { request_id: requestId } = await fal.queue.submit(
        'fal-ai/sam-3/3d-objects',
        {
          input: sam3dInput,
          webhookUrl: `${appBaseUrl}/cadam/api/fal-webhook`,
        },
      );
      await recordFalJob(
        supabaseClient,
        requestId,
        { mesh_id: meshId },
        userId,
        conversationId,
        fileType,
      );

      debugLog('Successfully submitted to SAM 3D');

      // Create preview
      await createHunyuanPreview(
        imageUrl,
        'quality SAM 3D seed image',
        userId,
        conversationId,
        meshId,
        appBaseUrl,
      );
    } else {
      debugLog('=== ENTERING FAST MODEL PATH (TRIPO TEXTURELESS) ===');

      // Use the image generated in the earlier block
      if (imageInputs.length === 0) {
        throw new Error('No valid image found for textureless mesh generation');
      }

      // Submit to Tripo v2.5 with the generated image
      // NOTE: H3.1 (newer model) currently returns downstream_service_error on
      // textureless requests (Tripo-side 500). Reverted to v2.5 until fixed.
      const tripoInput = {
        image_url: imageInputs[0],
        texture: 'no' as const,
        orientation: 'default' as const,
        // Cap face count for textureless generations at 50k
        ...(polygonCount !== undefined
          ? { face_limit: Math.min(polygonCount, TEXTURELESS_MAX_POLYGONS) }
          : { face_limit: TEXTURELESS_MAX_POLYGONS }),
      };
      try {
        const { request_id: requestId } = await fal.queue.submit(
          'tripo3d/tripo/v2.5/image-to-3d',
          {
            input: tripoInput,
            webhookUrl: `${appBaseUrl}/cadam/api/fal-webhook`,
          },
        );
        await recordFalJob(
          supabaseClient,
          requestId,
          { mesh_id: meshId },
          userId,
          conversationId,
          fileType,
        );
        debugLog(
          'Successfully submitted to Tripo v2.5 textureless with conversational context',
        );
      } catch (submitError) {
        console.error('Tripo v2.5 submit failed:', {
          message:
            submitError instanceof Error
              ? submitError.message
              : String(submitError),
          status: optionalErrorField(submitError, 'status'),
          body: optionalErrorField(submitError, 'body'),
          input: tripoInput,
        });
        throw submitError;
      }

      // Create preview using the generated image
      await createHunyuanPreview(
        imageInputs[0],
        'textureless preview',
        userId,
        conversationId,
        meshId,
        appBaseUrl,
      );
    }
  } catch (error) {
    console.error('Mesh generation failed:', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      meshId,
      model,
      hasText: !!text,
      hasImages: !!(images && images.length > 0),
      imageInputsLength: imageInputs.length,
      appBaseUrl,
    });

    logApiError(error, {
      functionName: 'mesh',
      apiName: 'FAL AI',
      statusCode: 500,
      userId,
      conversationId,
      requestData: { meshId, model, meshTopology, polygonCount },
    });

    const { data: failed } = await supabaseClient
      .from('meshes')
      .update({ status: 'failure' })
      .eq('id', meshId)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();
    if (!failed) return;

    const channel = supabaseClient.channel(`mesh-updates-${userId}`, {
      config: { private: true },
    });
    await channel.send({
      type: 'broadcast',
      event: 'mesh-updated',
      payload: {
        kind: 'mesh',
        id: meshId,
        status: 'failure',
        conversation_id: conversationId,
      },
    });
  }
}

// Function that submits a mesh job to fal
async function submitPreviewJob(
  supabaseClient: SupabaseClient,
  text: string | undefined,
  images: string[] | undefined,
  mesh: string | undefined,
  userId: string,
  conversationId: string,
  meshId: string,
  appBaseUrl: string,
) {
  ensureFalConfig();

  let imageInputs: string[] = [];

  let previewId: string | null = null;

  try {
    const { data: previewData, error: previewError } = await supabaseClient
      .from('previews')
      .insert({
        user_id: userId,
        conversation_id: conversationId,
        mesh_id: meshId,
      })
      .select()
      .single();

    if (previewError) {
      throw new Error(previewError.message);
    }

    previewId = previewData.id;

    // Collect all available images from different sources
    let meshImages: string[] = [];

    // If mesh is provided, get images of that mesh
    if (mesh) {
      // Get the mesh data to check if it has images
      const { data: meshData, error: meshDataError } = await supabaseClient
        .from('meshes')
        .select('images')
        .eq('id', mesh)
        .eq('user_id', userId)
        .eq('conversation_id', conversationId)
        .single();

      if (meshDataError) {
        // If we can't fetch mesh data, just continue without mesh images
        console.warn(`Failed to fetch mesh data: ${meshDataError.message}`);
      } else {
        // If the mesh has images in the images column, use those
        if (
          meshData.images &&
          Array.isArray(meshData.images) &&
          meshData.images.length > 0
        ) {
          // Use the image IDs directly since generateImageWithResponses expects IDs
          meshImages = meshData.images;
        } else {
          // Otherwise, use the preview images from storage
          // Check if preview images exist in storage
          const { data: previewImageList, error: previewListError } =
            await supabaseClient.storage
              .from('images')
              .list(`${userId}/${conversationId}`, {
                search: `preview-${mesh}`,
              });

          if (previewListError) {
            // If we can't list preview images, just continue without them
            console.warn(
              `Failed to list preview images: ${previewListError.message}`,
            );
          } else if (previewImageList && previewImageList.length > 0) {
            // Just use the preview image filenames - generateImageWithResponses will handle the fallback
            meshImages = previewImageList.map((file) => file.name);
          }
        }
      }
    }

    // Combine all available images
    const allImages = [...(images || []), ...meshImages];
    assertImageReferences(allImages);

    const imageGuidance =
      'You are generating a fully textured and rendered 3D model. Output one centered 3D model or multiple centered objects, no text.  Plain white background (or an empty background which provides optimal contrast with the textures of the 3D model) , neutral lighting, and a soft shadow directly under the 3D model. Keep the entire object fully in-frame with 5–10% padding; no cropping. Make sure the description strongly impacts the form and shape of the 3D Model not just the surface texture';

    // If text exists, we generate an image from 4o then use that image to generate a mesh
    if (text && text.trim() !== '') {
      const newPrompt =
        allImages.length > 0
          ? `Edit the provided image(s) to: ${text} Style: ${imageGuidance}`
          : `Generate a new image: ${text} Style: ${imageGuidance}`;

      const imageBytes = await generateImageWithFalFlux(
        supabaseClient,
        userId,
        conversationId,
        newPrompt,
        allImages,
      );

      const imageId = crypto.randomUUID();

      const { error: imageUploadError } = await supabaseClient.storage
        .from('images')
        .upload(`${userId}/${conversationId}/${imageId}`, imageBytes, {
          contentType: 'image/png',
        });

      if (imageUploadError) {
        throw new Error(imageUploadError.message);
      }

      const { data: imageSignedUrl, error: imageSignedUrlError } =
        await supabaseClient.storage
          .from('images')
          .createSignedUrl(`${userId}/${conversationId}/${imageId}`, 60 * 60);

      if (imageSignedUrlError) {
        throw new Error(imageSignedUrlError.message);
      }

      imageInputs = [reformatSignedUrl(imageSignedUrl.signedUrl)];
    } else {
      // No text provided, use the collected images directly for mesh generation
      if (allImages.length === 0) {
        throw new Error('No images or text provided for mesh generation');
      }

      const imageFiles = allImages.map(
        (image: string) => `${userId}/${conversationId}/${image}`,
      );
      const { data: imageSignedUrls, error: imageSignedUrlsError } =
        await supabaseClient.storage
          .from('images')
          .createSignedUrls(imageFiles, 60 * 60);

      if (imageSignedUrlsError) {
        throw new Error(imageSignedUrlsError.message);
      }

      // Filter out any errors and map to just get signedURL, swap out basename for supabase host
      imageInputs = imageSignedUrls
        .filter((image) => !image.error && image.signedUrl)
        .map((image) => reformatSignedUrl(image.signedUrl!));

      if (imageInputs.length === 0) {
        throw new Error('No valid images found for mesh generation');
      }
    }

    if (imageInputs.length === 0) {
      throw new Error('No valid images for 3D generation');
    }

    const { request_id: requestId } = await fal.queue.submit(
      'fal-ai/hunyuan3d/v2/mini/turbo',
      {
        input: {
          input_image_url: imageInputs[0],
        },
        webhookUrl: `${appBaseUrl}/cadam/api/fal-webhook`,
      },
    );
    await recordFalJob(
      supabaseClient,
      requestId,
      { preview_id: previewData.id },
      userId,
      conversationId,
      'glb',
    );
  } catch (error) {
    logApiError(error, {
      functionName: 'mesh',
      apiName: 'FAL AI Preview',
      statusCode: 500,
      userId,
      conversationId,
      requestData: { previewId, meshId },
    });
    console.error(error);
    if (previewId) {
      await supabaseClient
        .from('previews')
        .update({ status: 'failure' })
        .eq('id', previewId)
        .eq('status', 'pending');
    }
  }
  // Don't need to send update to channel because it's not a mesh we care about
}

// Helper function to create GLB preview using Hunyuan3D Mini Turbo
async function createHunyuanPreview(
  imageUrl: string,
  description: string,
  userId: string,
  conversationId: string,
  meshId: string,
  appBaseUrl: string,
): Promise<void> {
  const supabaseClient = getSupabaseClient();
  ensureFalConfig();
  let previewId: string | undefined;
  try {
    const { data: previewData, error: previewError } = await supabaseClient
      .from('previews')
      .insert({
        user_id: userId,
        conversation_id: conversationId,
        mesh_id: meshId,
      })
      .select()
      .single();

    if (previewError) {
      debugLog(`Failed to create preview record: ${previewError.message}`);
      return;
    }

    if (previewData) {
      previewId = previewData.id;
      // Hunyuan3D Mini Turbo for fast preview generation
      const { request_id: requestId } = await fal.queue.submit(
        'fal-ai/hunyuan3d/v2/mini/turbo',
        {
          input: {
            input_image_url: imageUrl,
          },
          webhookUrl: `${appBaseUrl}/cadam/api/fal-webhook`,
        },
      );
      await recordFalJob(
        supabaseClient,
        requestId,
        { preview_id: previewData.id },
        userId,
        conversationId,
        'glb',
      );
      debugLog(`Successfully submitted ${description} to Hunyuan3D Mini Turbo`);
    }
  } catch (error) {
    if (previewId)
      await supabaseClient
        .from('previews')
        .update({ status: 'failure' })
        .eq('id', previewId)
        .eq('status', 'pending');
    debugLog(
      `Error creating Hunyuan preview: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
