import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createRelayServer } from "../src/server.ts";
import { NOW, memoryOutbox, recordingLogger, rules } from "./helpers.ts";

const TOKEN = "a".repeat(32);
let close: (() => void) | undefined;
afterEach(() => close?.());

async function start() {
  const outbox = memoryOutbox();
  const server = createRelayServer({ rules, outbox, log: recordingLogger(), webhookToken: TOKEN, now: () => NOW });
  await new Promise<void>((r) => server.listen(0, r));
  close = () => server.close();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { outbox, base };
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

const webhook = {
  opportunity_id: "opp_9",
  contact_id: "c_9",
  stage: "consultation booked",
  occurred_at: "2026-11-26T11:00:00Z",
  gclid: "Cj0-test",
  email: "lead@example.com",
};

describe("webhook endpoint", () => {
  it("rejects a missing or wrong token", async () => {
    const { base } = await start();
    expect((await post(`${base}/webhooks/highlevel`, webhook)).status).toBe(401);
    expect((await post(`${base}/webhooks/highlevel?token=wrong`, webhook)).status).toBe(401);
  });

  it("queues a valid stage change and answers 202", async () => {
    const { base, outbox } = await start();
    const res = await post(`${base}/webhooks/highlevel`, webhook, { "x-relay-token": TOKEN });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ queued: ["google_ads", "meta"] });
    expect(outbox.due(NOW, 10)).toHaveLength(2);
  });

  it("accepts the token in the query string too", async () => {
    const { base } = await start();
    expect((await post(`${base}/webhooks/highlevel?token=${TOKEN}`, webhook)).status).toBe(202);
  });

  it("returns 400 with the reason for a bad body", async () => {
    const { base } = await start();
    const res = await post(`${base}/webhooks/highlevel?token=${TOKEN}`, { stage: "x" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("opportunity_id");
  });
});
