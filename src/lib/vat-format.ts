/**
 * Formatprüfung von UID-Nummern (ohne VIES), für alle 27 EU-Länder und die Schweiz.
 * Großschreibung, Leerzeichen werden vor dem Vergleich entfernt.
 *
 * Das Format sagt nur, ob die Nummer so aussehen kann. Ob sie gültig ist, prüft
 * der Server über VIES (`src/lib/vies.ts`); erst das erlaubt Reverse Charge.
 */

function normalizeVat(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

/** Exported for server-side checkout (same normalization as `validateEuVatFormat`). */
export function normalizeEuVat(raw: string): string {
  return normalizeVat(raw);
}

/**
 * Muster je Land. Griechenland führt in der UID das Kürzel EL, nicht GR.
 * Quelle der Formate: Angaben der EU-Kommission zu VIES.
 */
const VAT_PATTERNS: Array<{ prefix: string; pattern: RegExp }> = [
  { prefix: "CHE", pattern: /^CHE\d{9}(MWST|TVA|IVA)?$/ },
  { prefix: "AT", pattern: /^ATU\d{8}$/ },
  { prefix: "BE", pattern: /^BE[01]?\d{9}$/ },
  { prefix: "BG", pattern: /^BG\d{9,10}$/ },
  { prefix: "CY", pattern: /^CY\d{8}[A-Z]$/ },
  { prefix: "CZ", pattern: /^CZ\d{8,10}$/ },
  { prefix: "DE", pattern: /^DE\d{9}$/ },
  { prefix: "DK", pattern: /^DK\d{8}$/ },
  { prefix: "EE", pattern: /^EE\d{9}$/ },
  { prefix: "EL", pattern: /^EL\d{9}$/ },
  { prefix: "ES", pattern: /^ES[A-Z0-9]\d{7}[A-Z0-9]$/ },
  { prefix: "FI", pattern: /^FI\d{8}$/ },
  { prefix: "FR", pattern: /^FR[A-HJ-NP-Z0-9]{2}\d{9}$/ },
  { prefix: "HR", pattern: /^HR\d{11}$/ },
  { prefix: "HU", pattern: /^HU\d{8}$/ },
  { prefix: "IE", pattern: /^IE(\d{7}[A-Z]{1,2}|\d[A-Z+*]\d{5}[A-Z])$/ },
  { prefix: "IT", pattern: /^IT\d{11}$/ },
  { prefix: "LT", pattern: /^LT(\d{9}|\d{12})$/ },
  { prefix: "LU", pattern: /^LU\d{8}$/ },
  { prefix: "LV", pattern: /^LV\d{11}$/ },
  { prefix: "MT", pattern: /^MT\d{8}$/ },
  { prefix: "NL", pattern: /^NL\d{9}B\d{2}$/ },
  { prefix: "PL", pattern: /^PL\d{10}$/ },
  { prefix: "PT", pattern: /^PT\d{9}$/ },
  { prefix: "RO", pattern: /^RO\d{2,10}$/ },
  { prefix: "SE", pattern: /^SE\d{12}$/ },
  { prefix: "SI", pattern: /^SI\d{8}$/ },
  { prefix: "SK", pattern: /^SK\d{10}$/ },
];

export function validateEuVatFormat(raw: string): boolean {
  const v = normalizeVat(raw);
  if (!v) return false;
  for (const { prefix, pattern } of VAT_PATTERNS) {
    if (v.startsWith(prefix) && pattern.test(v)) return true;
  }
  return false;
}

/** Kürzel, das eine UID für dieses Land trägt (Griechenland: EL). */
export function uidKuerzelFuerLand(countryIso2: string): string {
  const c = countryIso2.trim().toUpperCase();
  return c === "GR" ? "EL" : c;
}
