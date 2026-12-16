import { Uint8ArrayReader, ZipReader, type FileEntry } from '@zip.js/zip.js';
import { Buffer } from 'node:buffer';

const MAX_MODEL_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 64;

export class InvalidFalOutput extends Error {}

export async function readBounded(
  source: Request | Response,
  limit: number,
  signal: AbortSignal,
) {
  if (Number(source.headers.get('content-length')) > limit || !source.body) {
    await source.body?.cancel();
    throw new InvalidFalOutput('Unexpected body size');
  }
  const reader = source.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        cancel();
        throw new InvalidFalOutput('Body exceeds limit');
      }
      if (value.length) chunks.push(value);
    }
    signal.throwIfAborted();
    return Buffer.concat(chunks, size);
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

const providerFile = (value: unknown) =>
  typeof value === 'object' && value !== null && 'url' in value
    ? value.url
    : undefined;

function outputUrl(payload: unknown, preferFbx: boolean): URL {
  if (!payload || typeof payload !== 'object')
    throw new InvalidFalOutput('Missing output');
  const files = payload as Record<string, unknown>;
  const formats = files.model_urls as Record<string, unknown> | undefined;
  const value =
    (preferFbx
      ? (providerFile(files.model_fbx) ?? providerFile(formats?.fbx))
      : undefined) ??
    providerFile(files.model_glb) ??
    providerFile(formats?.glb) ??
    providerFile(files.textured_glb) ??
    providerFile(files.output_glb) ??
    (typeof files.glb === 'string' ? files.glb : providerFile(files.glb)) ??
    providerFile(files.model_mesh) ??
    providerFile(files.base_model) ??
    providerFile(files.pbr_model) ??
    providerFile(files.model) ??
    providerFile(files.mesh);
  if (typeof value !== 'string' || !URL.canParse(value))
    throw new InvalidFalOutput('Missing model URL');
  const url = new URL(value);
  // FAL's media CDN serves the generated files. Never follow a redirect to another origin.
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !(url.hostname === 'fal.media' || url.hostname.endsWith('.fal.media'))
  ) {
    throw new InvalidFalOutput('Untrusted model URL');
  }
  return url;
}

async function extractGlb(bytes: Uint8Array, signal: AbortSignal) {
  const zip = new ZipReader(new Uint8ArrayReader(bytes), {
    useWebWorkers: false,
    checkSignature: true,
    signal,
  });
  try {
    let glb: FileEntry | undefined;
    let entries = 0;
    let declaredTotal = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      signal.throwIfAborted();
      declaredTotal += entry.uncompressedSize;
      if (
        ++entries > MAX_ZIP_ENTRIES ||
        !Number.isSafeInteger(declaredTotal) ||
        declaredTotal > 2 * MAX_MODEL_BYTES ||
        entry.uncompressedSize > MAX_MODEL_BYTES
      ) {
        throw new InvalidFalOutput('Archive exceeds limit');
      }
      if (!entry.directory && /\.glb$/i.test(entry.filename) && !glb)
        glb = entry;
    }
    if (!glb) throw new InvalidFalOutput('Missing archived model');
    // Never extract to disk. Only inflate the selected member and enforce actual output length.
    const result = Buffer.alloc(glb.uncompressedSize);
    let written = 0;
    await glb.getData(
      new WritableStream<Uint8Array>({
        write(chunk) {
          signal.throwIfAborted();
          if (written + chunk.length > result.length)
            throw new InvalidFalOutput('Invalid member size');
          result.set(chunk, written);
          written += chunk.length;
        },
      }),
    );
    if (written !== result.length)
      throw new InvalidFalOutput('Incomplete member');
    return result;
  } catch {
    throw new InvalidFalOutput('Invalid model archive');
  } finally {
    await zip.close();
  }
}

function validateGlb(bytes: Buffer) {
  const jsonLength = bytes.readUInt32LE(12);
  if (
    !jsonLength ||
    jsonLength > 8 * 1024 * 1024 ||
    jsonLength % 4 ||
    jsonLength > bytes.length - 20 ||
    bytes.readUInt32LE(16) !== 0x4e4f534a
  ) {
    throw new InvalidFalOutput('Invalid GLB JSON chunk');
  }
  try {
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
    if (gltf.asset?.version !== '2.0') throw new Error();
    // Generated models must be self-contained when opened by the viewer.
    for (const resources of [gltf.buffers ?? [], gltf.images ?? []]) {
      if (
        !Array.isArray(resources) ||
        resources.some(
          (item) =>
            item.uri !== undefined &&
            (typeof item.uri !== 'string' ||
              !/^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp|ktx2));base64,/i.test(
                item.uri,
              )),
        )
      ) {
        throw new Error();
      }
    }
    const binaryOffset = 20 + jsonLength;
    if (
      binaryOffset !== bytes.length &&
      (bytes.length - binaryOffset < 8 ||
        bytes.readUInt32LE(binaryOffset + 4) !== 0x004e4942 ||
        bytes.readUInt32LE(binaryOffset) !== bytes.length - binaryOffset - 8)
    )
      throw new Error();
  } catch {
    throw new InvalidFalOutput('Invalid or externally referenced GLB');
  }
}

export async function fetchFalModel(
  payload: unknown,
  preferredFormat: 'glb' | 'fbx',
) {
  const url = outputUrl(payload, preferredFormat === 'fbx');
  const signal = AbortSignal.timeout(45000);
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    credentials: 'omit',
  });
  if (!response.ok) {
    await response.body?.cancel();
    const { status } = response;
    if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
      throw new InvalidFalOutput('Provider model is unavailable');
    }
    throw new Error('Cannot fetch provider output');
  }
  let bytes = await readBounded(response, MAX_MODEL_BYTES, signal);
  if (bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50) {
    bytes = await extractGlb(bytes, signal);
  }
  if (
    bytes.length >= 20 &&
    bytes.readUInt32LE(0) === 0x46546c67 && // glTF
    bytes.readUInt32LE(4) === 2 &&
    bytes.readUInt32LE(8) === bytes.length
  ) {
    validateGlb(bytes);
    return {
      bytes,
      fileType: 'glb' as const,
      contentType: 'model/gltf-binary',
    };
  }
  if (
    preferredFormat === 'fbx' &&
    bytes.length > 27 &&
    bytes.readUInt32LE(23) >= 6400 &&
    bytes.subarray(0, 23).equals(Buffer.from('Kaydara FBX Binary  \0\x1a\0'))
  ) {
    return {
      bytes,
      fileType: 'fbx' as const,
      contentType: 'application/octet-stream',
    };
  }
  throw new InvalidFalOutput('Unexpected model format');
}
