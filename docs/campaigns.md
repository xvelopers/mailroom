# Campaigns and segments

Use **Campaigns** for a one-time email to a reviewed audience. Use a sequence when an event should start a separate run for each person.

You can also [create and review drafts from your backend](campaign-api.md) or use the [campaign MCP tools](mcp.md#common-tasks).

## Try a draft with demo contacts

After [starting the local demo](../README.md), open **Fieldwork**. Hover, focus or tap an information icon for help with a field. Press Escape or tap outside to close it.

1. In **Templates → Welcome email**, choose **Duplicate variant**. Keep the language, name the copy `short`, change its subject and choose **Save variant**. The original stays available as `default`.
2. In **Segments → New segment**, name the segment “Trial accounts”. Set **Contact attribute** to `plan` and **Equals** to `trial`. Choose **Save and preview**. Two sample contacts match in a fresh demo.
3. Choose **Use in campaign**, select **Welcome email**, then **Continue**. Name the campaign, choose `short` for **Version B** and `workspace.created` for the conversion event.
4. Choose **Review recipients**. Check the two sample messages, version assignments and delivery estimate. Stop here for a dry run. The campaign stays in draft until you schedule it.

The preview uses a fictional contact named Alex. Other personal fields may be blank. **Show template variables** reveals the original text. **Send test** in the template editor delivers a real email using the saved version. Test addresses stay out of the contact list unless added separately.

## Choose an audience

Open **Campaigns → New campaign**, choose an updates template and click **Continue**. Choose **Audience source** before reviewing the draft.

| Source | Who is included |
| --- | --- |
| Mailroom contacts | All saved contacts or a saved segment, subject to delivery checks |
| Upload CSV | Only the addresses in a UTF-8 file with an `email` header, up to 1,000 recipients and 1 MiB |
| Connected application | Subscribers returned by your [authenticated audience endpoint](campaign-audiences.md), checked again before each batch |

For a one-time CSV, confirm that these people agreed to receive updates. Optional `locale`, `attributes` and extra columns such as `first_name` personalize this campaign. Mailroom ignores external IDs and excludes rows marked unsubscribed, suppressed or topic-only in the file. Duplicate addresses or invalid rows reject the entire upload.

Mailroom saves the reviewed addresses and personalization with the campaign. New addresses have a record for delivery history and unsubscribe links. They stay out of **All contacts**, exports, segments and automatic flows until added through a regular contact import, signup or app sync. An existing contact keeps their saved attributes and preferences. Importing the same address later preserves its opt-outs.

For both external sources, Mailroom still applies its own topic preferences and suppressions. A template with **Only explicit opt-ins** requires an existing subscription to that topic in Mailroom. For a general announcement, choose an updates template without a topic. Use templates without signed login links for people with no linked application user ID.

## Import contacts

Open **Segments → Import and export contacts**, or follow **Import / export** from Contacts. Upload a UTF-8 CSV with a header, up to 1,000 contacts and 1 MiB per file. Only import contacts who agreed to receive updates. The only required column is `email`.

```csv
email,locale,plan,first_name,unsubscribed_all
ana@example.test,en,free,Ana,0
lee@example.test,fr,team,Lee,1
```

The importer normalizes addresses, matches by email within the project and merges attributes. Optional `attributes` contains a JSON object. Other custom columns become string attributes. Blank locale fields leave the existing locale alone. Duplicate addresses, conflicting identities and malformed records reject the whole file.

An external ID can authorize signed sign-in links to your application. Only project managers can import `external_id`. Verify every ID and address pair against your application before importing. Editors can remove that column and import by email. Viewers can inspect segments and campaigns.

Exports include opt-out and suppression flags, even for blocked contacts. Importing `unsubscribed_all=1` or `suppressed=1` opts the contact out of updates. The `explicit_topics_only=1` flag limits a contact to topics they explicitly joined. A zero never removes an existing restriction. Import leaves topic subscriptions unchanged. The CSV does not transfer topic consent or create provider suppression records. Treat exported files as private.

## Save a segment

Choose **New segment**, name the audience and add filters. Each contact must match every selected condition.

- Locale uses the project default if a contact has none.
- Attribute equality compares one top-level field, such as `plan` equal to `free`.
- Choose a [declared event](api.md) that must have occurred or must be absent.
- Filter by recorded sends, opens, clicks or no recorded opens and clicks. An optional lookback period applies to both the event and activity filters. Untracked mail has no recorded opens or clicks.
- Topic membership uses the contact preference or the topic default and respects global opt-outs. A contact created by the embedded signup form always needs an explicit subscription to the selected topic.

**Save and preview** shows matching, eligible and excluded counts and up to 25 examples. Choose **Use in campaign** to carry the segment into a draft. Campaign review checks the template’s topic and consent rules again. You can export the full segment. Editing a saved segment changes future previews. Previously reviewed campaigns retain their original filters.

## Review and schedule

1. Prepare an **updates** template. Check its topic, sender, languages and test results. Authentication templates are excluded.
2. Select **New campaign**, choose a template and click **Continue**. Choose the audience and version A. For templates with a topic, the form defaults to **Only explicit opt-ins**. Choose **Include the topic default** only if you have permission to reach contacts covered by the default. Topic-only contacts always need an explicit subscription and never receive campaigns without a topic.
3. Optionally select a distinct version B for a random 50/50 split. A split needs at least two eligible contacts. You can also select a declared conversion event and opt into HTML tracking where appropriate.
4. Select **Review recipients**. Mailroom saves the chosen content, filters, audience and version assignments in a draft. The review shows the subject and text for each version, exclusions and paginated recipients. Sending the same form twice reopens the existing draft. For changes, cancel the draft and prepare a new one.
5. Confirm the review and choose a UTC start time. A blank start time queues the campaign for the next cron run. Repeated scheduling requests keep the original start time.

The minute cron rotates between due campaigns. It processes up to eight recipients per tick across all projects with at least one second between requests. Large campaigns take multiple ticks. Only the reviewed audience can receive the campaign. Immediately before delivery, the worker checks the address, current filters, topic preferences, opt-outs and global and project suppressions again. **Cancel campaign** stops pending sends. A message already in flight can still arrive.

## Read results

Use the recipient filters to investigate delivery decisions. **Excluded** shows contacts who did not qualify at review. **Skipped at send** shows people who were eligible at review but no longer qualified when the worker checked again.

The report compares sent, delivered, opened, clicked and converted counts by version. Rates use unique recipients divided by sends for that version. A goal event credits the most recent successful campaign for that contact and goal within seven days. Repeated events count once. Delivery depends on provider feedback, and image blocking or automated link scans can distort engagement. Mailroom does not choose a winning version automatically.

Each campaign claims a recipient before contacting the provider. A failed or interrupted delivery never triggers an automatic resend. A claim left in progress for 15 minutes becomes uncertain on the next cron run. Check delivery logs and provider activity before sending again.

Run `node scripts/test-campaigns.mjs` to exercise the dashboard and queue against temporary local D1 with mocked delivery.
