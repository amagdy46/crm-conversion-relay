/**
 * A CRM pipeline stage change, after the CRM-specific adapter has parsed it.
 * Everything downstream (rules, payload builders, the outbox) works on this
 * shape only, so adding another CRM means writing one more adapter.
 */
export interface StageEvent {
  /** Which adapter produced it, e.g. "highlevel". Sent to Meta as lead_event_source. */
  source: string;
  opportunityId: string;
  contactId: string;
  /** Stage name as configured in the rules file, compared case-insensitively. */
  stage: string;
  occurredAt: Date;
  value?: number;
  currency?: string;
  clickIds: {
    gclid?: string;
    gbraid?: string;
    wbraid?: string;
    /** Meta click ID cookie value (_fbc), or built from fbclid at capture time. */
    fbc?: string;
  };
  /** Meta Lead Ads lead ID, when the lead came from an Instant Form. */
  metaLeadId?: string;
  email?: string;
  /** Expected in E.164 or with a country code; the CRM should store it that way. */
  phone?: string;
  /**
   * Whether the person agreed to their data being used for ads.
   * undefined means the CRM did not record it.
   */
  adUserDataConsent?: "granted" | "denied";
  /** Test leads are accepted and logged but never sent. */
  isTest: boolean;
}

/** One stage change counts once per destination, however often it is re-entered. */
export function deliveryKey(destination: string, event: StageEvent): string {
  return `${destination}:${dedupId(event)}`;
}

/** Stable per opportunity and stage; used as Google's order ID and Meta's event ID. */
export function dedupId(event: StageEvent): string {
  return `${event.opportunityId}-${normalizeStage(event.stage).replace(/\s+/g, "-")}`;
}

export function normalizeStage(stage: string): string {
  return stage.trim().toLowerCase();
}
