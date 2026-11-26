import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildClickConversion, formatConversionDateTime } from "../src/google-ads.ts";
import { hashPhone } from "../src/hash.ts";
import { buildMetaEvent } from "../src/meta-capi.ts";
import { NOW, event } from "./helpers.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const googleRule = { conversionAction: "customers/123/conversionActions/111" };

describe("Google Ads click conversion", () => {
  it("formats the time with an explicit offset", () => {
    expect(formatConversionDateTime(new Date("2026-11-26T10:30:05.123Z"))).toBe("2026-11-26 10:30:05+00:00");
  });

  it("sends exactly one click ID, preferring gclid", () => {
    const both = buildClickConversion(event({ clickIds: { gclid: "G", gbraid: "B" } }), googleRule, "USD");
    expect(both.ok && both.payload).toMatchObject({ gclid: "G" });
    expect(both.ok && "gbraid" in both.payload).toBe(false);

    const braidOnly = buildClickConversion(event({ clickIds: { wbraid: "W" } }), googleRule, "USD");
    expect(braidOnly.ok && braidOnly.payload).toMatchObject({ wbraid: "W" });
  });

  it("skips a contact with no Google click ID", () => {
    expect(buildClickConversion(event({ clickIds: { fbc: "fb.1.1.x" } }), googleRule, "USD")).toEqual({
      ok: false,
      skip: "no Google click ID on the contact",
    });
  });

  it("uses a stable order ID so a resend is dropped by Google", () => {
    const a = buildClickConversion(event({ stage: "Closed Won" }), googleRule, "USD");
    const b = buildClickConversion(event({ stage: " closed won " }), googleRule, "USD");
    expect(a.ok && a.payload.orderId).toBe("opp_1-closed-won");
    expect(a.ok && b.ok && a.payload.orderId === b.payload.orderId).toBe(true);
  });

  it("falls back to the rule's value and default currency", () => {
    const r = buildClickConversion(event(), { ...googleRule, defaultValue: 500 }, "USD");
    expect(r.ok && r.payload).toMatchObject({ conversionValue: 500, currencyCode: "USD" });
    const noValue = buildClickConversion(event(), googleRule, "USD");
    expect(noValue.ok && "conversionValue" in noValue.payload).toBe(false);
  });

  it("passes the consent signal through", () => {
    const r = buildClickConversion(event({ adUserDataConsent: "denied" }), googleRule, "USD");
    expect(r.ok && r.payload.consent).toEqual({ adUserData: "DENIED" });
  });
});

describe("Meta CAPI event", () => {
  const metaRule = { eventName: "Schedule" };

  it("hashes normalised email and phone", () => {
    const r = buildMetaEvent(event(), metaRule, "USD", NOW);
    expect(r.ok && r.payload.user_data.em).toEqual([sha("jane.doe@example.com")]);
    expect(r.ok && r.payload.user_data.ph).toEqual([sha("15550102030")]);
    expect(r.ok && r.payload).toMatchObject({
      action_source: "system_generated",
      event_id: "opp_1-consultation-booked",
      custom_data: { event_source: "crm", lead_event_source: "highlevel" },
    });
  });

  it("drops phone numbers too short to include a country code", () => {
    expect(hashPhone("010-2030")).toBeUndefined();
  });

  it("does not send when the contact denied ad data use", () => {
    expect(buildMetaEvent(event({ adUserDataConsent: "denied" }), metaRule, "USD", NOW)).toMatchObject({ ok: false });
  });

  it("skips events outside Meta's 7-day window", () => {
    const old = event({ occurredAt: new Date("2026-11-18T10:00:00Z") });
    expect(buildMetaEvent(old, metaRule, "USD", NOW)).toMatchObject({ ok: false, skip: expect.stringContaining("7-day") });
  });

  it("skips when there is nothing to match on", () => {
    const r = buildMetaEvent(event({ email: undefined, phone: undefined, clickIds: {} }), metaRule, "USD", NOW);
    expect(r).toMatchObject({ ok: false });
  });
});
