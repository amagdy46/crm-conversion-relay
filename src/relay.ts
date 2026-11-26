import { deliveryKey, type StageEvent } from "./event.ts";
import { buildClickConversion, type ClickConversion } from "./google-ads.ts";
import { buildMetaEvent, type MetaServerEvent } from "./meta-capi.ts";
import type { Destination, Outbox, SendResult } from "./outbox.ts";
import { isRetryable, nextAttemptDelayMs } from "./retry.ts";
import type { Rules } from "./rules.ts";

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
}

export type Outcome =
  | { action: "ignored"; reason: string }
  | {
      action: "accepted";
      queued: Destination[];
      /** Already counted for this opportunity and stage. */
      duplicate: Destination[];
      skipped: Partial<Record<Destination, string>>;
    };

/** Decide what a stage change turns into, and queue it. Sends nothing. */
export function accept(
  event: StageEvent,
  deps: { rules: Rules; outbox: Outbox; now: Date },
): Outcome {
  if (event.isTest) return { action: "ignored", reason: "test lead" };
  const rule = deps.rules.forStage(event.stage);
  if (!rule) return { action: "ignored", reason: `stage "${event.stage}" has no rule` };

  const queued: Destination[] = [];
  const duplicate: Destination[] = [];
  const skipped: Partial<Record<Destination, string>> = {};
  const plans: [Destination, ReturnType<typeof buildClickConversion> | ReturnType<typeof buildMetaEvent> | undefined][] = [
    ["google_ads", rule.google && buildClickConversion(event, rule.google, deps.rules.defaultCurrency)],
    ["meta", rule.meta && buildMetaEvent(event, rule.meta, deps.rules.defaultCurrency, deps.now)],
  ];

  for (const [destination, plan] of plans) {
    if (!plan) continue;
    const key = deliveryKey(destination, event);
    if (plan.ok) {
      (deps.outbox.enqueue(key, destination, plan.payload, deps.now) ? queued : duplicate).push(destination);
    } else if (deps.outbox.recordSkip(key, destination, plan.skip, deps.now)) {
      skipped[destination] = plan.skip;
    } else {
      duplicate.push(destination);
    }
  }
  return { action: "accepted", queued, duplicate, skipped };
}

export interface Senders {
  google_ads?: (c: ClickConversion) => Promise<SendResult>;
  meta?: (e: MetaServerEvent) => Promise<SendResult>;
}

export const MAX_ATTEMPTS = 8;

/** Send what is due once. The worker loop calls this on an interval. */
export async function flush(deps: {
  outbox: Outbox;
  senders: Senders;
  log: Logger;
  now: () => Date;
  dryRun: boolean;
  batchSize?: number;
}): Promise<{ sent: number; retried: number; failed: number }> {
  const counts = { sent: 0, retried: 0, failed: 0 };
  for (const d of deps.outbox.due(deps.now(), deps.batchSize ?? 50)) {
    if (deps.dryRun) {
      deps.log.info("dry run: would send", { key: d.key, payload: d.payload });
      deps.outbox.markSent(d.key, deps.now());
      counts.sent++;
      continue;
    }

    const send = deps.senders[d.destination] as ((p: unknown) => Promise<SendResult>) | undefined;
    let result: SendResult;
    if (!send) {
      result = { ok: false, status: 0, error: `no credentials configured for ${d.destination}` };
    } else {
      try {
        result = await send(d.payload);
      } catch (err) {
        // Network errors and timeouts: the request may or may not have
        // landed, which is why every payload carries a dedup ID.
        result = { ok: false, status: 0, error: String(err) };
      }
    }

    const attempt = d.attempts + 1;
    if (result.ok) {
      deps.outbox.markSent(d.key, deps.now());
      deps.log.info("sent", { key: d.key, attempt });
      counts.sent++;
    } else if (isRetryable(result.status) && attempt < MAX_ATTEMPTS) {
      const next = new Date(deps.now().getTime() + nextAttemptDelayMs(attempt));
      deps.outbox.markRetry(d.key, result.error, next, deps.now());
      deps.log.warn("send failed, will retry", { key: d.key, attempt, status: result.status, next });
      counts.retried++;
    } else {
      deps.outbox.markFailed(d.key, result.error, deps.now());
      deps.log.warn("send failed permanently", { key: d.key, attempt, status: result.status, error: result.error });
      counts.failed++;
    }
  }
  return counts;
}
