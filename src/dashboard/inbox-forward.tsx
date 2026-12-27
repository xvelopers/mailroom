import { ChevronDown, Forward } from 'lucide-react';
import { FORWARD_NOTE_LIMIT, type prepareForward } from '../services/inboxManualForward';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Checkbox } from './ui/checkbox';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

export function ForwardComposer({ action, target }: {
  action: string;
  target: NonNullable<Awaited<ReturnType<typeof prepareForward>>>;
}) {
  return (
    <Card className="p-0">
      <details className="group" id="forward">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl p-4 text-sm font-medium hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
          <Forward className="size-4 text-muted-foreground" aria-hidden="true" />
          Forward
          <ChevronDown className="ml-auto size-4 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
        </summary>
        {'token' in target ? (
          <form action={action} method="post" className="grid gap-4 border-t p-4">
            <input type="hidden" name="forward_token" value={target.token} />
            <Field>
              <FieldLabel htmlFor="forward-to">Forward to</FieldLabel>
              <Input type="email" name="forward_to" id="forward-to" placeholder="person@example.com" autoComplete="off" maxLength={254} required />
            </Field>
            <Field>
              <FieldLabel htmlFor="forward-note">Note (optional)</FieldLabel>
              <Textarea name="forward_note" id="forward-note" rows={3} maxLength={FORWARD_NOTE_LIMIT} />
            </Field>
            <div className="grid min-w-0 gap-2 text-sm">
              <p className="text-xs text-muted-foreground">Sending from {target.from}</p>
              <p className="font-medium wrap-anywhere">{target.subject}</p>
              <div className="max-h-48 overflow-auto rounded-lg bg-muted p-3 whitespace-pre-wrap wrap-anywhere" tabIndex={0}>{target.quote}</div>
              <p className="text-xs text-muted-foreground">Only the plain text shown here and your note will be sent. Attachments and images are omitted.</p>
            </div>
            <FieldLabel className="flex cursor-pointer items-start gap-3 [&>span:first-child]:mt-0.5">
              <Checkbox name="confirm_forward" value="1" required />
              <span>I checked the recipient and want to share this subject and message.</span>
            </FieldLabel>
            <Button className="justify-self-end" type="submit"><Forward aria-hidden="true" /> Forward message</Button>
          </form>
        ) : <Alert className="mx-4 mb-4">{target.error}</Alert>}
      </details>
    </Card>
  );
}
