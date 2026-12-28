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
import { FormSelect } from './form-select';

export function BrowserAlerts({ slug, publicKey }: { slug: string; publicKey?: string }) {
  return (
    <DetailBlock title="Browser notifications" icon={Bell} help="Allow notifications on each device where you want alerts. Signing out or ending your session stops alerts on that device.">
      <p className="max-w-prose text-[13px] leading-5 text-muted-foreground">Get alerts for new mail even when this tab is closed. Alerts hide the sender, subject and message.</p>
      {publicKey ? (
        <div className="grid justify-items-start gap-2.5" data-inbox-push data-url={inboxPath(slug) + '/push'} data-key={publicKey}>
          <Button type="button" variant="outline" size="sm" disabled data-push-toggle aria-describedby="push-status">
            <Bell aria-hidden="true" /><span data-push-label>Checking…</span>
          </Button>
          <p id="push-status" data-push-status role="status" className="text-xs leading-5">Checking notification settings…</p>
          <p className="border-t pt-2.5 text-xs leading-5 text-muted-foreground">Alerts stop when you sign out or your session expires.</p>
        </div>
      ) : <Alert role="note" className="bg-background text-xs leading-5">Ask your administrator to set up Web Push to enable notifications.</Alert>}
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
    <DetailBlock title="Automatic forwarding" icon={Forward} help="Forwarding copies new mail from one inbox to an external address. The original stays in Mailroom.">
      <p className="max-w-prose text-[13px] leading-5 text-muted-foreground">Send a copy of new mail, including attachments, to a verified address. Mailroom keeps the original and skips spam.</p>
      {rules.length > 0 && (
        <ul aria-label="Forwarding addresses" className="divide-y border-y">
          {rules.map((r) => (
            <li className="flex flex-wrap items-center gap-3 py-3" key={r.mailbox + ':' + r.destination}>
              <div className="min-w-0 flex-1 basis-44 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-5 wrap-anywhere">
                  <span className="text-muted-foreground">{r.mailbox}@{product.domain}</span>
                  <ArrowRight className="size-3.5 text-muted-foreground" aria-label="forwards to" />
                  <span className="font-medium">{r.destination}</span>
                </div>
                <p className={r.last_status === 'failed' || r.last_status === 'relay_upgrade' ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                  {r.last_status === 'forwarded' && <span aria-hidden="true" className="mr-1.5 inline-block size-1.5 rounded-full bg-success align-middle" />}
                  {r.last_status ? deliveryStatus[r.last_status] : 'Waiting for the first message'}
                  {r.last_at && <time dateTime={new Date(r.last_at).toISOString()} title={new Date(r.last_at).toUTCString()}> · {ago(r.last_at)}</time>}
                </p>
              </div>
              <form action={base + '/remove'} method="post" data-confirm={`Stop forwarding mail from ${r.mailbox}@${product.domain} to ${r.destination}?`}>
                <input type="hidden" name="mailbox" value={r.mailbox} />
                <input type="hidden" name="destination" value={r.destination} />
                <Button type="submit" variant="outline" size="sm" aria-label={`Remove forwarding to ${r.destination} from ${r.mailbox}@${product.domain}`}>Remove</Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      {!ready || !mailboxes.length ? (
          <p className="text-sm text-muted-foreground"><a className="underline underline-offset-4" href={inboxPath(product.slug, { view: 'setup' })}>Finish inbox setup</a> and add an address to start forwarding.</p>
      ) : (
        <form action={base} method="post" className="grid gap-3 pt-1" data-confirm="Forward all new non-spam messages and attachments from this mailbox to the selected recipient?">
          <div className="detail-form-grid">
            <Field>
              <FieldLabel htmlFor="forward-mailbox" help="This rule applies to future messages for the selected address, including plus tags. Removing the rule stops new copies.">From mailbox</FieldLabel>
              <FormSelect id="forward-mailbox" name="mailbox" required>
                {mailboxes.map((m) => <option key={m.local_part} value={m.local_part}>{m.local_part}@{product.domain}</option>)}
              </FormSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="forward-destination" help="Use an external address verified in the receiving Cloudflare account. Mailroom blocks destinations on domains it manages to prevent forwarding loops.">Forward to</FieldLabel>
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
