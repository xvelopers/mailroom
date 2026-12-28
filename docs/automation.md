# Flows

Open **Flows** in a project. Name your flow and choose a blank canvas, a welcome email, a two-day follow-up or a reminder for a missing event. New dashboard flows start paused. Select an updates template for each email. Topic preferences and suppression rules still apply.

## Choose a trigger

You can start without declaring an event. When creating a flow, choose **Start when**. To change it later, select the **Start flow** node and edit **Trigger settings** in the sidebar.

| Trigger | Who enters |
| --- | --- |
| Contact created or updated | New contacts, including imports, or existing contacts when their email, external ID, language or attributes change |
| Joins or leaves a segment | Contacts whose membership changes after activation. Existing members form the baseline. Editing segment filters can change membership. |
| Subscribes to a topic | Contacts explicitly subscribed for the first time or after opting out. Default preferences do not count. |
| Custom event | Contacts for whom your app reports the event. Choose an existing event or **+ Declare new event** here. Declaring the event registers its name. Your app still needs to send it. |
| Email opened or link clicked | The first recorded open or click per tracked message using the chosen updates template. Messages from the same flow are excluded. Mail clients can block tracking or generate automatic opens and clicks. |
| Scheduled date | Contacts in the chosen segment at the first scan on or after the UTC start time. Activate before the start time. This runs once. |
| Manual enrollment | After activation, enter an existing contact’s email in **Enroll a contact**. |

The scheduler checks up to 12 due segment and date triggers per minute, oldest check first. Changes that reverse between scans may be missed. Pausing and reactivating a segment flow resets its baseline. Built-in triggers provide empty event properties. Use contact attributes in their conditions.

## Edit and test

Click the flow name in the breadcrumb to rename it. Press Escape to restore the saved name. **Save flow** saves the name, settings and steps together. The flow key and API URL stay the same. Settings stay beside the canvas on wide screens and below it on phones. Select a node to see its settings. Select **End** to change what happens after a run finishes. Select the back arrow or click the empty canvas for **Flow settings**, including stop events, goals and repeat rules. Open **Activity** to review recent enrollments and conversions.

1. Click **+** to insert an email, **If / else** decision or **Wait for event** step. Each decision has two paths that rejoin at the next step below it. An empty path continues immediately.
2. Select a step to edit it. Choose **Apply changes** or **Cancel** before switching to another step. Drag its grip to another **+** to move the step with its branches. Use **Fit** for an overview or zoom in to work on a branch. Duplicate, undo and redo work on unsaved step changes.
3. Choose **Test** and supply fictional contact attributes and event properties as JSON objects. Enter event names to simulate successful waits. The preview runs in the browser without enrollment, delivery or eligibility checks.
4. Choose **Save flow**, review repeat and stop rules and activate when ready. Changes saved on an active flow can affect runs in progress. Step conversions count runs that reached that step and met the current goal. The same conversion may appear at several steps.

## Upgrading and API compatibility

Apply migration `0019_flow_triggers.sql` before using the new Worker. Run `npm run db:migrate:local` for local development. The dashboard keeps existing `/sequences` links and the API keeps its sequence endpoints. The `trigger_event` field accepts declared event names or a reserved built-in value such as `@created`, `@updated`, `@manual`, `@topic:<key>`, `@opened:<template-key>`, `@clicked:<template-key>`, `@join:<segment-id>`, `@leave:<segment-id>` or `@date:<segment-id>:<unix-ms>`. Do not send these reserved values as analytics events.

## Example

Suppose a customer starts a trial. Customers on the enterprise plan get a personal welcome. Other customers have two days to connect an account. Those who connect receive a next step, while the others receive a reminder. Everyone who stays enrolled receives a follow-up three days after their path ends.

Declare `trial.started`, `account.connected`, and `trial.upgraded` first. Create the four updates templates named below. Send this body to `PUT /v1/sequences/trial` using [project authentication](api.md).

```json
{
  "trigger_event": "trial.started",
  "goal_event": "trial.upgraded",
  "exit_events": ["trial.upgraded"],
  "status": "paused",
  "steps": [
    {
      "condition": { "source": "contact", "field": "plan", "operator": "equals", "value": "enterprise" },
      "then": [{ "template": "personal-welcome" }],
      "else": [
        {
          "wait_for": { "event": "account.connected", "timeout": "2d" },
          "then": [{ "template": "next-step" }],
          "else": [{ "template": "connect-reminder" }]
        }
      ]
    },
    { "template": "follow-up", "delay": "3d" }
  ]
}
```

Send `{"status":"active"}` to the same endpoint to activate the saved sequence. Existing linear email steps continue to work unchanged.

## Timing and conditions

- Every step accepts an optional `delay` in minutes or as a duration such as `30m`, `2h`, `1d`, or `1w`. The default is zero. Delays count from entry or the preceding step on the chosen path.
- A condition checks one field, either a current `contact` attribute or an original trigger `event` property. The field is a literal key. Comparisons are case-sensitive. `equals`, `not_equals` and `contains` compare scalar text. `gt` and `lt` compare numbers. Missing or null values match only `not_exists`. Neither `exists` nor `not_exists` requires a value.
- A wait begins after its delay and requires a declared event and a timeout of at least one minute. The first matching event from the same project and contact during the wait takes the `then` path. Its arrival sets the start time for the next delay. Events at or after the deadline take no effect on that wait. The `else` path starts at the deadline.
- The triggering event and previously consumed wait events cannot satisfy another wait in that run. Exit events stop the run, so a sequence cannot wait for an event in its exit list.
- The scheduler checks due work each minute. Events can also wake waiting enrollments immediately. Paused sequences do not send. When resumed, elapsed deadlines and events received during a pause still count.
- Nest up to four decisions. Save the existing step IDs returned by `GET /v1/sequences/trial` when editing. A supplied `steps` array replaces the entire tree. Omit it for a settings-only update. Completed steps and selected paths keep their identities through edits. Avoid removing and recreating a step that is already in progress.

## Conversion goals

Choose a declared **Conversion goal** in **Flow settings** or set `goal_event`. The goal is saved when each run begins. A run converts once when the same contact reports that event within 30 days of entry, even after the last email. Multiple qualifying runs for that contact can each convert. This counts outcomes, without claiming that the email caused the action.

The goal does not stop email delivery unless you also include it in `exit_events`. Changing the goal affects new runs. Set `goal_event` to `null` to stop assigning goals.

The flow detail page and `GET /v1/sequences/:key` report the current goal. The API returns `goal` with `event`, `window_days`, `enrolled`, `converted`, and `rate`. The rate is a fraction of all enrollments started with that goal, including ongoing runs. It is `null` until the first qualifying enrollment.
