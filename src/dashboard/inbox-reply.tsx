import { Reply } from 'lucide-react';
import type { InboxReply, prepareReply } from '../services/inboxReplies';
import { formattedMail } from '../services/inboxFormat';
import { ago, StatusPill } from './feedback';
import { MailComposer } from './inbox-views';
import { Alert } from './ui/alert';
import { DiscardDraft, MessageEditor, SubmitMessage, type EditorData } from './inbox-editor';

export function ReplyComposer({ action, target, region, sender, editor }: {
  editor: EditorData;
  action: string;
  target: Awaited<ReturnType<typeof prepareReply>>;
  region: string;
  sender: string;
}) {
  return (
    <MailComposer id="reply" open={!!editor.draft}>
      {!('token' in target) ? <Alert>{target.error}</Alert> : (
        <form method="post" action={action} encType="multipart/form-data" className="space-y-4">
          {target.token
            ? <input type="hidden" name="reply_token" value={target.token} />
            : <Alert>Configure Amazon SES credentials to enable replies.</Alert>}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-[13px] leading-5">
            <dt className="text-muted-foreground">From</dt><dd className="wrap-anywhere">{target.from}</dd>
            <dt className="text-muted-foreground">To</dt><dd className="font-medium wrap-anywhere">{target.to}</dd>
            <dt className="text-muted-foreground">Subject</dt><dd className="wrap-anywhere">{target.subject}</dd>
          </dl>
          {target.to !== sender && <Alert>Check the recipient. This message uses a different Reply-To address.</Alert>}
          <MessageEditor editor={editor} reply />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-44 flex-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
              Verify {target.from} in Amazon SES ({region}) before sending. The auth and updates subdomains don’t cover this mailbox.
            </p>
            <SubmitMessage reply disabled={!target.token} />
          </div>
        </form>
      )}
      {editor.draft && <DiscardDraft slug={editor.slug} draft={editor.draft} />}
    </MailComposer>
  );
}

export function ReplyEntry({ reply }: { reply: InboxReply }) {
  const files: string[] = JSON.parse(reply.files || '[]');
  return (
    <li id={reply.id} className="space-y-2 py-3.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <Reply aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <strong className="font-medium wrap-anywhere">{reply.from_email}</strong>
        <span className="wrap-anywhere text-muted-foreground">to {reply.to_email}</span>
        <StatusPill status={reply.status} />
        <time dateTime={new Date(reply.created_at).toISOString()} title={new Date(reply.created_at).toUTCString()} className="ml-auto whitespace-nowrap text-muted-foreground">{ago(reply.created_at)}</time>
      </div>
      {reply.rich ? <div className="text-sm leading-relaxed" dangerouslySetInnerHTML={{ __html: formattedMail(reply.body) }} />
        : <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">{reply.body}</p>}
      {!!files.length && <p className="text-xs text-muted-foreground wrap-anywhere">Attachments · {files.join(', ')}</p>}
      {reply.error && <Alert>{reply.error}</Alert>}
      {reply.status === 'suppressed' && <Alert>The address is on the suppression list. This reply was not sent.</Alert>}
    </li>
  );
}
