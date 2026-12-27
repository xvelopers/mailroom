# Working in the inbox

Apply migration `0016_inbox_tools.sql` with the other [database migrations](deployment.md#upgrades). Configure [incoming mail and SES](deployment.md#inboxes-receiving-mail) first. A mailbox such as `help@example.com` needs an SES identity for that address or its root domain in the Worker's AWS region. Verifying only the auth and updates subdomains does not cover it.

## Write, save and send

Choose **Compose** and select an active receiving address, one recipient and a subject. For incoming mail, **Reply** uses the original receiving mailbox and one validated Reply-To or sender. Check the recipient before sending.

- Select text and use the formatting buttons for bold, italics, strikethrough or a bulleted list. **Rich text** shows a preview. Mailroom escapes pasted HTML and sends a plain-text alternative.
- **Saved replies & signatures** opens your personal library for this project. Save a name and text, then reopen the composer to insert it at the cursor. Reusing the same type and name replaces the entry.
- **Save draft** keeps the message text and addressing in **Drafts**. Saving is explicit. Save before navigating away, especially when adding notes or changing the folder. A reply draft opens in the original conversation. Drafts and saved text belong to the signed-in user. A setup-link session has its own temporary access to these items.
- Attach up to three files totaling 5 MB. Accepted extensions are `.txt`, `.csv`, `.pdf`, `.png`, `.jpg`, `.jpeg`, `.gif` and `.webp`. Files are submitted on send. Reattach them after reopening a draft. Sent copies keep filenames only.
- **Sent** lists new messages, replies and manual forwards accepted by SES. Acceptance does not guarantee delivery. Manual forward contents are omitted. Automatic forwards remain visible under **Notifications & forwarding**.

Mailroom checks suppression and reserves a single send per form. A new reply or incoming email in the same conversation invalidates an older reply form. Review the conversation before trying again. If SES does not confirm a send, ask an administrator to check the delivery log before sending another copy.

## Work with the team

Open **Team & labels** in the message reader. Assign a message to an administrator or support member, add labels or leave internal notes. Notes stay in the dashboard and are excluded from replies, forwards and AI requests. Inbox read status, stars, labels, assignments, snoozes and notes are shared. **Assigned to me** filters by the signed-in account.

**Snooze** removes a message from Inbox until the chosen interval expires. Find it in **Snoozed** to change the interval or bring it back early. **Trash** is reversible. Restoring a trashed message preserves its prior folder, including Spam. Trash does not permanently erase messages.

## Find a message

Search within a folder or address by sender, recipient for outgoing mail, subject or body text. Use **Older** and **Newer** to navigate pages of 50. Search covers up to 64,000 characters of incoming text, excluding attachments. Mailroom stores a searchable text copy in private D1. Original mail remains in private R2. Treat both stores and their backups as sensitive.

Mail received after the migration is indexed on arrival. For existing mail, open **Inbox settings → Search older messages → Index next batch**. Repeat until there are no remaining messages. Each batch processes up to ten originals.

## Optional AI suggestions

AI suggestions are off by default. To enable them, set `ENABLE_WORKERS_AI=1` in the deployment environment or `.env.deploy`, then follow the [deployment guide](deployment.md#upgrades). This adds a Workers AI binding called `AI` and needs no additional API key. Review your Cloudflare account's usage costs and privacy requirements before enabling this feature.

**Suggest a reply** sends up to 6,000 characters of the selected email's text to Workers AI. This can include personal information and quoted messages. Mailroom excludes attachments, internal notes and other conversations. Read the result and choose **Insert suggestion** or **Dismiss**. Edit and verify any claims, select the recipient carefully and use **Send reply** yourself. The model cannot send mail or run tools.

## Local verification

Run `node scripts/test-inbox-tools.mjs`. The test uses disposable local D1 and R2, generated messages and simulated responses from SES and Workers AI.
