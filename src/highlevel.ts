import { z } from "zod";
import type { StageEvent } from "./event.ts";

/**
 * Body sent by a HighLevel workflow ("Opportunity stage changed" trigger,
 * then a custom webhook action). HighLevel does not fix this shape: the
 * workflow builds it from merge fields, so README.md documents the body to
 * configure. Click IDs are expected in contact custom fields, captured from
 * the landing page URL when the form was submitted.
 */
const emptyToUndefined = (v: unknown) =>
  typeof v === "string" && v.trim() === "" ? undefined : v;

const optionalText = z.preprocess(emptyToUndefined, z.string().trim().optional());

export const highLevelBody = z.object({
  opportunity_id: z.string().trim().min(1),
  contact_id: z.string().trim().min(1),
  stage: z.string().trim().min(1),
  occurred_at: z.preprocess(emptyToUndefined, z.coerce.date().optional()),
  value: z.preprocess(
    (v) => (typeof v === "string" ? emptyToUndefined(v.replace(/[^0-9.]/g, "")) : v),
    z.coerce.number().nonnegative().optional(),
  ),
  currency: z.preprocess(emptyToUndefined, z.string().trim().length(3).toUpperCase().optional()),
  gclid: optionalText,
  gbraid: optionalText,
  wbraid: optionalText,
  fbc: optionalText,
  fb_lead_id: optionalText,
  email: optionalText,
  phone: optionalText,
  ad_user_data_consent: z.preprocess(
    (v) => (typeof v === "string" ? emptyToUndefined(v.trim().toLowerCase()) : v),
    z.enum(["granted", "denied"]).optional(),
  ),
  is_test: z.preprocess(
    (v) => (typeof v === "string" ? ["true", "yes", "1"].includes(v.trim().toLowerCase()) : v),
    z.boolean().default(false),
  ),
});

export interface ParseOptions {
  now: Date;
  /** Emails matching this are treated as test leads, e.g. /@example\.com$/i. */
  testEmailPattern?: RegExp;
}

export function parseHighLevel(
  body: unknown,
  { now, testEmailPattern }: ParseOptions,
): { ok: true; event: StageEvent } | { ok: false; error: string } {
  const parsed = highLevelBody.safeParse(body);
  if (!parsed.success) {
    const error = parsed.error.issues
      .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
      .join("; ");
    return { ok: false, error };
  }
  const b = parsed.data;
  const isTest =
    b.is_test || (b.email !== undefined && testEmailPattern?.test(b.email) === true);

  return {
    ok: true,
    event: {
      source: "highlevel",
      opportunityId: b.opportunity_id,
      contactId: b.contact_id,
      stage: b.stage,
      occurredAt: b.occurred_at ?? now,
      value: b.value,
      currency: b.currency,
      clickIds: { gclid: b.gclid, gbraid: b.gbraid, wbraid: b.wbraid, fbc: b.fbc },
      metaLeadId: b.fb_lead_id,
      email: b.email,
      phone: b.phone,
      adUserDataConsent: b.ad_user_data_consent,
      isTest,
    },
  };
}
