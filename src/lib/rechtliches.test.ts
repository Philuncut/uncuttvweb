import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { getVatRateForCountry } from "./eu-vat-rates";
import { buildCustomerEmailHtml, buildWiderrufMailHtml } from "./order-confirmation-email";
import { erstelleRcNachweis, leseRcNachweis, rcNachweisPasst } from "./rc-nachweis";
import { isReverseChargeEligible } from "./reverse-charge";
import { createT } from "./translations";
import { uidKuerzelFuerLand, validateEuVatFormat } from "./vat-format";
import { baueVersandTabelle, type RohZone } from "./versand-info";
import { deuteViesAntwort, pruefeVies, viesSpeicherLeeren } from "./vies";
import { MUSTER_FORMULAR, WIDERRUFSBELEHRUNG, WIDERRUF_ABSCHNITTE } from "./widerruf-text";
import { baueWiderrufsformularPdf } from "./widerrufsformular-pdf";

/** Je Land eine UID, die dem Format entspricht (erfunden, nicht vergeben). */
const BEISPIEL_UID: Record<string, string> = {
  AT: "ATU12345678", BE: "BE0123456789", BG: "BG123456789", CY: "CY12345678L",
  CZ: "CZ12345678", DE: "DE123456789", DK: "DK12345678", EE: "EE123456789",
  ES: "ESX1234567X", FI: "FI12345678", FR: "FR12345678901", GR: "EL123456789",
  HR: "HR12345678901", HU: "HU12345678", IE: "IE1234567AB", IT: "IT12345678901",
  LT: "LT123456789", LU: "LU12345678", LV: "LV12345678901", MT: "MT12345678",
  NL: "NL123456789B01", PL: "PL1234567890", PT: "PT123456789", RO: "RO12345678",
  SE: "SE123456789001", SI: "SI12345678", SK: "SK1234567890",
};

describe("UID-Format", () => {
  it("kennt ein Format für alle 27 EU-Länder", () => {
    const laender = Object.keys(BEISPIEL_UID);
    assert.equal(laender.length, 27);
    for (const land of laender) {
      const uid = BEISPIEL_UID[land];
      assert.notEqual(getVatRateForCountry(land), undefined, `${land} ist kein EU-Land der Steuertabelle`);
      assert.ok(uid.startsWith(uidKuerzelFuerLand(land)));
      assert.equal(validateEuVatFormat(uid), true, uid);
      assert.equal(validateEuVatFormat(uid.toLowerCase().replace(/(..)/, "$1 ")), true);
    }
  });

  it("weist falsche Längen und fremde Kürzel ab", () => {
    for (const uid of ["", "DE12345678", "ATU1234567", "HU1234567", "GR123456789", "XX123", "SE12345678900"]) {
      assert.equal(validateEuVatFormat(uid), false, uid);
    }
  });

  it("Reverse Charge kommt für jedes EU-Land außer Österreich in Frage", () => {
    for (const land of Object.keys(BEISPIEL_UID)) {
      const erwartet = land !== "AT";
      assert.equal(
        isReverseChargeEligible({ isWholesale: true, vat: BEISPIEL_UID[land], shippingCountry: land }),
        erwartet,
        land
      );
    }
    assert.equal(isReverseChargeEligible({ isWholesale: false, vat: "IT12345678901", shippingCountry: "IT" }), false);
    assert.equal(isReverseChargeEligible({ isWholesale: true, vat: "DE123456789", shippingCountry: "IT" }), false);
  });
});

describe("VIES", () => {
  it("deutet die Antworten", () => {
    assert.equal(deuteViesAntwort(true, { valid: true }), "gueltig");
    assert.equal(deuteViesAntwort(true, { valid: false }), "ungueltig");
    assert.equal(deuteViesAntwort(true, { actionSucceed: false, errorWrappers: [{ error: "INVALID_INPUT" }] }), "ungueltig");
    for (const fehler of ["MS_UNAVAILABLE", "TIMEOUT", "SERVICE_UNAVAILABLE", "MS_MAX_CONCURRENT_REQ", "GLOBAL_MAX_CONCURRENT_REQ"]) {
      assert.equal(deuteViesAntwort(true, { actionSucceed: false, errorWrappers: [{ error: fehler }] }), "nicht_erreichbar", fehler);
    }
    assert.equal(deuteViesAntwort(false, { valid: true }), "nicht_erreichbar");
    assert.equal(deuteViesAntwort(true, null), "nicht_erreichbar");
    assert.equal(deuteViesAntwort(true, {}), "nicht_erreichbar");
  });

  it("fragt mit Länderkürzel und Nummer, merkt sich Ergebnisse, aber keinen Ausfall", async () => {
    viesSpeicherLeeren();
    const gesendet: string[] = [];
    let antwort: () => Promise<Response> = async () => Response.json({ valid: true });
    const abruf = async (_url: string, init: RequestInit) => {
      gesendet.push(String(init.body));
      return antwort();
    };

    assert.equal(await pruefeVies("el 123456789", abruf), "gueltig");
    assert.deepEqual(JSON.parse(gesendet[0]), { countryCode: "EL", vatNumber: "123456789" });
    assert.equal(await pruefeVies("EL123456789", abruf), "gueltig");
    assert.equal(gesendet.length, 1, "zweite Frage kommt aus dem Speicher");

    antwort = async () => {
      throw new Error("Netz weg");
    };
    assert.equal(await pruefeVies("HU12345678", abruf), "nicht_erreichbar");
    antwort = async () => new Response("kaputt", { status: 502 });
    assert.equal(await pruefeVies("HU12345678", abruf), "nicht_erreichbar");
    antwort = async () => Response.json({ valid: false });
    assert.equal(await pruefeVies("HU12345678", abruf), "ungueltig");
    assert.equal(gesendet.length, 4, "nach einem Ausfall wird wieder gefragt");

    const vorher = gesendet.length;
    assert.equal(await pruefeVies("HU1", abruf), "ungueltig");
    assert.equal(await pruefeVies("CHE123456789", abruf), "ungueltig");
    assert.equal(gesendet.length, vorher, "falsches Format geht nicht an VIES");
  });
});

describe("Nachweis für Reverse Charge", () => {
  const jetzt = Date.UTC(2026, 11, 24, 12, 0, 0);

  it("gilt nur signiert, nicht abgelaufen und passend zum Lieferland", () => {
    process.env.RC_NACHWEIS_SECRET = "nur-fuer-den-test";
    const nachweis = erstelleRcNachweis("it 12345678901", jetzt);
    assert.ok(nachweis);
    assert.equal(leseRcNachweis(nachweis, jetzt), "IT12345678901");
    assert.equal(rcNachweisPasst(nachweis, "IT", jetzt), true);
    assert.equal(rcNachweisPasst(nachweis, "it", jetzt), true);
    assert.equal(rcNachweisPasst(nachweis, "", jetzt), true);
    assert.equal(rcNachweisPasst(nachweis, "FR", jetzt), false);
    assert.equal(rcNachweisPasst(nachweis, "AT", jetzt), false);
    assert.equal(rcNachweisPasst(nachweis, "IT", jetzt + 2 * 60 * 60 * 1000 + 1000), false, "abgelaufen");

    const [inhalt, signatur] = nachweis.split(".");
    const gefaelscht = Buffer.from("FR12345678901|9999999999").toString("base64url");
    assert.equal(leseRcNachweis(`${gefaelscht}.${signatur}`, jetzt), null);
    assert.equal(leseRcNachweis(`${inhalt}.${signatur.slice(0, -2)}xx`, jetzt), null);
    assert.equal(leseRcNachweis("", jetzt), null);
    assert.equal(leseRcNachweis(undefined, jetzt), null);

    const griechisch = erstelleRcNachweis("EL123456789", jetzt);
    assert.equal(rcNachweisPasst(griechisch, "GR", jetzt), true);

    process.env.RC_NACHWEIS_SECRET = "anderer-schluessel";
    assert.equal(leseRcNachweis(nachweis, jetzt), null, "anderer Schlüssel, andere Signatur");
  });

  it("ohne Schlüssel gibt es keinen Nachweis", () => {
    const stripe = process.env.STRIPE_SECRET_KEY;
    delete process.env.RC_NACHWEIS_SECRET;
    // Ein gesetzter Zahlungsschlüssel ersetzt den eigenen Schlüssel nicht.
    process.env.STRIPE_SECRET_KEY = "sk_test_nur_fuer_den_test";
    assert.equal(erstelleRcNachweis("IT12345678901", jetzt), null);
    assert.equal(rcNachweisPasst("irgendwas.irgendwas", "IT", jetzt), false);
    if (stripe) process.env.STRIPE_SECRET_KEY = stripe;
    else delete process.env.STRIPE_SECRET_KEY;
  });
});

describe("Versandtabelle", () => {
  const pauschale = (titel: string, kosten: string, an = true) => ({
    method_id: "flat_rate",
    enabled: an,
    settings: { title: { value: titel }, cost: { value: kosten } },
  });
  const zonen: RohZone[] = [
    { id: 0, name: "Rest", order: 0, locations: [], methods: [pauschale("Versandkostenpauschale", "30", false)] },
    {
      id: 46, name: "Österreich", order: 1, locations: [{ code: "AT", type: "country" }],
      methods: [
        { method_id: "free_shipping", enabled: true, settings: { min_amount: { value: "90" } } },
        pauschale("Post", "5.38"), pauschale("GLS", "4.8"),
      ],
    },
    { id: 47, name: "Deutschland", order: 2, locations: [{ code: "DE", type: "country" }], methods: [pauschale("GLS", "7.8")] },
    { id: 71, name: "Zypern", order: 3, locations: [{ code: "CY", type: "country" }], methods: [pauschale("Versand", "20.4")] },
    { id: 13, name: "Asien", order: 13, locations: [{ code: "AS", type: "continent" }], methods: [pauschale("Versand", "24.39")] },
    { id: 24, name: "Schweiz", order: 24, locations: [{ code: "CH", type: "country" }], methods: [pauschale("Versand", "17.87")] },
    { id: 60, name: "Italien", order: 63, locations: [{ code: "IT", type: "country" }], methods: [pauschale("Versand", "13.9")] },
    { id: 48, name: "Belgien", order: 51, locations: [{ code: "BE", type: "country" }], methods: [pauschale("Versand", "12")] },
    { id: 99, name: "USA", order: 90, locations: [{ code: "US", type: "country" }], methods: [pauschale("Versand", "25")] },
    { id: 98, name: "Leer", order: 91, locations: [{ code: "NO", type: "country" }], methods: [pauschale("Versand", "12", false)] },
    { id: 97, name: "Formel", order: 92, locations: [{ code: "JP", type: "country" }], methods: [pauschale("Versand", "10 + [qty]")] },
  ];
  const t = baueVersandTabelle(zonen, (c) => ({ AT: "Österreich", DE: "Deutschland", CY: "Zypern", CH: "Schweiz", IT: "Italien", BE: "Belgien", JP: "Japan" })[c] ?? c);

  it("ordnet AT und DE, EU und übrige Länder", () => {
    assert.deepEqual(t.atDe.map((z) => z.code), ["AT", "DE"]);
    assert.deepEqual(t.eu.map((z) => z.land), ["Belgien", "Italien", "Zypern"]);
    assert.deepEqual(t.weitere.map((z) => z.land), ["Asien", "Japan", "Schweiz"]);
  });

  it("zeigt die Preise der Zonen, günstigste Versandart zuerst", () => {
    assert.deepEqual(t.atDe[0].arten, [{ name: "GLS", preis: 4.8 }, { name: "Post", preis: 5.38 }]);
    assert.equal(t.atDe[0].gratisAb, 90);
    assert.equal(t.atDe[1].gratisAb, null);
    assert.equal(t.eu.find((z) => z.code === "CY")?.arten[0].preis, 20.4);
    assert.equal(t.eu.find((z) => z.code === "IT")?.gratisAb, null);
    assert.equal(t.weitere.find((z) => z.code === "JP")?.arten[0].preis, null, "Formel statt Zahl");
  });

  it("eine Kontinent-Zone verdeckt spätere Zonen ihrer Länder, wie in der Kasse", () => {
    const mitKontinent = baueVersandTabelle(zonen, (c) => c, { AS: ["CY", "JP", "IN"] });
    const codes = [...mitKontinent.eu, ...mitKontinent.weitere].map((z) => z.code ?? z.land);
    assert.ok(codes.includes("CY"), "Zypern steht vor Asien und behält die eigene Zone");
    assert.ok(codes.includes("Asien"));
    assert.equal(codes.includes("JP"), false, "Japan steht hinter Asien: Es gilt der Asien-Preis");
  });

  it("lässt gesperrte Länder, abgeschaltete Versandarten und die abgeschaltete Restzone weg", () => {
    const alle = [...t.atDe, ...t.eu, ...t.weitere].map((z) => z.code);
    assert.equal(alle.includes("US"), false);
    assert.equal(alle.includes("NO"), false);
    assert.deepEqual(t.restDerWelt, []);
  });
});

describe("Widerruf", () => {
  it("die Belehrung in der Mail ist der Text der Seite, nur für Verbraucher", () => {
    const html = buildWiderrufMailHtml();
    const flach = html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
    for (const abschnitt of WIDERRUFSBELEHRUNG) {
      assert.ok(flach.includes(abschnitt.titel), abschnitt.titel);
      for (const absatz of abschnitt.absaetze) {
        const erster = absatz.split("\n")[0].split("{mail}")[0].replace(/\s+/g, " ").trim();
        assert.ok(flach.includes(erster), erster.slice(0, 40));
      }
    }
    assert.equal(WIDERRUFSBELEHRUNG.length, 4);
    assert.ok(
      flach.includes("Sie können dafür das beigefügte Muster-Widerrufsformular verwenden, das jedoch nicht vorgeschrieben ist.")
    );
    assert.equal(WIDERRUF_ABSCHNITTE.length, 6);
    assert.ok(html.includes("https://uncuttv.at/widerrufsformular"));
    assert.equal(html.includes("{mail}"), false);

    const bestellung = { id: 1, number: "1", total: "10.00", billing: { first_name: "Erika" } };
    const kunde = buildCustomerEmailHtml(bestellung, { pdfAttached: false, orderId: 1, isWholesale: false });
    const haendler = buildCustomerEmailHtml(bestellung, { pdfAttached: false, orderId: 1, isWholesale: true });
    assert.ok(kunde.includes("Widerrufsbelehrung"));
    assert.equal(haendler.includes("Widerrufsbelehrung"), false);
  });

  it("das Formular-PDF ist ein gültig aufgebautes PDF mit dem Mustertext", () => {
    const pdf = baueWiderrufsformularPdf();
    const text = pdf.toString("latin1");
    assert.ok(text.startsWith("%PDF-1.4"));
    assert.ok(text.trimEnd().endsWith("%%EOF"));

    const start = Number(/startxref\n(\d+)\n/.exec(text)?.[1]);
    assert.equal(text.slice(start, start + 4), "xref");
    const eintraege = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    assert.equal(eintraege.length, 7);
    eintraege.forEach((versatz, i) => {
      assert.ok(text.slice(versatz).startsWith(`${i + 1} 0 obj`), `Objekt ${i + 1}`);
    });
    const laenge = Number(/\/Length (\d+)/.exec(text)?.[1]);
    const strom = text.slice(text.indexOf("stream\n") + 7, text.indexOf("\nendstream"));
    assert.equal(strom.length, laenge);

    // Umlaute liegen als Latin-1 im PDF; Klammern sind maskiert.
    assert.ok(text.includes("Muster-Widerrufsformular"));
    assert.ok(text.includes("f\xFCllen Sie bitte dieses Formular aus"));
    assert.ok(text.includes("\\(*\\) Unzutreffendes streichen."));
    assert.ok(text.includes("UncutTV GmbH"));
    assert.equal(MUSTER_FORMULAR.felder.length, 5);
  });
});

describe("Sichtbare Hinweise", () => {
  it("Preishinweis und Kassenhinweis gibt es deutsch und englisch", () => {
    const de = createT("de");
    const en = createT("en");
    assert.equal(`${de("PREIS_HINWEIS_STEUER")} ${de("PREIS_HINWEIS_VERSAND")}`, "inkl. MwSt., zzgl. Versand");
    assert.equal(`${en("PREIS_HINWEIS_STEUER")} ${en("PREIS_HINWEIS_VERSAND")}`, "incl. VAT, plus shipping");
    for (const t of [de, en]) {
      const hinweis = t("CHECKOUT_RECHTSHINWEIS");
      for (const marke of ["{{widerruf}}", "{{datenschutz}}", "{{versand}}"]) {
        assert.ok(hinweis.includes(marke), marke);
      }
    }
  });

  it("die Kasse verlinkt Widerruf, Datenschutz und Versand; /agb ist nirgends verlinkt", () => {
    const kasse = readFileSync(new URL("../components/CheckoutForm.tsx", import.meta.url), "utf8");
    for (const ziel of ['"/rueckerstattung"', '"/datenschutz"', '"/versand"']) {
      assert.ok(kasse.includes(`href: ${ziel}`), ziel);
    }
    const footer = readFileSync(new URL("../components/Footer.tsx", import.meta.url), "utf8");
    assert.ok(footer.includes('href="/versand"'));
    for (const datei of [kasse, footer, readFileSync(new URL("../app/sitemap.ts", import.meta.url), "utf8")]) {
      assert.equal(datei.includes("/agb"), false);
    }
  });
});
