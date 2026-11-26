import { describe, expect, it } from "vitest";
import { parseHighLevel } from "../src/highlevel.ts";
import { NOW } from "./helpers.ts";

const body = {
  opportunity_id: "opp_1",
  contact_id: "contact_1",
  stage: "Consultation Booked",
  occurred_at: "2026-11-26T10:30:00Z",
  value: "$1,250.00",
  currency: "usd",
  gclid: "Cj0KCQiA-test",
  gbraid: "",
  email: "jane@example.com",
  ad_user_data_consent: "Granted",
};

describe("parseHighLevel", () => {
  it("maps a workflow body to a stage event", () => {
    const result = parseHighLevel(body, { now: NOW });
    expect(result).toEqual({
      ok: true,
      event: expect.objectContaining({
        opportunityId: "opp_1",
        occurredAt: new Date("2026-11-26T10:30:00Z"),
        value: 1250,
        currency: "USD",
        clickIds: { gclid: "Cj0KCQiA-test", gbraid: undefined, wbraid: undefined, fbc: undefined },
        adUserDataConsent: "granted",
        isTest: false,
      }),
    });
  });

  it("treats empty merge fields as missing", () => {
    // An unset custom field arrives as "", which must not become a click ID.
    const result = parseHighLevel({ ...body, gclid: "", value: "", occurred_at: "" }, { now: NOW });
    expect(result.ok && result.event.clickIds.gclid).toBeUndefined();
    expect(result.ok && result.event.value).toBeUndefined();
    expect(result.ok && result.event.occurredAt).toEqual(NOW);
  });

  it("marks test leads by flag or email pattern", () => {
    expect(parseHighLevel({ ...body, is_test: "true" }, { now: NOW })).toMatchObject({ event: { isTest: true } });
    expect(
      parseHighLevel({ ...body, email: "qa+1@agency.test" }, { now: NOW, testEmailPattern: /@agency\.test$/i }),
    ).toMatchObject({ event: { isTest: true } });
  });

  it("explains what is missing", () => {
    const result = parseHighLevel({ stage: "Closed Won" }, { now: NOW });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("opportunity_id");
  });
});
