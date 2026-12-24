/**
 * Versandinformationen für die Seite /versand. Die Preise kommen aus den
 * WooCommerce-Versandzonen, also aus derselben Quelle wie die Kasse.
 */
import { isCountryBlocked } from "./blocked-countries";
import { getVatRateForCountry } from "./eu-vat-rates";
import { FREE_SHIPPING_THRESHOLD_EUR } from "./free-shipping-suggestion";

/**
 * Lieferzeiten ab Zahlungseingang. PLATZHALTER, von UncutTV noch zu bestätigen.
 * Nur hier ändern; die Seite /versand liest diese Werte.
 */
export const LIEFERZEIT = {
  atDe: "2–4 Werktage",
  eu: "4–8 Werktage",
  rest: "auf Anfrage",
} as const;

/** Zahlungsarten der Kasse (siehe `PaymentMethod` in CheckoutForm.tsx). */
export const ZAHLUNGSARTEN = [
  "Kreditkarte",
  "PayPal",
  "Klarna",
  "EPS-Überweisung",
  "Banküberweisung (Vorkasse)",
] as const;

export { FREE_SHIPPING_THRESHOLD_EUR as GRATISVERSAND_AB_EUR };

export type RohZone = {
  id: number;
  name: string;
  order: number;
  locations: Array<{ code: string; type: string }>;
  methods: Array<{
    method_id: string;
    enabled: boolean;
    title?: string;
    settings?: Record<string, { value?: string } | undefined>;
  }>;
};

export type Versandart = {
  name: string;
  /** Endpreis in Euro; `null`, wenn WooCommerce eine Formel statt einer Zahl führt. */
  preis: number | null;
};

export type VersandZeile = {
  /** Anzeigename: Ländername, bei Kontinent- oder Regionszonen der Zonenname. */
  land: string;
  code: string | null;
  arten: Versandart[];
  /** Mindestwarenwert für Gratisversand, falls die Zone ihn anbietet. */
  gratisAb: number | null;
};

export type VersandTabelle = {
  atDe: VersandZeile[];
  eu: VersandZeile[];
  weitere: VersandZeile[];
  /** Gibt es einen Preis für alle Länder ohne eigene Zone? */
  restDerWelt: Versandart[];
};

function zahl(wert: string | undefined): number | null {
  const s = (wert ?? "").trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

function artenDerZone(zone: RohZone): { arten: Versandart[]; gratisAb: number | null } {
  const arten: Versandart[] = [];
  let gratisAb: number | null = null;
  for (const m of zone.methods) {
    if (!m.enabled) continue;
    if (m.method_id === "free_shipping") {
      const ab = zahl(m.settings?.min_amount?.value);
      if (ab !== null && ab > 0) gratisAb = ab;
      continue;
    }
    if (m.method_id !== "flat_rate") continue;
    arten.push({
      name: (m.settings?.title?.value ?? m.title ?? "Versand").trim() || "Versand",
      preis: zahl(m.settings?.cost?.value),
    });
  }
  arten.sort((a, b) => (a.preis ?? Infinity) - (b.preis ?? Infinity));
  return { arten, gratisAb };
}

/**
 * Zonen in die Tabelle der Seite übersetzen. WooCommerce nimmt je Land die erste
 * passende Zone (kleinste Reihenfolge); dieselbe Regel gilt hier, damit die Seite
 * denselben Preis zeigt wie die Kasse.
 */
export function baueVersandTabelle(
  zonen: RohZone[],
  landName: (code: string) => string = (c) =>
    new Intl.DisplayNames(["de"], { type: "region" }).of(c) ?? c,
  /** Länder je Kontinent (WooCommerce-Kürzel, etwa AS), für Zonen über einen ganzen Kontinent. */
  kontinente: Record<string, string[]> = {}
): VersandTabelle {
  const tabelle: VersandTabelle = { atDe: [], eu: [], weitere: [], restDerWelt: [] };
  const vergeben = new Set<string>();
  const sortiert = [...zonen].sort((a, b) => a.order - b.order);

  for (const zone of sortiert) {
    const { arten, gratisAb } = artenDerZone(zone);
    if (zone.id === 0) {
      tabelle.restDerWelt = arten;
      continue;
    }
    if (arten.length === 0) continue;

    const laender = zone.locations
      .filter((o) => o.type === "country")
      .map((o) => o.code.toUpperCase());

    // Eine Kontinent-Zone gilt für alle ihre Länder, die keine frühere Zone haben.
    // Spätere Zonen einzelner Länder dieses Kontinents greifen in der Kasse nie und
    // erscheinen deshalb auch hier nicht.
    for (const o of zone.locations) {
      if (o.type !== "continent") continue;
      for (const code of kontinente[o.code.toUpperCase()] ?? []) vergeben.add(code.toUpperCase());
    }

    if (laender.length === 0) {
      // Kontinent oder Region: als Ganzes mit dem Namen der Zone zeigen.
      tabelle.weitere.push({ land: zone.name, code: null, arten, gratisAb });
      continue;
    }

    for (const code of laender) {
      if (vergeben.has(code) || isCountryBlocked(code)) continue;
      vergeben.add(code);
      const zeile: VersandZeile = { land: landName(code), code, arten, gratisAb };
      if (code === "AT" || code === "DE") tabelle.atDe.push(zeile);
      else if (getVatRateForCountry(code) !== undefined) tabelle.eu.push(zeile);
      else tabelle.weitere.push(zeile);
    }
  }

  const nachName = (a: VersandZeile, b: VersandZeile) => a.land.localeCompare(b.land, "de");
  tabelle.atDe.sort((a, b) => (a.code === "AT" ? -1 : b.code === "AT" ? 1 : 0));
  tabelle.eu.sort(nachName);
  tabelle.weitere.sort(nachName);
  return tabelle;
}

const GLEICHZEITIG = 3;

/** Zonen frisch aus WooCommerce, eine Stunde gemerkt. Wirft, wenn der Shop nicht antwortet. */
export async function ladeVersandTabelle(): Promise<VersandTabelle> {
  const { wooFetch } = await import("./woocommerce");
  const merken = { revalidate: 3600 };
  const zonen = await wooFetch<Array<{ id: number; name: string; order: number }>>(
    "/shipping/zones",
    {},
    merken
  );
  // Ein zweiter Versuch je Abruf, falls der Shop kurz nicht antwortet.
  const hole = async <T>(pfad: string): Promise<T> => {
    try {
      return await wooFetch<T>(pfad, {}, merken);
    } catch {
      await new Promise((fertig) => setTimeout(fertig, 800));
      return wooFetch<T>(pfad, {}, merken);
    }
  };
  const ladeZone = async (z: { id: number; name: string; order: number }): Promise<RohZone> => {
    const locations =
      z.id === 0 ? [] : await hole<RohZone["locations"]>(`/shipping/zones/${z.id}/locations`);
    const methods = await hole<RohZone["methods"]>(`/shipping/zones/${z.id}/methods`);
    return { id: z.id, name: z.name, order: z.order, locations, methods };
  };

  // Höchstens drei Zonen zugleich: Bei über 40 Zonen weist der Shop sonst die
  // gleichzeitigen Abrufe mit 503 ab, und die Seite stünde ohne Preise da.
  const roh: RohZone[] = [];
  for (let i = 0; i < zonen.length; i += GLEICHZEITIG) {
    roh.push(...(await Promise.all(zonen.slice(i, i + GLEICHZEITIG).map(ladeZone))));
  }

  const kontinente: Record<string, string[]> = {};
  const kuerzel = new Set(
    roh.flatMap((z) => z.locations.filter((o) => o.type === "continent").map((o) => o.code.toUpperCase()))
  );
  for (const k of kuerzel) {
    const daten = await hole<{ countries?: Array<{ code: string }> }>(
      `/data/continents/${k.toLowerCase()}`
    );
    kontinente[k] = (daten.countries ?? []).map((c) => c.code);
  }
  return baueVersandTabelle(roh, undefined, kontinente);
}
