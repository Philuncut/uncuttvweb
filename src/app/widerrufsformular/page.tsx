import Link from "next/link";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { MUSTER_FORMULAR, MUSTER_FORMULAR_PDF_PFAD } from "@/lib/widerruf-text";

export const metadata = {
  title: "Muster-Widerrufsformular — UNCUTTV",
};

export default function WiderrufsformularPage() {
  return (
    <div className="min-h-screen bg-[#0a0a0a]">
      <Navbar />
      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <h1 className="border-l-4 border-[#c0392b] pl-4 text-lg font-black text-white sm:text-2xl sm:tracking-[0.1em] md:text-3xl md:tracking-[0.15em]">
          MUSTER-WIDERRUFSFORMULAR
        </h1>

        <div className="mt-8 space-y-5 text-sm leading-relaxed text-white/70">
          <p>{MUSTER_FORMULAR.einleitung}</p>
          <p className="text-white">{MUSTER_FORMULAR.an}</p>
          <p>{MUSTER_FORMULAR.erklaerung}</p>
          <div className="h-16 border-b border-white/30" />
          {MUSTER_FORMULAR.felder.map((feld) => (
            <div key={feld}>
              <p>{feld}</p>
              <div className="h-10 border-b border-white/30" />
            </div>
          ))}
          <p className="text-xs">{MUSTER_FORMULAR.fussnote}</p>

          <p className="pt-4">
            <a
              href={MUSTER_FORMULAR_PDF_PFAD}
              className="inline-block border border-[#c0392b] px-5 py-3 text-xs font-bold tracking-[0.15em] text-white transition-colors hover:bg-[#c0392b]"
            >
              FORMULAR ALS PDF
            </a>
          </p>
          <p>
            Die Widerrufsbelehrung steht unter{" "}
            <Link href="/rueckerstattung" className="text-[#c0392b] hover:underline">
              Rückerstattung &amp; Rückgabe
            </Link>
            .
          </p>
        </div>
      </main>
      <Footer />
    </div>
  );
}
