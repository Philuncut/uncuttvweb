/**
 * Nachweis für Reverse Charge. Nur für den Server.
 *
 * Bestätigt VIES eine UID, stellt `/api/vat-check` einen signierten Nachweis aus und
 * legt ihn als Cookie ab. Die Zahlungs- und Bestellrouten lassen Reverse Charge nur
 * zu, wenn dieser Nachweis vorliegt, gültig ist und zum Lieferland passt. Ohne das
 * würde der Server dem Browser glauben, dass 0 % Steuer gelten.
 *
 * Signiert wird mit RC_NACHWEIS_SECRET (in Vercel gesetzt). Fehlt der Wert, wird
 * Reverse Charge abgelehnt.
 *
 * Der Nachweis gilt zwei Stunden. Er wird lokal geprüft, also ohne zweiten Aufruf bei
 * VIES: Fällt VIES zwischen Prüfung und Zahlung aus, bleibt die Kasse stimmig.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeEuVat, uidKuerzelFuerLand } from "./vat-format";

export const RC_NACHWEIS_COOKIE = "uncuttv_rc";
export const RC_NACHWEIS_DAUER_SEKUNDEN = 2 * 60 * 60;

function schluessel(): string | null {
  // Nur der eigene Schlüssel zählt. Fehlt er, gibt es keinen Nachweis und damit
  // kein Reverse Charge: Die Bestellung läuft mit dem Steuersatz des Landes.
  return process.env.RC_NACHWEIS_SECRET?.trim() || null;
}

function signiere(inhalt: string, key: string): string {
  return createHmac("sha256", key).update(inhalt).digest("base64url");
}

/** Nachweis für eine von VIES bestätigte UID. `null`, wenn kein Schlüssel gesetzt ist. */
export function erstelleRcNachweis(uid: string, jetzt: number = Date.now()): string | null {
  const key = schluessel();
  if (!key) return null;
  const ablauf = Math.floor(jetzt / 1000) + RC_NACHWEIS_DAUER_SEKUNDEN;
  const inhalt = Buffer.from(`${normalizeEuVat(uid)}|${ablauf}`).toString("base64url");
  return `${inhalt}.${signiere(inhalt, key)}`;
}

/** Die UID aus einem gültigen, nicht abgelaufenen Nachweis, sonst `null`. */
export function leseRcNachweis(
  nachweis: string | undefined | null,
  jetzt: number = Date.now()
): string | null {
  const key = schluessel();
  if (!key || !nachweis) return null;
  const [inhalt, signatur, ...rest] = nachweis.split(".");
  if (!inhalt || !signatur || rest.length > 0) return null;

  const erwartet = Buffer.from(signiere(inhalt, key));
  const erhalten = Buffer.from(signatur);
  if (erwartet.length !== erhalten.length || !timingSafeEqual(erwartet, erhalten)) {
    return null;
  }

  const [uid, ablauf] = Buffer.from(inhalt, "base64url").toString("utf8").split("|");
  if (!uid || !ablauf) return null;
  if (!(Number(ablauf) * 1000 > jetzt)) return null;
  return uid;
}

/** Passt der Nachweis zum Lieferland? Ohne Land zählt nur, dass er gültig ist. */
export function rcNachweisPasst(
  nachweis: string | undefined | null,
  lieferland?: string | null,
  jetzt: number = Date.now()
): boolean {
  const uid = leseRcNachweis(nachweis, jetzt);
  if (!uid) return false;
  const land = (lieferland ?? "").trim().toUpperCase();
  if (!land) return true;
  if (land === "AT") return false;
  return uid.startsWith(uidKuerzelFuerLand(land));
}

/**
 * Für die Routen: Liegt im Cookie ein gültiger Nachweis für dieses Lieferland?
 * Scheitert das Lesen der Cookies, gilt: kein Nachweis.
 */
export async function reverseChargeBestaetigt(lieferland?: string | null): Promise<boolean> {
  try {
    const { cookies } = await import("next/headers");
    const jar = await cookies();
    return rcNachweisPasst(jar.get(RC_NACHWEIS_COOKIE)?.value, lieferland);
  } catch {
    return false;
  }
}

export const RC_ABGELEHNT = {
  error: "reverse_charge_nicht_bestaetigt",
  message:
    "Die UID ist nicht über VIES bestätigt. Reverse Charge ist deshalb nicht möglich.",
} as const;
