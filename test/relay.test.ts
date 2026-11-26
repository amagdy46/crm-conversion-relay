import { describe, expect, it, vi } from "vitest";
import type { SendResult } from "../src/outbox.ts";
import { MAX_ATTEMPTS, accept, flush } from "../src/relay.ts";
import { nextAttemptDelayMs } from "../src/retry.ts";
import { NOW, event, memoryOutbox, recordingLogger, rules } from "./helpers.ts";

describe("accept", () => {
  it("queues one delivery per destination", () => {
    const outbox = memoryOutbox();
    expect(accept(event(), { rules, outbox, now: NOW })).toEqual({
      action: "accepted",
      queued: ["google_ads", "meta"],
      duplicate: [],
      skipped: {},
    });
  });

  it("counts a stage once, even when the opportunity re-enters it", () => {
    const outbox = memoryOutbox();
    accept(event(), { rules, outbox, now: NOW });
    const again = accept(event({ occurredAt: new Date("2026-11-26T11:00:00Z") }), { rules, outbox, now: NOW });
    expect(again).toMatchObject({ queued: [], duplicate: ["google_ads", "meta"] });
    expect(outbox.due(NOW, 10)).toHaveLength(2);
  });

  it("ignores stages without a rule and test leads", () => {
    const outbox = memoryOutbox();
    expect(accept(event({ stage: "New Lead" }), { rules, outbox, now: NOW })).toMatchObject({ action: "ignored" });
    expect(accept(event({ isTest: true }), { rules, outbox, now: NOW })).toEqual({ action: "ignored", reason: "test lead" });
    expect(outbox.due(NOW, 10)).toHaveLength(0);
  });

  it("records why a destination was skipped", () => {
    const outbox = memoryOutbox();
    const outcome = accept(event({ clickIds: {} }), { rules, outbox, now: NOW });
    expect(outcome).toMatchObject({ queued: ["meta"], skipped: { google_ads: "no Google click ID on the contact" } });
    expect(outbox.get("google_ads:opp_1-consultation-booked")).toMatchObject({ status: "skipped" });
  });
});

describe("flush", () => {
  const setup = (google: (p: unknown) => Promise<SendResult>) => {
    const outbox = memoryOutbox();
    accept(event({ stage: "Closed Won" }), { rules, outbox, now: NOW });
    const log = recordingLogger();
    let clock = NOW;
    const deps = {
      outbox,
      log,
      now: () => clock,
      dryRun: false,
      senders: { google_ads: vi.fn(google) },
    };
    return { outbox, deps, advance: (ms: number) => (clock = new Date(clock.getTime() + ms)) };
  };
  const key = "google_ads:opp_1-closed-won";

  it("marks a delivery sent", async () => {
    const { outbox, deps } = setup(async () => ({ ok: true }));
    expect(await flush(deps)).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(outbox.get(key)).toMatchObject({ status: "sent", attempts: 1 });
    expect(await flush(deps)).toEqual({ sent: 0, retried: 0, failed: 0 });
  });

  it("retries rate limits and network errors later, not straight away", async () => {
    let calls = 0;
    const { outbox, deps, advance } = setup(async () => {
      calls++;
      if (calls === 1) return { ok: false, status: 429, error: "RESOURCE_EXHAUSTED" };
      if (calls === 2) throw new Error("ECONNRESET");
      return { ok: true };
    });
    expect(await flush(deps)).toMatchObject({ retried: 1 });
    expect(await flush(deps)).toMatchObject({ retried: 0, sent: 0 }); // not due yet
    advance(nextAttemptDelayMs(1, () => 1));
    expect(await flush(deps)).toMatchObject({ retried: 1 });
    advance(nextAttemptDelayMs(2, () => 1));
    expect(await flush(deps)).toMatchObject({ sent: 1 });
    expect(outbox.get(key)).toMatchObject({ status: "sent", attempts: 3 });
  });

  it("does not retry a rejected conversion", async () => {
    const { outbox, deps } = setup(async () => ({ ok: false, status: 422, error: "click ID not found" }));
    expect(await flush(deps)).toMatchObject({ failed: 1 });
    expect(outbox.get(key)).toMatchObject({ status: "failed", lastError: "click ID not found" });
  });

  it(`gives up after ${MAX_ATTEMPTS} attempts`, async () => {
    const { outbox, deps, advance } = setup(async () => ({ ok: false, status: 503, error: "unavailable" }));
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await flush(deps);
      advance(3_600_000);
    }
    expect(outbox.get(key)).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
  });

  it("sends nothing in dry run", async () => {
    const { deps } = setup(async () => ({ ok: true }));
    await flush({ ...deps, dryRun: true });
    expect(deps.senders.google_ads).not.toHaveBeenCalled();
  });
});
