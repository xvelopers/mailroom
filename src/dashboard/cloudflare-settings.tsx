import type { Product } from '../env';
import type { CloudflareZone } from '../lib/cloudflare';
import type { CloudflareStatus } from '../services/projectCloudflare';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardTitle } from './ui/card';
import { Field, FieldLabel } from './ui/field';
import { InfoTip } from './ui/info-tip';
import { FormSelect } from './form-select';

export function CloudflareSettings({ product, status, zones, oauth, error }: {
  product: Product;
  status: CloudflareStatus | null;
  zones: CloudflareZone[];
  oauth: boolean;
  error?: string;
}) {
  const action = `/p/${product.slug}/cloudflare`;
  const label = status?.status === 'connected' ? 'Connected'
    : status?.status === 'reconnect' ? 'Reconnect required'
    : status?.status === 'select_zone' ? 'Select a zone'
    : 'Disconnected';
  const connected = status && status.status !== 'disconnected';
  return (
    <Card className="space-y-3 scroll-mt-16" id="cloudflare">
      <CardTitle>Cloudflare</CardTitle>
      <dl className="kv">
        <dt className="flex items-center gap-1">
          Status
          <InfoTip label="Cloudflare connection" text="This checks Mailroom’s access to the project’s DNS zone. Verify sending domains and incoming mail separately. Disconnecting leaves existing DNS records and routing in place." />
        </dt>
        <dd className="flex flex-wrap items-center gap-1.5">
          <Badge variant={status?.status === 'connected' ? 'success' : connected ? 'warning' : 'secondary'}>{label}</Badge>
          {connected && status.credential_type === 'legacy' && <Badge>migrated</Badge>}
        </dd>
        <dt>Cloudflare account</dt>
        <dd>{status?.account_name || status?.account_id || '—'}</dd>
        <dt>Selected zone</dt>
        <dd>{status?.zone_name || '—'}</dd>
        <dt>Last verification</dt>
        <dd>{status?.verified_at ? new Date(status.verified_at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '—'}</dd>
      </dl>
      {error && <Alert className="border-destructive/20 bg-destructive/5 text-destructive">{error}</Alert>}
      {zones.length > 0 && (
        <form method="post" action={`${action}/zone`} className="space-y-2">
          <Field>
            <FieldLabel htmlFor="cloudflare-zone" helpLabel="Cloudflare zone" help="Choose the account managing this exact domain. Mailroom uses this zone to publish sending records and configure email routing when you enable the inbox.">
              Zone for {product.domain}
            </FieldLabel>
            <FormSelect id="cloudflare-zone" name="zone_id" defaultValue={status?.zone_id ?? ''} required>
              <option value="" disabled>Choose a zone</option>
              {zones.map((zone) => <option key={zone.id} value={zone.id}>{zone.name} · {zone.account.name}</option>)}
            </FormSelect>
          </Field>
          <Button type="submit" size="sm">{status?.zone_id ? 'Save or verify zone' : 'Save zone'}</Button>
        </form>
      )}
      {!oauth && <p className="text-xs text-muted-foreground">Ask your Mailroom administrator to configure Cloudflare OAuth.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {oauth && (
          <form method="post" action={`${action}/connect`}>
            <Button type="submit" size="sm">{connected ? 'Reconnect Cloudflare' : 'Connect Cloudflare account'}</Button>
          </form>
        )}
        {connected && (
          <form method="post" action={`${action}/disconnect`} data-confirm="Disconnect Cloudflare for this project? Existing mail routing will keep running.">
            <Button type="submit" size="sm" variant="outline">Disconnect</Button>
          </form>
        )}
      </div>
    </Card>
  );
}
