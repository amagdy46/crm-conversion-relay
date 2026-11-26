# crm-conversion-relay

Sends CRM pipeline stage changes to Google Ads and Meta as offline conversions, each one once, with retries.

A clinic's lead books a consultation, a salesperson moves the opportunity to "Consultation Booked" in HighLevel, and Google Ads and Meta both learn that the click they paid for turned into a booking. Bidding can then optimise toward booked consultations instead of form fills.

> **Work sample.** I built this in November 2026 to show how I approach offline-conversion work: the decisions, the failure handling and the tests. It runs end to end locally in dry-run mode, and the tests cover the logic. It has **not** been run against live Google Ads or Meta accounts, so treat the outgoing payloads as following the public docs, not as proven in production. Written with Claude Code; I designed and reviewed every part.

## How it works

```
HighLevel workflow                 relay                                  ad platforms
(stage changed)                    ┌───────────────────────────────┐
  ── POST /webhooks/highlevel ───▶ │ check token, validate body    │
                                   │ stage → rule (rules.json)     │
                                   │ build Google + Meta payloads  │
                                   │ outbox (SQLite, unique key)   │──▶ 202
                                   └──────────────┬────────────────┘
                                                  │ worker, every 5 s
                                                  ├──▶ Google Ads uploadClickConversions
                                                  └──▶ Meta Conversions API
```

1. **The webhook only writes.** It validates the body, decides what the stage change means, and stores one row per destination in an outbox table. It never calls Google or Meta, so a slow or failing ad platform can't make the CRM's webhook time out.
2. **A worker sends.** It picks up due rows, sends them, and marks each one sent, retried later, or failed with the error kept.

## Decisions worth explaining

**Counted once per opportunity and stage.** Opportunities move back and forth between stages, and CRMs resend webhooks. The outbox key is `destination:opportunityId-stage` with a UNIQUE constraint, so a re-entry or a resend is a no-op, reported as `duplicate`. That same ID is sent as Google's `orderId` and Meta's `event_id`, so if the process dies after a send but before recording it, the resend is dropped by the platform too.

**Retry only what can succeed.** 429, 408, 5xx and network errors are retried with exponential backoff and jitter (30 s doubling, capped at 1 hour, 8 attempts). Any other 4xx, and Google's partial-failure errors (bad click ID, click too old, unknown action), are marked failed right away with the message kept. Sending the same bad row again won't fix it, and retrying it hides the problem.

**Skips are recorded, not silent.** A contact with no Google click ID, a Meta event older than Meta's 7-day window, or nothing for Meta to match on is stored as `skipped` with the reason. "Why didn't this conversion show up?" can then be answered from the database instead of guessed.

**One Google click ID per conversion.** gclid if present, otherwise gbraid, otherwise wbraid. That matches Google's own samples.

**Consent.** If the CRM records that the person denied ad data use, Google gets `consent.adUserData = DENIED` and Meta gets nothing. If the CRM doesn't record consent, nothing is assumed either way.

**Test leads never reach the ad accounts.** An `is_test` flag in the body, or an email matching `TEST_EMAIL_PATTERN`, is accepted and logged but not sent. End-to-end tests through the real form and CRM are then safe to run on a live account.

**Dry run by default.** `DRY_RUN=true` logs the exact payloads instead of sending them. A new client setup can be checked against what the platform expects before it touches their data.

**CRM-agnostic core.** Only `src/highlevel.ts` knows about HighLevel. It turns the webhook into a `StageEvent`, and everything after that works on `StageEvent`. Another CRM is one more adapter.

## Setup

Requires Node 24+ (uses the built-in `node:sqlite`) and pnpm.

```bash
pnpm install
cp .env.example .env              # then set WEBHOOK_TOKEN: openssl rand -hex 32
cp rules.example.json rules.json  # map your stages to conversion actions
node --env-file=.env src/main.ts
```

### rules.json

```json
{
  "defaultCurrency": "USD",
  "stages": {
    "Consultation Booked": {
      "google": { "conversionAction": "customers/1234567890/conversionActions/111111111" },
      "meta": { "eventName": "Schedule" }
    },
    "Closed Won": {
      "google": { "conversionAction": "customers/1234567890/conversionActions/222222222", "defaultValue": 500 },
      "meta": { "eventName": "Purchase", "defaultValue": 500 }
    }
  }
}
```

Stage names match case-insensitively. A stage with no rule is ignored. The Google conversion action must be an "Import from clicks" action.

### HighLevel workflow

Trigger: **Opportunity stage changed** (filtered to the pipeline you track). Action: a webhook that POSTs JSON to `https://<host>/webhooks/highlevel`, with the token as an `x-relay-token` header or a `?token=` query parameter, whichever the action supports. HighLevel builds the body from merge fields, so configure it like this:

```json
{
  "opportunity_id": "{{opportunity.id}}",
  "contact_id": "{{contact.id}}",
  "stage": "{{opportunity.pipeline_stage}}",
  "value": "{{opportunity.monetary_value}}",
  "gclid": "{{contact.gclid}}",
  "gbraid": "{{contact.gbraid}}",
  "wbraid": "{{contact.wbraid}}",
  "fbc": "{{contact.fbc}}",
  "email": "{{contact.email}}",
  "phone": "{{contact.phone}}",
  "ad_user_data_consent": "{{contact.ad_user_data_consent}}"
}
```

The merge-field names above are placeholders: check them against the account's own field list. `gclid`, `gbraid`, `wbraid` and `fbc` must be contact custom fields, filled by hidden form fields that read the landing page URL (and the `_fbc` cookie) when the lead submits. Without that capture step there's nothing to send. It's the first thing I check on an account.

Empty merge fields arrive as `""` and are treated as missing. `value` accepts `"$1,250.00"`.

## Tests

```bash
pnpm check   # tsc + vitest
```

The tests cover parsing (empty merge fields, test leads, error messages), the payload rules (date format, click ID choice, order and event IDs, hashing, consent, Meta's 7-day window), the outbox (once per stage, skips recorded), the retry policy (what retries, when, and when it gives up) and the HTTP endpoint (token, status codes).

## Limits and what I'd do next

- **Not verified on live accounts.** The first step on a real account is to set `META_TEST_EVENT_CODE` and use a Google test conversion action, then check Events Manager and the conversion action's upload diagnostics.
- **API versions are pinned in config** (`GOOGLE_ADS_API_VERSION`, `META_API_VERSION`). Both platforms retire versions on a schedule, so check the current ones before deploying. Google is moving gbraid and wbraid imports toward its Data Manager API. A production version would check whether `uploadClickConversions` still accepts them on the pinned version.
- **Enhanced conversions for leads** (hashed email and phone sent to Google) are left out on purpose. Some verticals, such as medical services, may not be allowed to use them, so they should be a per-account decision.
- **One process, SQLite.** Fine for one client account. For many accounts I'd move the outbox to Postgres, use `SELECT ... FOR UPDATE SKIP LOCKED` so several workers can share it, and batch uploads per customer (the Google endpoint takes many conversions per call).
- **No alerting yet.** Failed rows are queryable but nobody is told. Next would be a daily digest of failed and skipped rows, plus an alert when the failure rate jumps, which usually means a token expired or a conversion action was changed.

## License

MIT
