import type { StageEvent } from "../src/event.ts";
import { Outbox } from "../src/outbox.ts";
import type { Logger } from "../src/relay.ts";
import { parseRules } from "../src/rules.ts";

export const NOW = new Date("2026-11-26T12:00:00Z");

export function event(overrides: Partial<StageEvent> = {}): StageEvent {
  return {
    source: "highlevel",
    opportunityId: "opp_1",
    contactId: "contact_1",
    stage: "Consultation Booked",
    occurredAt: new Date("2026-11-26T10:30:00Z"),
    clickIds: { gclid: "Cj0KCQiA-test" },
    email: " Jane.Doe@Example.com ",
    phone: "+1 (555) 010-2030",
    isTest: false,
    ...overrides,
  };
}

export const rules = parseRules({
  defaultCurrency: "usd",
  stages: {
    "Consultation Booked": {
      google: { conversionAction: "customers/123/conversionActions/111" },
      meta: { eventName: "Schedule" },
    },
    "Closed Won": {
      google: { conversionAction: "customers/123/conversionActions/222", defaultValue: 500 },
    },
  },
});

export const memoryOutbox = () => new Outbox(":memory:");

export function recordingLogger(): Logger & { lines: { level: string; msg: string; fields?: Record<string, unknown> }[] } {
  const lines: { level: string; msg: string; fields?: Record<string, unknown> }[] = [];
  return {
    lines,
    info: (msg, fields) => lines.push({ level: "info", msg, fields }),
    warn: (msg, fields) => lines.push({ level: "warn", msg, fields }),
  };
}
