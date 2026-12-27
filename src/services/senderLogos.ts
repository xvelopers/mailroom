import { STREAMS, type Env, type Product } from '../env';
import { pushRecords, type DnsRecord } from '../lib/cloudflare';
import { verifiedProjectZone, withCloudflareOperation } from './projectCloudflare';
import { readTxtRecords } from '../lib/dns';
import { HttpError } from '../lib/util';
import { senderDomain } from './products';
import { uploadSenderLogo } from './senderLogoAssets';

export type SenderLogo = { logo_url: string | null; certificate_url: string | null };

export function getSenderLogo(env: Env, productId: string) {
  return env.DB.prepare('SELECT logo_url, certificate_url FROM product_sender_logos WHERE product_id = ?')
    .bind(productId).first<SenderLogo>();
}

function publicAssetUrl(input: string, label: string) {
  const value = input.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, `${label} must be a public HTTPS URL`, 'invalid_sender_logo_url');
  }
  if (url.protocol !== 'https:' || url.username || url.password || /[\s#;"\\]/.test(value)) {
    throw new HttpError(400, `${label} must be a public HTTPS URL without credentials, a fragment or unescaped separators`, 'invalid_sender_logo_url');
  }
  return url.href;
}

export async function saveSenderLogo(env: Env, product: Product, input: { logoUrl: string; certificateUrl: string; upload?: File }) {
  const certificate = publicAssetUrl(input.certificateUrl, 'Certificate URL');
  const logo = input.upload
    ? await uploadSenderLogo(env, product.slug, input.upload)
    : publicAssetUrl(input.logoUrl, 'Logo URL');
  if (!logo && !certificate) {
    await env.DB.prepare('DELETE FROM product_sender_logos WHERE product_id = ?').bind(product.id).run();
    return;
  }
  await env.DB.prepare(`INSERT INTO product_sender_logos (product_id, logo_url, certificate_url) VALUES (?, ?, ?)
    ON CONFLICT(product_id) DO UPDATE SET logo_url = excluded.logo_url, certificate_url = excluded.certificate_url`)
    .bind(product.id, logo, certificate).run();
}

export function senderLogoRecords(product: Product, logo: SenderLogo | null) {
  if (!logo?.logo_url && !logo?.certificate_url) return [];
  const certificate = logo.certificate_url ? `; a=${logo.certificate_url}` : '';
  const value = `v=BIMI1; l=${logo.logo_url ?? ''}${certificate}`;
  return STREAMS.map((stream) => {
    const domain = senderDomain(product, stream);
    const record: DnsRecord = { type: 'TXT', name: `default._bimi.${domain}`, value, purpose: `BIMI for ${domain}` };
    return { domain, record };
  });
}

function bimiTags(value: string) {
  return value.split(';').map((part) => part.trim()).filter(Boolean).map((part) => part.replace(/\s*=\s*/, '=')).sort().join(';');
}

export async function checkSenderLogoRecords(records: ReturnType<typeof senderLogoRecords>) {
  return Promise.all(records.map(async ({ record }) => {
    const txt = await readTxtRecords(record.name);
    if (txt === null) return 'DNS check unavailable';
    const values = txt.filter((value) => /^\s*v\s*=\s*BIMI1(?:\s*;|\s*$)/i.test(value));
    if (values.length === 0) return 'No BIMI record found';
    if (values.length === 1 && bimiTags(values[0]) === bimiTags(record.value)) return 'Matches saved record';
    return 'Review existing DNS';
  }));
}

export async function publishSenderLogo(env: Env, product: Product) {
  const records = senderLogoRecords(product, await getSenderLogo(env, product.id));
  if (!records.length) throw new HttpError(400, 'Save a sender logo or certificate first.', 'sender_logo_missing');
  return withCloudflareOperation(env, product.id, async () => {
    const { token, zone } = (await verifiedProjectZone(env, product))!;
    const issues: string[] = [];
    for (const { domain, record } of records) {
      if (!record.name.endsWith(`.${zone.name}`)) {
        issues.push(`${domain}: Copy the TXT record to your DNS provider.`);
        continue;
      }
      const [result] = await pushRecords(token, zone.id, [{ ...record, createOnlyIfMissing: true }]);
      if (result.action === 'skipped') issues.push(`${domain}: Update the existing BIMI record in Cloudflare.`);
      if (result.action === 'error') issues.push(`${domain}: ${result.detail || 'Cloudflare could not publish the record.'}`);
    }
    if (issues.length) throw new HttpError(400, issues.join(' '), 'sender_logo_dns');
    return 'The saved BIMI records are in Cloudflare. Use Check DNS to verify them after propagation.';
  });
}
