# EU-Versand: Zonen, Preise, Steuersätze

Stand: 2026-12-24. Ergänzt [versand-oss-diagnose.md](versand-oss-diagnose.md).

## Verlauf

- **10.08.2026:** Wegen der Bevollmächtigtenpflicht der EU-Verpackungsverordnung (PPWR) wurden in
  WooCommerce die Versandzonen aller EU-Länder außer Österreich und Deutschland gelöscht. Die Kasse
  zeigte für diese Länder danach „Versand nicht verfügbar“. Die Steuertabellen blieben stehen.
- **24.12.2026:** Die Pflicht entfällt ab 26.12.2026 für kleine Versender. Die Zonen der 25 EU-Länder
  wurden über die WooCommerce-REST-API auf wp.uncuttv.at neu angelegt. Nicht-EU-Zonen blieben, wie sie
  waren; die USA bleiben gesperrt (`src/lib/blocked-countries.ts`).

Der Stand vor dem 10.08.2026 war nirgends festgehalten. Die Preise unten stammen, wo „belegt“ steht,
aus den Versandkosten alter Bestellungen (01.08.2025 bis 09.08.2026); die übrigen sind neu festgelegt
und nutzen dieselben Preisstufen.

## Zonen

Je Land eine eigene Zone mit genau einer Versandart „Versand“ (Pauschale, `flat_rate`,
`tax_status = none`). Der Betrag ist der Endpreis für den Kunden; die Kasse rechnet den Steueranteil
des Ziellands heraus (`src/lib/woo-vat-split.ts`). Kein Gratisversand in diesen Zonen.

| Preis | Länder | Herkunft |
|---|---|---|
| 12,00 € | BE, FR, NL, PL, FI | belegt |
| 13,90 € | IT | belegt |
| 17,50 € | SE | belegt |
| 20,40 € | ES | belegt |
| 12,00 € | LU, CZ, SK, SI, HU, HR, DK | neu festgelegt |
| 17,50 € | EE, LV, LT, RO, BG, IE, PT | neu festgelegt |
| 20,40 € | GR, CY, MT | neu festgelegt |

Geprüft am 24.12.2026 über die Versandkosten-Schnittstelle der Live-Seite (`/api/shipping-rate`) für
HU, SE, SK, IT, RO, CY sowie AT, DE, CH, GB, JP (unverändert) und US (weiter gesperrt).

Österreich und Deutschland sind unverändert: GLS, Post und „Kostenlose Lieferung über GLS“ ab 90 €
Warenwert. Die Schwelle steht in den beiden Zonen (`min_amount`) und als
`FREE_SHIPPING_THRESHOLD_EUR` in `src/lib/free-shipping-suggestion.ts`; beide Werte müssen gleich sein.

Jede neue Zone enthält genau ein Land, keine kann Österreich oder Deutschland überdecken. Die
Reihenfolge zählt trotzdem an einer Stelle: WooCommerce nimmt die erste passende Zone, und die
bestehende Zone „Asien“ (ganzer Kontinent, 24,39 €) deckt auch Zypern ab. Die Zone „Zypern“ steht
deshalb auf Platz 3, direkt nach Österreich und Deutschland und vor „Asien“ (Platz 13). Stünde sie
dahinter, bekäme Zypern den Asien-Preis. Die übrigen neuen Zonen stehen auf den Plätzen 51 bis 75.

## Steuersätze

Am 24.12.2026 gegen die Liste der EU-Kommission geprüft
(<https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm>, Stand der Seite
13.07.2026). Vier Sätze wichen ab und wurden korrigiert:

| Land | richtig | WooCommerce vorher | Code vorher |
|---|---|---|---|
| Estland | 24 % | 20 % | 22 % |
| Rumänien | 21 % | 19 % | 19 % |
| Finnland | 25,5 % | 24 % | 25,5 % |
| Slowakei | 23 % | 20 % | 23 % |

In WooCommerce wurden die bestehenden Sätze geändert (IDs 8, 9, 23, 24), nicht gelöscht und nicht neu
angelegt: Der Code verweist über `WOO_STANDARD_TAX_RATE_ID_BY_COUNTRY` in `src/lib/eu-vat-rates.ts` auf
diese IDs. Ändert ein Land seinen Satz, sind beide Stellen anzupassen: die Zahl in
`EU_VAT_RATES_PERCENT` und der Satz in WooCommerce → Einstellungen → Steuer → Standardsätze.

## Wieder schließen

Die Zonen der betroffenen Länder in WooCommerce löschen (Einstellungen → Versand). Steuertabellen und
die Länderlisten im Code bleiben dabei unberührt, siehe Abschnitt 7 der Diagnose.
