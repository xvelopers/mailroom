import { SaxesParser } from 'saxes';
import type { Env } from '../env';
import { HttpError, isKey } from '../lib/util';

const svgNamespace = 'http://www.w3.org/2000/svg';
const xlinkNamespace = 'http://www.w3.org/1999/xlink';
const xmlnsNamespace = 'http://www.w3.org/2000/xmlns/';
const xmlNamespace = 'http://www.w3.org/XML/1998/namespace';
const staticElements = new Set([
  'svg', 'title', 'desc', 'defs', 'g', 'path', 'rect', 'circle', 'ellipse', 'line',
  'polyline', 'polygon', 'linearGradient', 'radialGradient', 'stop', 'solidColor', 'use',
]);
const staticAttributes = new Set([
  'width', 'height', 'viewBox', 'version', 'baseProfile', 'preserveAspectRatio', 'id',
  'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy',
  'd', 'points', 'pathLength', 'transform', 'fill', 'fill-rule', 'fill-opacity',
  'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'color', 'opacity',
  'gradientUnits', 'gradientTransform', 'spreadMethod', 'offset', 'stop-color',
  'stop-opacity', 'solid-color', 'solid-opacity', 'vector-effect',
]);
const assetFile = /^[a-f0-9]{64}\.svg$/;
const fragment = /^#[\w.:-]+$/;
const localPaint = /^url\(\s*#[\w.:-]+\s*\)$/i;
const maxLogoBytes = 32 * 1024;
const svgType = 'image/svg+xml';

function invalidLogo(message: string): never {
  throw new HttpError(400, message, 'invalid_sender_logo');
}

export function validateSenderLogoSvg(svg: string) {
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0;
  let inTitle = false;
  let title = '';

  parser.on('doctype', () => invalidLogo('The logo SVG cannot include a doctype.'));
  parser.on('processinginstruction', () => invalidLogo('The logo SVG cannot include processing instructions.'));
  parser.on('opentag', (tag) => {
    if (tag.uri !== svgNamespace || !staticElements.has(tag.local) || (depth > 0 && tag.local === 'svg')) {
      invalidLogo('Upload a static SVG Tiny P/S logo using vector shapes and gradients.');
    }

    if (depth === 0) {
      const { version, baseProfile, width, height, x, y } = tag.attributes;
      if (tag.local !== 'svg' || version?.value !== '1.2' || baseProfile?.value !== 'tiny-ps' || x || y) {
        invalidLogo('The SVG root must use version 1.2 and baseProfile tiny-ps, without x or y.');
      }
      const pixels = (value = '') => /^\d+(?:\.\d+)?(?:px)?$/.test(value) ? Number.parseFloat(value) : 0;
      const size = pixels(width?.value);
      if (!Number.isFinite(size) || size < 96 || size !== pixels(height?.value)) {
        invalidLogo('The logo must be square and at least 96 by 96 pixels.');
      }
    }

    for (const { local, uri, value } of Object.values(tag.attributes)) {
      if (uri === xmlnsNamespace && [svgNamespace, xlinkNamespace, xmlNamespace].includes(value)) continue;
      if (uri === xmlNamespace && ['lang', 'space'].includes(local)) continue;
      if (tag.local === 'use' && local === 'href' && (!uri || uri === xlinkNamespace) && fragment.test(value)) continue;
      if (uri || !staticAttributes.has(local) || value.includes('\\') || (/url\s*\(/i.test(value) && !localPaint.test(value))) {
        invalidLogo('The logo can only use static SVG attributes and local references.');
      }
    }

    depth++;
    inTitle = depth === 2 && tag.local === 'title';
  });
  parser.on('text', (text) => { if (inTitle) title += text; });
  parser.on('cdata', (text) => { if (inTitle) title += text; });
  parser.on('closetag', () => { inTitle = false; depth--; });
  try {
    parser.write(svg).close();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    invalidLogo('The logo must be a valid UTF-8 SVG document.');
  }
  if (!title.trim()) invalidLogo('The logo SVG must include a title.');
}

function objectKey(slug: string, file: string) {
  return 'projects/' + slug + '/sender-logos/' + file;
}

export async function uploadSenderLogo(env: Env, slug: string, upload: File) {
  if (!upload.size || upload.size > maxLogoBytes) invalidLogo('Upload an SVG file up to 32 KB.');
  const bytes = await upload.arrayBuffer();
  let svg: string;
  try {
    svg = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    invalidLogo('The logo must be a valid UTF-8 SVG document.');
  }
  validateSenderLogoSvg(svg);

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const file = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') + '.svg';
  await env.BRAND_ASSETS.put(objectKey(slug, file), bytes, { httpMetadata: { contentType: svgType } });
  return new URL('/sender-logos/' + encodeURIComponent(slug) + '/' + file, env.APP_URL).href;
}

export async function serveSenderLogo(env: Env, slug: string, file: string, head: boolean) {
  if (!isKey(slug) || !assetFile.test(file)) return new Response(null, { status: 404 });
  const key = objectKey(slug, file);
  const object = head ? await env.BRAND_ASSETS.head(key) : await env.BRAND_ASSETS.get(key);
  if (!object) return new Response(null, { status: 404 });
  return new Response('body' in object ? object.body as ReadableStream : null, {
    headers: {
      'Content-Type': svgType,
      'Content-Length': String(object.size),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      ETag: object.httpEtag,
    },
  });
}
