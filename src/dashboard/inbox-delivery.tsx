import { ArrowRight, Bell, Forward, Plus } from 'lucide-react';
import type { Mailbox, Product } from '../env';
import type { listForwards } from '../services/inboxForwarding';
import { DetailBlock } from './detail-layout';
import { ago } from './feedback';
import { inboxPath } from './inbox-views';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';

export function BrowserAlerts({ slug, publicKey }: { slug: string; publicKey?: string }) {
  return (
    <DetailBlock title="Browser notifications" icon={Bell}>
      <p className="text-sm leading-relaxed">Get an alert when new mail arrives, even with this tab closed. The sender, subject and message stay private.</p>
      {publicKey ? (
        <div className="space-y-3" data-inbox-push data-url={inboxPath(slug) + '/push'} data-key={publicKey}>
          <Button type="button" disabled data-push-toggle aria-describedby="push-status">
            <Bell aria-hidden="true" /><span data-push-label>Checking…</span>
          </Button>
          <p id="push-status" data-push-status role="status" className="text-xs leading-relaxed text-muted-foreground">Checking notification settings…</p>
          <p className="text-xs leading-relaxed text-muted-foreground">Alerts stop when you sign out or your session expires.</p>
        </div>
      ) : <Alert>Ask your administrator to configure Web Push for this installation.</Alert>}
    </DetailBlock>
  );
}

const deliveryStatus = {
  forwarded: 'Forwarded',
  failed: 'Failed. Check destination verification in Cloudflare.',
  skipped: 'Skipped to prevent a loop or because forwarding was unavailable.',
  pending: 'Awaiting confirmation',
  relay_upgrade: 'Upgrade the inbox relay to enable forwarding.',
};

export function ForwardingSettings({ product, mailboxes, rules, ready }: {
  product: Product; mailboxes: Mailbox[]; rules: Awaited<ReturnType<typeof listForwards>>; ready: boolean;
}) {
  const base = inboxPath(product.slug) + '/forwarding';
  return (
    <DetailBlock title="Automatic forwarding" icon={Forward}>
      <p className="text-sm leading-relaxed">Forward a copy of each new message, including attachments. The original stays in Mailroom. Spam is excluded.</p>
      {rules.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {rules.map((r) => (
            <li className="flex flex-wrap items-center gap-3 p-3" key={r.mailbox + ':' + r.destination}>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm wrap-anywhere">
                  <span>{r.mailbox}@{product.domain}</span>
                  <ArrowRight className="size-3.5 text-muted-foreground" aria-label="forwards to" />
                  <span className="font-medium">{r.destination}</span>
                </div>
                <p className={r.last_status === 'failed' || r.last_status === 'relay_upgrade' ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                  {r.last_status ? deliveryStatus[r.last_status] : 'Waiting for the first message'}
                  {r.last_at && <time dateTime={new Date(r.last_at).toISOString()}> · {ago(r.last_at)}</time>}
                </p>
              </div>
              <form action={base + '/remove'} method="post" data-confirm={`Stop forwarding mail from ${r.mailbox}@${product.domain} to ${r.destination}?`}>
                <input type="hidden" name="mailbox" value={r.mailbox} />
                <input type="hidden" name="destination" value={r.destination} />
                <Button type="submit" variant="outline" size="sm">Remove</Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      {!ready || !mailboxes.length ? (
        <p className="text-sm text-muted-foreground"><a className="underline underline-offset-4" href={inboxPath(product.slug)}>Finish inbox setup</a> and add an address to start forwarding.</p>
      ) : (
        <form action={base} method="post" className="grid gap-4 pt-1" data-confirm="Forward all new non-spam messages and attachments from this mailbox to the selected recipient?">
          <div className="grid gap-3 xl:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="forward-mailbox">From mailbox</FieldLabel>
              <NativeSelect id="forward-mailbox" name="mailbox" required>
                {mailboxes.map((m) => <option key={m.local_part} value={m.local_part}>{m.local_part}@{product.domain}</option>)}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="forward-destination">Forward to</FieldLabel>
              <Input type="email" name="destination" id="forward-destination" autoComplete="off" placeholder="you@example.com" required maxLength={254} />
            </Field>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">Verify the destination in Cloudflare Email Routing first. You can add up to five recipients per mailbox, one at a time.</p>
          <Button type="submit" className="justify-self-start"><Plus aria-hidden="true" /> Add forwarding address</Button>
        </form>
      )}
    </DetailBlock>
  );
}
