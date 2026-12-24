import { Fragment } from "react";
import Link from "next/link";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import {
  MUSTER_FORMULAR_PDF_PFAD,
  MUSTER_FORMULAR_PFAD,
  UNTERNEHMEN,
  WIDERRUF_ABSCHNITTE,
} from "@/lib/widerruf-text";

export const metadata = {
  title: "Rückerstattung & Rückgabe — UNCUTTV",
};

/** Absatz aus `widerruf-text.ts` anzeigen: `{mail}` wird zum Link, Zeilenumbruch zu <br />. */
function Absatz({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((zeile, z) => (
        <Fragment key={z}>
          {z > 0 && <br />}
          {zeile.split("{mail}").map((teil, i) => (
            <Fragment key={i}>
              {i > 0 && (
                <a
                  href={`mailto:${UNTERNEHMEN.email}`}
                  className="text-[#c0392b] hover:underline"
                >
                  {UNTERNEHMEN.email}
                </a>
              )}
              {teil}
            </Fragment>
          ))}
        </Fragment>
      ))}
    </>
  );
}

export default function RueckerstattungPage() {
  return (
    <div className="min-h-screen bg-[#0a0a0a]">
      <Navbar />
      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <h1 className="border-l-4 border-[#c0392b] pl-4 text-lg font-black text-white sm:text-2xl sm:tracking-[0.1em] md:text-3xl md:tracking-[0.15em]">
          RÜCKERSTATTUNG &amp; RÜCKGABE
        </h1>

        <div className="mt-8 space-y-6 text-sm leading-relaxed text-white/70">
          {WIDERRUF_ABSCHNITTE.map((abschnitt) => (
            <section key={abschnitt.titel}>
              <h2 className="mb-2 text-base font-bold text-white">{abschnitt.titel}</h2>
              {abschnitt.absaetze.map((text, i) => (
                <p key={i} className={i > 0 ? "mt-2" : undefined}>
                  <Absatz text={text} />
                </p>
              ))}
            </section>
          ))}

          <section>
            <h2 className="mb-2 text-base font-bold text-white">Muster-Widerrufsformular</h2>
            <p>
              <Link href={MUSTER_FORMULAR_PFAD} className="text-[#c0392b] hover:underline">
                Muster-Widerrufsformular ansehen
              </Link>
              {" · "}
              <a href={MUSTER_FORMULAR_PDF_PFAD} className="text-[#c0392b] hover:underline">
                als PDF
              </a>
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
