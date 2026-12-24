/**
 * UID-Prüfung über VIES, den Dienst der EU-Kommission. Nur für den Server.
 *
 * Drei Ergebnisse:
 *  - "gueltig":          VIES bestätigt die Nummer. Reverse Charge ist erlaubt.
 *  - "ungueltig":        VIES kennt die Nummer nicht. Kein Reverse Charge.
 *  - "nicht_erreichbar": VIES oder das Register des Landes antwortet nicht. Kein
 *                        Reverse Charge: Die Bestellung läuft mit dem Steuersatz des
 *                        Landes, die Kasse zeigt einen Hinweis. Nie mit 0 % durchlassen.
 */
import { normalizeEuVat, validateEuVatFormat } from "./vat-format";

export type ViesStatus = "gueltig" | "ungueltig" | "nicht_erreichbar";

const VIES_URL =
  "https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number";
const ZEITLIMIT_MS = 8000;
const MERKEN_MS = 10 * 60 * 1000;

type Abruf = (url: string, init: RequestInit) => Promise<Response>;

const gemerkt = new Map<string, { status: ViesStatus; bis: number }>();

/** Nur für Tests. */
export function viesSpeicherLeeren(): void {
  gemerkt.clear();
}

/** Antwort von VIES in eines der drei Ergebnisse übersetzen. */
export function deuteViesAntwort(httpOk: boolean, daten: unknown): ViesStatus {
  if (!httpOk || !daten || typeof daten !== "object") return "nicht_erreichbar";
  const d = daten as {
    valid?: unknown;
    actionSucceed?: unknown;
    errorWrappers?: Array<{ error?: unknown }>;
  };
  if (d.valid === true) return "gueltig";
  if (d.valid === false) return "ungueltig";
  const fehler = Array.isArray(d.errorWrappers)
    ? d.errorWrappers.map((e) => String(e?.error ?? ""))
    : [];
  // VIES lehnt die Eingabe ab: Die Nummer kann es so nicht geben.
  if (fehler.includes("INVALID_INPUT")) return "ungueltig";
  // MS_UNAVAILABLE, TIMEOUT, SERVICE_UNAVAILABLE, MS_MAX_CONCURRENT_REQ und alles Unbekannte.
  return "nicht_erreichbar";
}

export async function pruefeVies(
  uid: string,
  abruf: Abruf = fetch,
  jetzt: number = Date.now()
): Promise<ViesStatus> {
  const v = normalizeEuVat(uid);
  if (!validateEuVatFormat(v) || v.startsWith("CHE")) return "ungueltig";

  const treffer = gemerkt.get(v);
  if (treffer && treffer.bis > jetzt) return treffer.status;

  let status: ViesStatus;
  try {
    const res = await abruf(VIES_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ countryCode: v.slice(0, 2), vatNumber: v.slice(2) }),
      signal: AbortSignal.timeout(ZEITLIMIT_MS),
      cache: "no-store",
    });
    const daten: unknown = await res.json().catch(() => null);
    status = deuteViesAntwort(res.ok, daten);
  } catch {
    status = "nicht_erreichbar";
  }

  // Ein Ausfall wird nicht gemerkt: Der nächste Versuch soll wieder fragen.
  if (status !== "nicht_erreichbar") {
    gemerkt.set(v, { status, bis: jetzt + MERKEN_MS });
  }
  return status;
}
