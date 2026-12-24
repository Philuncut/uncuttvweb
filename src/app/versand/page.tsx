import Link from "next/link";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { formatPrice } from "@/lib/format-price";
import {
  GRATISVERSAND_AB_EUR,
  LIEFERZEIT,
  ZAHLUNGSARTEN,
  ladeVersandTabelle,
  type VersandTabelle,
  type VersandZeile,
} from "@/lib/versand-info";

export const metadata = {
  title: "Versand & Lieferung — UNCUTTV",
};

// Die Seite entsteht alle zehn Minuten neu; die Zonen selbst merkt sich der Abruf eine
// Stunde. So heilt eine Seite ohne Preise (Shop kurz nicht erreichbar) schnell aus.
export const revalidate = 600;

function Preis({ zeile }: { zeile: VersandZeile }) {
  return (
    <>
      {zeile.arten.map((a, i) => (
        <span key={`${a.name}-${i}`} className="block">
          {zeile.arten.length > 1 ? `${a.name}: ` : ""}
          {a.preis === null ? "wird in der Kasse berechnet" : formatPrice(a.preis)}
        </span>
      ))}
    </>
  );
}

function Tabelle({ zeilen, lieferzeit }: { zeilen: VersandZeile[]; lieferzeit: string }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-white/20 text-xs uppercase tracking-wider text-white/50">
            <th className="py-2 pr-4 font-bold">Land</th>
            <th className="py-2 pr-4 font-bold">Versandkosten</th>
            <th className="py-2 font-bold">Lieferzeit</th>
          </tr>
        </thead>
        <tbody>
          {zeilen.map((z) => (
            <tr key={z.code ?? z.land} className="border-b border-white/10 align-top">
              <td className="py-2 pr-4 text-white">{z.land}</td>
              <td className="py-2 pr-4">
                <Preis zeile={z} />
              </td>
              <td className="py-2">{lieferzeit}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function VersandPage() {
  let tabelle: VersandTabelle | null = null;
  try {
    tabelle = await ladeVersandTabelle();
  } catch (err) {
    console.error("[versand] Zonen nicht lesbar", err);
  }

  return (
    <div className="min-h-screen bg-[#0a0a0a]">
      <Navbar />
      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <h1 className="border-l-4 border-[#c0392b] pl-4 text-lg font-black text-white sm:text-2xl sm:tracking-[0.1em] md:text-3xl md:tracking-[0.15em]">
          VERSAND &amp; LIEFERUNG
        </h1>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-white/70">
          <section>
            <h2 className="mb-2 text-base font-bold text-white">Versandkosten</h2>
            <p>
              Alle Preise im Shop verstehen sich inklusive Mehrwertsteuer, zuzüglich
              der folgenden Versandkosten. Die Versandkosten gelten je Bestellung und
              sind Endpreise. Den genauen Betrag zeigt die Kasse, bevor du bestellst.
            </p>
            {!tabelle && (
              <p className="mt-3 text-white">
                Die Versandkosten können gerade nicht geladen werden. Die Kasse zeigt
                sie dir für dein Land, bevor du bestellst.
              </p>
            )}
          </section>

          {tabelle && tabelle.atDe.length > 0 && (
            <section>
              <h2 className="mb-2 text-base font-bold text-white">
                Österreich und Deutschland
              </h2>
              <Tabelle zeilen={tabelle.atDe} lieferzeit={LIEFERZEIT.atDe} />
              <p className="mt-3">
                Ab {formatPrice(GRATISVERSAND_AB_EUR)} Warenwert liefern wir nach
                Österreich und Deutschland versandkostenfrei. In alle anderen Länder
                gibt es keinen kostenlosen Versand.
              </p>
            </section>
          )}

          {tabelle && tabelle.eu.length > 0 && (
            <section>
              <h2 className="mb-2 text-base font-bold text-white">Übrige EU-Länder</h2>
              <Tabelle zeilen={tabelle.eu} lieferzeit={LIEFERZEIT.eu} />
            </section>
          )}

          {tabelle && tabelle.weitere.length > 0 && (
            <section>
              <h2 className="mb-2 text-base font-bold text-white">Länder außerhalb der EU</h2>
              <Tabelle zeilen={tabelle.weitere} lieferzeit={LIEFERZEIT.rest} />
              <p className="mt-3">
                Bei Lieferungen in Länder außerhalb der EU können Zölle,
                Einfuhrabgaben und Gebühren anfallen, die im Zielland erhoben werden.
              </p>
            </section>
          )}

          <section>
            <h2 className="mb-2 text-base font-bold text-white">Lieferländer</h2>
            <p>
              Wir liefern in die oben genannten Länder.
              {tabelle && tabelle.restDerWelt.length > 0
                ? ` In alle übrigen Länder kostet der Versand ${tabelle.restDerWelt
                    .map((a) => (a.preis === null ? "laut Kasse" : formatPrice(a.preis)))
                    .join(" bzw. ")}.`
                : " Ist dein Land nicht dabei, ist eine Bestellung über die Kasse nicht möglich."}{" "}
              Für eine Lieferung in ein anderes Land schreib uns bitte an{" "}
              <a href="mailto:office@uncuttv.at" className="text-[#c0392b] hover:underline">
                office@uncuttv.at
              </a>
              .
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-base font-bold text-white">Lieferzeit</h2>
            <p>
              Österreich und Deutschland: {LIEFERZEIT.atDe}. Übrige EU-Länder:{" "}
              {LIEFERZEIT.eu}. Länder außerhalb der EU: {LIEFERZEIT.rest}. Die
              Lieferzeit gilt ab Zahlungseingang. Bei Vorbestellungen gilt sie ab dem
              Tag, an dem der Artikel erscheint.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-base font-bold text-white">Zahlungsarten</h2>
            <ul className="list-disc pl-5">
              {ZAHLUNGSARTEN.map((z) => (
                <li key={z}>{z}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="mb-2 text-base font-bold text-white">Widerruf und Rückgabe</h2>
            <p>
              Alles zum Widerrufsrecht steht unter{" "}
              <Link href="/rueckerstattung" className="text-[#c0392b] hover:underline">
                Rückerstattung &amp; Rückgabe
              </Link>
              .
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
