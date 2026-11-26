import { dedupId, type StageEvent } from "./event.ts";
import { hashEmail, hashExternalId, hashPhone } from "./hash.ts";
import type { BuildResult } from "./google-ads.ts";
import type { Rule } from "./rules.ts";
import type { SendResult } from "./outbox.ts";

export interface MetaServerEvent {
  event_name: string;
  event_time: number;
  event_id: string;
  action_source: "system_generated";
  user_data: { em?: string[]; ph?: string[]; fbc?: string; lead_id?: string; external_id?: string[] };
  custom_data: {
    event_source: "crm";
    lead_event_source: string;
    value?: number;
    currency?: string;
  };
}

/** Meta discards events older than 7 days. */
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export function buildMetaEvent(
  event: StageEvent,
  rule: NonNullable<Rule["meta"]>,
  defaultCurrency: string,
  now: Date,
): BuildResult<MetaServerEvent> {
  if (event.adUserDataConsent === "denied") {
    return { ok: false, skip: "contact denied ad data use" };
  }
  const eventTime = Math.floor(event.occurredAt.getTime() / 1000);
  if (now.getTime() / 1000 - eventTime > MAX_AGE_SECONDS) {
    return { ok: false, skip: "stage change is older than Meta's 7-day window" };
  }

  const em = hashEmail(event.email);
  const ph = hashPhone(event.phone);
  const { fbc } = event.clickIds;
  // Without one of these Meta has nothing to match the person on.
  if (!em && !ph && !fbc && !event.metaLeadId) {
    return { ok: false, skip: "no email, phone, fbc or lead ID to match on" };
  }

  const value = event.value ?? rule.defaultValue;
  return {
    ok: true,
    payload: {
      event_name: rule.eventName,
      event_time: eventTime,
      // Same ID on a resend, so Meta deduplicates it.
      event_id: dedupId(event),
      action_source: "system_generated",
      user_data: {
        ...(em && { em: [em] }),
        ...(ph && { ph: [ph] }),
        ...(fbc && { fbc }),
        ...(event.metaLeadId && { lead_id: event.metaLeadId }),
        external_id: [hashExternalId(event.contactId)],
      },
      custom_data: {
        event_source: "crm",
        lead_event_source: event.source,
        ...(value !== undefined && { value, currency: event.currency ?? defaultCurrency }),
      },
    },
  };
}

export interface MetaConfig {
  apiVersion: string;
  pixelId: string;
  accessToken: string;
  /** From Events Manager; routes events to the Test Events tab. */
  testEventCode?: string;
}

export function metaSender(config: MetaConfig, fetchFn: typeof fetch = fetch) {
  return async (event: MetaServerEvent): Promise<SendResult> => {
    const url = `https://graph.facebook.com/${config.apiVersion}/${config.pixelId}/events`;
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        data: [event],
        access_token: config.accessToken,
        ...(config.testEventCode && { test_event_code: config.testEventCode }),
      }),
    });
    if (res.ok) return { ok: true };
    return { ok: false, status: res.status, error: (await res.text()).slice(0, 2000) };
  };
}
