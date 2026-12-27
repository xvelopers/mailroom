# Branching sequences

Open **Sequences** in a project. Create a paused sequence with a declared start event. Add an email, **If / else** decision, or **Wait for event** step. Each decision has two paths. Add emails or further decisions inside either path. Both paths rejoin at the next step below the decision. An empty path continues immediately.

Use **Apply changes** to update a step in the editor, then **Save sequence** to persist the flow. Activate it when ready. Each path shows how many runs took it. Only templates from the updates stream are eligible. Topic preferences and suppression rules still apply.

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

Choose a declared **Conversion goal** in sequence settings or set `goal_event`. The goal is saved when each run begins. A run converts once when the same contact reports that event within 30 days of entry, even after the last email. Multiple qualifying runs for that contact can each convert. This counts outcomes, without claiming that the email caused the action.

The goal does not stop email delivery unless you also include it in `exit_events`. Changing the goal affects new runs. Set `goal_event` to `null` to stop assigning goals.

The sequence detail page and `GET /v1/sequences/:key` report the current goal. The API returns `goal` with `event`, `window_days`, `enrolled`, `converted`, and `rate`. The rate is a fraction of all enrollments started with that goal, including ongoing runs. It is `null` until the first qualifying enrollment.
