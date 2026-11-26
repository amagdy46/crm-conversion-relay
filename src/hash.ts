import { createHash } from "node:crypto";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Meta: trim and lowercase before hashing. */
export function hashEmail(email: string | undefined): string | undefined {
  const e = email?.trim().toLowerCase();
  return e && e.includes("@") ? sha256(e) : undefined;
}

/**
 * Meta: digits only, country code included, no leading zeros or "+".
 * A number without a country code cannot be fixed here (we don't know the
 * country), so the CRM should store E.164. Numbers that are too short to
 * carry a country code are dropped rather than sent as a bad match key.
 */
export function hashPhone(phone: string | undefined): string | undefined {
  const digits = phone?.replace(/\D/g, "").replace(/^0+/, "");
  return digits && digits.length >= 8 ? sha256(digits) : undefined;
}

/** Meta recommends hashing external_id too; the CRM contact ID is stable per person. */
export function hashExternalId(id: string): string {
  return sha256(id.trim());
}
