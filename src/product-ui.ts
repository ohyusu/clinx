import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { version } from './version.js';

export const productPolicy =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function productHtml(
  locale: 'en' | 'zh-CN' = 'zh-CN',
  mode: 'local' | 'team' = 'local',
): string {
  return `<!doctype html><html lang="${locale}" data-mode="${mode}" data-theme="dark" data-version="${version.replace(/[^0-9A-Za-z.+-]/g, '')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark light"><title>clinx</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'%3E%3Crect width='40' height='40' rx='12' fill='%237866ed'/%3E%3Cpath d='M27 13H17a7 7 0 0 0 0 14h10' fill='none' stroke='white' stroke-width='4' stroke-linecap='round'/%3E%3C/svg%3E"><link rel="stylesheet" href="/product-assets/style.css"><script type="module" src="/product-assets/app.js"></script></head><body><a class="skip-link" href="#main">跳到内容</a><div id="app"><div class="initial-loading" role="status">正在打开 clinx…</div></div><div id="notifications" aria-live="polite"></div><noscript>请启用 JavaScript 以使用 clinx。</noscript></body></html>`;
}

const assets = new Set([
  'app.js',
  'home.js',
  'acceptance.js',
  'delivery-plan.js',
  'scenario-editor.js',
  'ui.js',
  'reader.js',
  'business-source.js',
  'resource-learning.js',
  'team-resource-contributions.js',
  'resource-adoption.js',
  'team-scope.js',
  'candidate-comparison.js',
  'work.js',
  'work-list.js',
  'catalog.js',
  'project-context.js',
  'project-settings.js',
  'team-settings.js',
  'member-access.js',
  'team-work-context.js',
  'team.js',
  'settings.js',
  'execution.js',
  'collaboration.js',
  'sharing.js',
  'style.css',
]);
export async function serveProductAsset(
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const path = pathname.split('?')[0]!;
  if (!path.startsWith('/product-assets/')) return false;
  const filename = path.slice('/product-assets/'.length);
  if (!assets.has(filename)) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Asset not found');
    return true;
  }
  try {
    const bytes = await readFile(new URL(`./product/${filename}`, import.meta.url));
    response.setHeader('content-security-policy', productPolicy);
    response.writeHead(200, {
      'content-type': filename.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : 'text/javascript; charset=utf-8',
      'content-length': bytes.length,
    });
    response.end(bytes);
  } catch {
    response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Product assets are unavailable. Rebuild or reinstall clinx.');
  }
  return true;
}
