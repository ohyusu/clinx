import {
  getProductTeamArtifactReceipt,
  readProductTeamArtifact,
  uploadProductTeamArtifact,
} from './product-team-artifacts.js';
import { TeamStoreError } from './team-store.js';

export interface ProductTeamArtifactRouteInput {
  root: string;
  credential: string;
  method: string;
  pathname: string;
  body?: Buffer;
  fileName?: string;
  mediaType?: string;
}
export interface ProductTeamArtifactRouteResult {
  status: number;
  body: unknown | Buffer;
  headers?: Record<string, string>;
}
const prefix = '/api/product/artifacts';
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
function encodedFileName(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase(),
  );
}
export async function handleProductTeamArtifactRequest(
  input: ProductTeamArtifactRouteInput,
): Promise<ProductTeamArtifactRouteResult | null> {
  if (input.pathname !== prefix && !input.pathname.startsWith(prefix + '/')) return null;
  const receipt = new RegExp('^' + prefix + '/requests/(' + uuid + ')$').exec(input.pathname);
  if (receipt?.[1] && input.method === 'GET')
    return {
      status: 200,
      body: await getProductTeamArtifactReceipt(input.root, input.credential, receipt[1]),
    };
  const artifact = new RegExp('^' + prefix + '/(' + uuid + ')(/content)?$').exec(input.pathname);
  if (!artifact?.[1])
    throw new TeamStoreError(404, 'not_found', 'Unknown shared artifact endpoint.');
  if (input.method === 'POST' && !artifact[2]) {
    if (!input.body || typeof input.fileName !== 'string')
      throw new TeamStoreError(
        400,
        'invalid_request',
        'Upload file bytes with an encoded X-Clinx-File-Name.',
      );
    let name: string;
    try {
      name = decodeURIComponent(input.fileName);
    } catch {
      throw new TeamStoreError(
        400,
        'invalid_request',
        'The uploaded file name is not valid UTF-8 URL encoding.',
      );
    }
    const result = await uploadProductTeamArtifact(input.root, input.credential, {
      requestId: artifact[1],
      name,
      mediaType: input.mediaType || 'application/octet-stream',
      bytes: input.body,
    });
    return { status: result.replayed ? 200 : 201, body: result };
  }
  if (input.method === 'GET') {
    const result = await readProductTeamArtifact(input.root, input.credential, artifact[1]);
    if (!artifact[2]) return { status: 200, body: { artifact: result.artifact } };
    return {
      status: 200,
      body: result.bytes,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(result.bytes.length),
        'Content-Disposition':
          'attachment; filename="artifact"; filename*=UTF-8\'\'' +
          encodedFileName(result.artifact.name),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Clinx-SHA256': result.artifact.sha256,
      },
    };
  }
  throw new TeamStoreError(
    405,
    'method_not_allowed',
    'The artifact endpoint does not support this method.',
  );
}
