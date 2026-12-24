"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/lib/LanguageContext";
import { createT } from "@/lib/translations";

/**
 * Pflichtangabe an jedem Preis: "inkl. MwSt., zzgl. Versand", "Versand" verlinkt auf /versand.
 *
 * `inLink`: Der Hinweis steht in einer Karte, die selbst schon ein Link ist. Ein Link
 * im Link ist ungültiges HTML, deshalb führt dort ein Element mit Link-Rolle per Klick
 * oder Eingabetaste zur Versandseite, ohne die Karte auszulösen.
 */
export function PreisHinweis({
  inLink = false,
  className = "",
}: {
  inLink?: boolean;
  className?: string;
}) {
  const { language } = useLanguage();
  const t = createT(language);
  const router = useRouter();
  const stil = "underline decoration-white/30 underline-offset-2 hover:text-white/80";

  return (
    <span className={`block text-[11px] font-normal leading-snug text-white/45 ${className}`}>
      {t("PREIS_HINWEIS_STEUER")}{" "}
      {inLink ? (
        <span
          role="link"
          tabIndex={0}
          className={`cursor-pointer ${stil}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            router.push("/versand");
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            e.stopPropagation();
            router.push("/versand");
          }}
        >
          {t("PREIS_HINWEIS_VERSAND")}
        </span>
      ) : (
        <Link href="/versand" className={stil}>
          {t("PREIS_HINWEIS_VERSAND")}
        </Link>
      )}
    </span>
  );
}
