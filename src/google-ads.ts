import { dedupId, type StageEvent } from "./event.ts";
import type { Rule } from "./rules.ts";
import type { SendResult } from "./outbox.ts";

/** ClickConversion as the Google Ads REST API takes it (camelCase JSON). */
export interface ClickConversion {
  conversionAction: string;
  conversionDateTime: string;
  conversionValue?: number;
  currencyCode?: string;
  orderId: string;
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
  consent?: { adUserData: "GRANTED" | "DENIED" };
}

export type BuildResult<T> = { ok: true; payload: T } | { ok: false; skip: string };

/** "yyyy-mm-dd hh:mm:ss+00:00". Google requires an offset; UTC is always valid. */
export function formatConversionDateTime(d: Date): string {
  return `${d.toISOString().slice(0, 19).replace("T", " ")}+00:00`;
}

export function buildClickConversion(
  event: StageEvent,
  rule: NonNullable<Rule["google"]>,
  defaultCurrency: string,
): BuildResult<ClickConversion> {
  // Google's samples send exactly one click ID per conversion. gclid is the
  // most direct match, so it wins; gbraid/wbraid cover iOS traffic without one.
  const { gclid, gbraid, wbraid } = event.clickIds;
  const clickId = gclid
    ? { gclid }
    : gbraid
      ? { gbraid }
      : wbraid
        ? { wbraid }
        : undefined;
  if (!clickId) return { ok: false, skip: "no Google click ID on the contact" };

  const value = event.value ?? rule.defaultValue;
  return {
    ok: true,
    payload: {
      conversionAction: rule.conversionAction,
      conversionDateTime: formatConversionDateTime(event.occurredAt),
      ...(value !== undefined && {
        conversionValue: value,
        currencyCode: event.currency ?? defaultCurrency,
      }),
      // Google drops a second upload with the same order ID for the same
      // action, so a retry after a crash cannot double count.
      orderId: dedupId(event),
      ...clickId,
      ...(event.adUserDataConsent && {
        consent: { adUserData: event.adUserDataConsent === "granted" ? "GRANTED" : "DENIED" },
      }),
    },
  };
}

export interface GoogleAdsConfig {
  apiVersion: string;
  customerId: string;
  loginCustomerId?: string;
  developerToken: string;
  getAccessToken: () => Promise<string>;
}

export function googleAdsSender(config: GoogleAdsConfig, fetchFn: typeof fetch = fetch) {
  return async (conversion: ClickConversion): Promise<SendResult> => {
    const url = `https://googleads.googleapis.com/${config.apiVersion}/customers/${config.customerId}:uploadClickConversions`;
    const res = await fetchFn(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await config.getAccessToken()}`,
        "developer-token": config.developerToken,
        "content-type": "application/json",
        ...(config.loginCustomerId && { "login-customer-id": config.loginCustomerId }),
      },
      body: JSON.stringify({ conversions: [conversion], partialFailure: true }),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, error: text.slice(0, 2000) };

    // With partialFailure the HTTP status is 200 even when the row was
    // rejected (bad click ID, click too old, unknown action). Those are data
    // errors that a retry will not fix, so they are reported as permanent.
    const body = JSON.parse(text) as { partialFailureError?: { message?: string } };
    if (body.partialFailureError) {
      return { ok: false, status: 422, error: body.partialFailureError.message ?? text };
    }
    return { ok: true };
  };
}

/** OAuth access token from a refresh token, cached until a minute before expiry. */
export function googleAccessToken(
  creds: { clientId: string; clientSecret: string; refreshToken: string },
  fetchFn: typeof fetch = fetch,
): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;
  return async () => {
    if (cached && Date.now() < cached.expiresAt) return cached.token;
    const res = await fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!res.ok) throw new Error(`Google token refresh failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    cached = { token: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 };
    return cached.token;
  };
}
