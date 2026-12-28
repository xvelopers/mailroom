import { Bold, Italic, List, Send, Sparkles, Strikethrough, Trash2 } from 'lucide-react';
import { BODY_LIMIT, type Draft, type Sent } from '../services/inboxCompose';
import type { Snippet } from '../services/inboxTools';
import { formattedMail } from '../services/inboxFormat';
import { StatusPill } from './feedback';
import { inboxPath, messagePath } from './inbox-views';
import { Alert } from './ui/alert';
import { Button, buttonVariants } from './ui/button';
import { Field, FieldLabel } from './ui/field';
import { InfoTip } from './ui/info-tip';
import { Input } from './ui/input';
import { FormSelect } from './form-select';
import { Checkbox } from './ui/checkbox';
import { Textarea } from './ui/textarea';

export type EditorData = {
  slug: string;
  draft: Draft | null;
  snippets: Snippet[];
  suggest?: string;
};

export function MessageEditor({ editor, reply }: { editor: EditorData; reply?: boolean }) {
  const { draft, snippets, slug, suggest } = editor;
  const id = reply ? 'reply-body' : 'compose-body';
  return (
    <div data-inbox-editor className="space-y-3">
      <input type="hidden" name="draft" value={draft?.id || ''} />
      <input type="hidden" name="revision" value={draft?.updated_at ?? 0} />
      <Field>
        <FieldLabel htmlFor={id}>{reply ? 'Your reply' : 'Message'}</FieldLabel>
        <div className="flex flex-wrap items-center gap-1">
          {([['Bold', '**', Bold], ['Italic', '_', Italic], ['Strikethrough', '~~', Strikethrough], ['Bullet list', '- ', List]] as const).map(([label, mark, Icon]) =>
            <Button type="button" size="icon-sm" variant="ghost" key={label} data-format={mark} aria-label={label} title={label}><Icon /></Button>
          )}
          <label className="ml-1 inline-flex items-center gap-2 text-xs">
            <Checkbox name="rich" value="1" defaultChecked={!!draft?.rich} /> Rich text
          </label>
          <InfoTip label="Rich text" text="Select text and choose a formatting button. Check the preview before sending. With rich text off, the recipient sees the formatting marks as typed." />
          {snippets.length > 0 && <FormSelect className="max-w-48" aria-label="Insert saved text" data-insert>
            <option value="">Insert saved text</option>
            {snippets.map(item => <option key={item.id} data-kind={item.kind} value={item.body}>{item.kind === 'signature' ? 'Signature · ' : ''}{item.name}</option>)}
          </FormSelect>}
          <a className={buttonVariants({ variant: 'link', size: 'sm' })} target="_blank" rel="noopener" href={inboxPath(slug) + '/snippets'}>
            Saved replies &amp; signatures
          </a>
        </div>
        <Textarea name="body" id={id} required maxLength={BODY_LIMIT} rows={reply ? 6 : 12}
          className="p-3 dark:bg-background" placeholder={reply ? 'Write a reply…' : 'Write your message…'} defaultValue={draft?.body} />
        <div data-rich-preview hidden={!draft?.rich} className="space-y-2 border-l-2 px-3 py-1 text-sm">
          <p className="text-xs text-muted-foreground">Formatted preview</p>
          <div data-preview-content dangerouslySetInnerHTML={{ __html: formattedMail(draft?.body ?? '') }} />
        </div>
      </Field>
      {suggest && <div className="space-y-2 rounded-md border p-3">
        <p className="text-xs leading-relaxed text-muted-foreground">This shares up to 6,000 characters of the email with Cloudflare Workers AI. Review the suggestion before inserting it.</p>
        <Button type="button" size="sm" variant="outline" data-suggest={suggest}><Sparkles /> Suggest a reply</Button>
        <p data-ai-output aria-live="polite" className="text-sm whitespace-pre-wrap wrap-anywhere" />
        <div data-ai-actions hidden>
          <Button type="button" size="sm" data-use-suggestion>Insert suggestion</Button>
          <Button type="button" size="sm" variant="ghost" data-dismiss-suggestion>Dismiss</Button>
        </div>
      </div>}
      <Field>
        <FieldLabel htmlFor={id + '-files'} help="Files upload when you send. Drafts omit attachments and the sent copy lists only their filenames.">Attachments</FieldLabel>
        <Input id={id + '-files'} type="file" name="attachments" multiple accept=".txt,.csv,.pdf,.png,.gif,.jpg,.jpeg,.webp" />
        <p className="text-xs text-muted-foreground">Up to three PDFs, images, text or CSV files, 5 MB total. Reattach files when reopening a draft.</p>
      </Field>
      <p data-editor-error role="alert" hidden className="text-sm text-destructive" />
    </div>
  );
}

export function SubmitMessage({ reply, disabled }: { reply?: boolean; disabled: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit" variant="outline" name="intent" value="draft" formNoValidate>Save draft</Button>
      <Button type="submit" name="intent" value="send" disabled={disabled}><Send /> {reply ? 'Send reply' : 'Send message'}</Button>
    </div>
  );
}

export function DiscardDraft({ slug, draft }: { slug: string; draft: Draft }) {
  return (
    <form method="post" action={inboxPath(slug) + '/drafts/' + draft.id + '/delete'}>
      <input type="hidden" name="revision" value={draft.updated_at} />
      <Button type="submit" size="sm" variant="ghost"><Trash2 /> Discard draft</Button>
    </form>
  );
}

export function Compose({ editor, token, addresses, ready, region, support }: {
  editor: EditorData; token: string; addresses: string[]; ready: boolean; region: string; support: boolean;
}) {
  const { draft, slug } = editor;
  return (
    <article className="mail-message">
      <h1 className="page-heading">{draft ? 'Edit draft' : 'New message'}</h1>
      {!addresses.length ? <Alert>Ask an administrator to add a receiving address.{!support &&
        <a className="ml-1 underline" href={inboxPath(slug, { view: 'setup' })}>Open inbox settings</a>}</Alert> : (
        <form method="post" encType="multipart/form-data" action={inboxPath(slug) + '/compose'} className="space-y-4">
          <input type="hidden" name="compose_token" value={token} />
          <Field><FieldLabel htmlFor="compose-from" help="Choose the project mailbox recipients will see as the sender. Their replies return to this address.">From</FieldLabel>
            <FormSelect id="compose-from" name="from" required defaultValue={draft?.from_email ?? addresses[0]}>
              {draft && !addresses.includes(draft.from_email) && <option value="">Choose a new sender</option>}
              {addresses.map(address => <option key={address} value={address}>{address}</option>)}
            </FormSelect>
          </Field>
          <Field><FieldLabel htmlFor="compose-to">To</FieldLabel>
            <Input required type="email" name="to" id="compose-to" maxLength={254} defaultValue={draft?.to_email} placeholder="recipient@example.com" />
          </Field>
          <Field><FieldLabel htmlFor="compose-subject">Subject</FieldLabel>
            <Input required name="subject" id="compose-subject" maxLength={200} defaultValue={draft?.subject} />
          </Field>
          <MessageEditor editor={editor} />
          <p className="text-xs text-muted-foreground">{ready ? 'Verify this address or its domain in Amazon SES (' + region + ') before sending.' : 'Configure Amazon SES credentials to send mail.'}</p>
          <SubmitMessage disabled={!ready} />
        </form>
      )}
      {draft && <DiscardDraft slug={slug} draft={draft} />}
    </article>
  );
}

export function SentReader({ sent, slug }: { sent: Sent; slug: string }) {
  const files: string[] = JSON.parse(sent.files || '[]');
  return (
    <article className="mail-message">
      <h1 className="page-heading wrap-anywhere">{sent.subject}</h1>
      <div className="space-y-1 text-sm wrap-anywhere">
        <p>From {sent.from_email}</p><p>To {sent.to_email}</p>
        <p className="text-xs text-muted-foreground">{new Date(sent.created_at).toUTCString()}</p>
        <StatusPill status={sent.status} />
      </div>
      {sent.body ? sent.rich ? <div dangerouslySetInnerHTML={{ __html: formattedMail(sent.body) }} />
        : <p className="whitespace-pre-wrap wrap-anywhere">{sent.body}</p>
        : <p className="text-muted-foreground">Forwarded content isn’t retained.</p>}
      {!!files.length && <p className="text-xs text-muted-foreground wrap-anywhere">Attachments sent · {files.join(', ')}</p>}
      {sent.inbound_id && <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={messagePath(slug, sent.inbound_id)}>Open conversation</a>}
    </article>
  );
}

export function SavedText({ slug, items }: { slug: string; items: Snippet[] }) {
  const action = inboxPath(slug) + '/snippets';
  return (
    <div className="space-y-5">
      <form method="post" action={action} className="space-y-3">
        <p className="text-sm text-muted-foreground">Private to your account in this project. Save with the same type and name to replace an entry.</p>
        <Field><FieldLabel htmlFor="text-kind" help="A saved reply inserts reusable text at the cursor. A signature adds a blank line after the preceding text. Choose either from Insert saved text while composing.">Type</FieldLabel>
          <FormSelect name="kind" id="text-kind"><option value="reply">Saved reply</option><option value="signature">Signature</option></FormSelect>
        </Field>
        <Field><FieldLabel htmlFor="text-name">Name</FieldLabel><Input name="name" id="text-name" required maxLength={64} /></Field>
        <Field><FieldLabel htmlFor="text-body">Text</FieldLabel><Textarea name="body" id="text-body" required maxLength={4000} rows={5} /></Field>
        <Button type="submit">Save text</Button>
      </form>
      {items.map(item => (
        <div key={item.id} className="space-y-2 border-t pt-4">
          <h3 className="font-medium wrap-anywhere">{item.name} · {item.kind === 'reply' ? 'Saved reply' : 'Signature'}</h3>
          <p className="text-sm whitespace-pre-wrap wrap-anywhere">{item.body}</p>
          <form action={action} method="post"><Button type="submit" variant="outline" size="sm" name="remove" value={item.id}>Remove</Button></form>
        </div>
      ))}
    </div>
  );
}
