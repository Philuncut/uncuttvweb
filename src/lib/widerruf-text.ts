/**
 * Widerrufsbelehrung und Rückgabe: der eine gültige Text, wortgleich wie bisher auf
 * /rueckerstattung, am 25.12.2026 um den Satz des gesetzlichen Musters zum
 * Muster-Widerrufsformular ergänzt. Die Seite und die Bestellbestätigung lesen ihn von hier, damit
 * es keine zweite Fassung gibt.
 *
 * Wortlaut nur mit rechtlicher Prüfung ändern. `{mail}` steht für die verlinkte
 * E-Mail-Adresse, ein Zeilenumbruch im Text für einen Umbruch in der Anzeige.
 */

export const UNTERNEHMEN = {
  name: "UncutTV GmbH",
  anschrift: "Kalchgruben 4/11, 6094 Axams, Österreich",
  email: "office@uncuttv.at",
} as const;

export type WiderrufAbschnitt = { titel: string; absaetze: string[] };

const ZB = "z.\u00a0B.";

export const WIDERRUF_ABSCHNITTE: WiderrufAbschnitt[] = [
  {
    titel: "1. Widerrufsrecht",
    absaetze: [
      "Sie haben das Recht, binnen 14 Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen. Die Widerrufsfrist beträgt 14 Tage ab dem Tag, an dem Sie oder ein von Ihnen benannter Dritter, der nicht der Beförderer ist, die Waren in Besitz genommen haben.",
      `Um Ihr Widerrufsrecht auszuüben, müssen Sie uns mittels einer eindeutigen Erklärung (${ZB} E-Mail) über Ihren Entschluss, diesen Vertrag zu widerrufen, informieren:`,
      "UncutTV GmbH, Kalchgruben 4/11, 6094 Axams, Österreich\nE-Mail: {mail}",
      "Sie können dafür das beigefügte Muster-Widerrufsformular verwenden, das jedoch nicht vorgeschrieben ist.",
      "Zur Wahrung der Widerrufsfrist reicht es aus, dass Sie die Mitteilung über die Ausübung des Widerrufsrechts vor Ablauf der Widerrufsfrist absenden.",
    ],
  },
  {
    titel: "2. Folgen des Widerrufs",
    absaetze: [
      "Wenn Sie diesen Vertrag widerrufen, haben wir Ihnen alle Zahlungen, die wir von Ihnen erhalten haben, einschließlich der Lieferkosten (mit Ausnahme der zusätzlichen Kosten, die sich daraus ergeben, dass Sie eine andere Art der Lieferung als die von uns angebotene, günstigste Standardlieferung gewählt haben), unverzüglich und spätestens binnen 14 Tagen ab dem Tag zurückzuzahlen, an dem die Mitteilung über Ihren Widerruf dieses Vertrags bei uns eingegangen ist.",
      "Für die Rückzahlung verwenden wir dasselbe Zahlungsmittel, das Sie bei der ursprünglichen Transaktion eingesetzt haben, es sei denn, mit Ihnen wurde ausdrücklich etwas anderes vereinbart. In keinem Fall werden Ihnen wegen dieser Rückzahlung Entgelte berechnet.",
      "Wir können die Rückzahlung verweigern, bis wir die Waren wieder zurückerhalten haben oder bis Sie den Nachweis erbracht haben, dass Sie die Waren zurückgesandt haben, je nachdem, welches der frühere Zeitpunkt ist.",
    ],
  },
  {
    titel: "3. Rücksendung",
    absaetze: [
      "Sie haben die Waren unverzüglich und in jedem Fall spätestens binnen 14 Tagen ab dem Tag, an dem Sie uns über den Widerruf dieses Vertrags unterrichten, an uns zurückzusenden oder zu übergeben. Die Frist ist gewahrt, wenn Sie die Waren vor Ablauf der Frist von 14 Tagen absenden.",
      "Sie tragen die unmittelbaren Kosten der Rücksendung der Waren.",
      "Sie müssen für einen etwaigen Wertverlust der Waren nur aufkommen, wenn dieser Wertverlust auf einen zur Prüfung der Beschaffenheit, Eigenschaften und Funktionsweise der Waren nicht notwendigen Umgang mit ihnen zurückzuführen ist.",
    ],
  },
  {
    titel: "4. Ausschluss des Widerrufsrechts",
    absaetze: [
      `Das Widerrufsrecht besteht nicht bei Verträgen zur Lieferung versiegelter Waren (${ZB} Blu-rays, DVDs), die aus Gründen des Gesundheitsschutzes oder der Hygiene nicht zur Rückgabe geeignet sind, wenn ihre Versiegelung nach der Lieferung entfernt wurde.`,
    ],
  },
  {
    titel: "5. Beschädigte oder fehlerhafte Ware",
    absaetze: [
      "Sollten Sie eine beschädigte oder fehlerhafte Ware erhalten, kontaktieren Sie uns bitte umgehend unter {mail} mit einer Beschreibung des Problems und Fotos. Wir werden uns schnellstmöglich um eine Lösung bemühen (Ersatzlieferung oder Rückerstattung).",
    ],
  },
  {
    titel: "6. Kontakt",
    absaetze: [
      "Bei Fragen zu Rücksendungen und Erstattungen wenden Sie sich bitte an:",
      "UncutTV GmbH\nKalchgruben 4/11, 6094 Axams, Österreich\nE-Mail: {mail}",
    ],
  },
];

/** Die eigentliche Widerrufsbelehrung (Abschnitte 1 bis 4), wie sie in die Bestellmail gehört. */
export const WIDERRUFSBELEHRUNG = WIDERRUF_ABSCHNITTE.slice(0, 4);

/**
 * Muster-Widerrufsformular: der gesetzliche Wortlaut (Anhang I Teil B zum FAGG,
 * gleichlautend Anhang I Teil B der Richtlinie 2011/83/EU). Eingesetzt ist nur, was
 * das Muster dem Unternehmer zum Einsetzen vorgibt: Name, Anschrift, E-Mail-Adresse.
 */
export const MUSTER_FORMULAR = {
  titel: "Muster-Widerrufsformular",
  einleitung:
    "(Wenn Sie den Vertrag widerrufen wollen, dann füllen Sie bitte dieses Formular aus und senden Sie es zurück.)",
  an: `An ${UNTERNEHMEN.name}, ${UNTERNEHMEN.anschrift}, E-Mail: ${UNTERNEHMEN.email}:`,
  erklaerung:
    "Hiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag über den Kauf der folgenden Waren (*)/die Erbringung der folgenden Dienstleistung (*)",
  /** Felder zum Ausfüllen, in der Reihenfolge des Musters. */
  felder: [
    "Bestellt am (*)/erhalten am (*)",
    "Name des/der Verbraucher(s)",
    "Anschrift des/der Verbraucher(s)",
    "Unterschrift des/der Verbraucher(s) (nur bei Mitteilung auf Papier)",
    "Datum",
  ],
  fussnote: "(*) Unzutreffendes streichen.",
} as const;

export const MUSTER_FORMULAR_PFAD = "/widerrufsformular";
export const MUSTER_FORMULAR_PDF_PFAD = "/muster-widerrufsformular.pdf";
export const MUSTER_FORMULAR_PDF_NAME = "Muster-Widerrufsformular.pdf";
