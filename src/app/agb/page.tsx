import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";

// Platzhalter: Der Text kommt von UncutTV aus einem geprüften Muster. Bis dahin ist
// die Seite nirgends verlinkt, steht nicht in der Sitemap und ist für Suchmaschinen gesperrt.
export const metadata = {
  title: "AGB — UNCUTTV",
  robots: { index: false, follow: false },
};

export default function AgbPage() {
  return (
    <div className="min-h-screen bg-[#0a0a0a]">
      <Navbar />
      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <h1 className="border-l-4 border-[#c0392b] pl-4 text-lg font-black text-white sm:text-2xl sm:tracking-[0.1em] md:text-3xl md:tracking-[0.15em]">
          ALLGEMEINE GESCHÄFTSBEDINGUNGEN
        </h1>
        <div className="mt-8 space-y-6 text-sm leading-relaxed text-white/70">
          <p>Der Text folgt.</p>
        </div>
      </main>
      <Footer />
    </div>
  );
}
