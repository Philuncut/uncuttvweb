import { NextResponse } from "next/server";
import { istHaendlerSitzung } from "@/lib/bestellpruefung";
import {
  RC_NACHWEIS_COOKIE,
  RC_NACHWEIS_DAUER_SEKUNDEN,
  erstelleRcNachweis,
} from "@/lib/rc-nachweis";
import { normalizeEuVat, validateEuVatFormat } from "@/lib/vat-format";
import { pruefeVies, type ViesStatus } from "@/lib/vies";

type Body = { vat?: string };

/**
 * UID über VIES prüfen (nur Händlersitzung). Bei "gueltig" entsteht der Nachweis-Cookie,
 * den die Zahlungs- und Bestellrouten für Reverse Charge verlangen; bei jedem anderen
 * Ergebnis wird ein vorhandener Nachweis gelöscht.
 */
export async function POST(request: Request) {
  let status: ViesStatus = "ungueltig";
  let nachweis: string | null = null;

  try {
    if (!(await istHaendlerSitzung())) {
      return NextResponse.json({ error: "nicht_erlaubt" }, { status: 403 });
    }
    const body = (await request.json()) as Body;
    const uid = normalizeEuVat(typeof body.vat === "string" ? body.vat : "");
    if (validateEuVatFormat(uid)) {
      status = await pruefeVies(uid);
      if (status === "gueltig") {
        nachweis = erstelleRcNachweis(uid);
        // Ohne Signaturschlüssel gibt es keinen Nachweis und damit kein Reverse Charge.
        if (!nachweis) status = "nicht_erreichbar";
      }
    }
  } catch {
    status = "nicht_erreichbar";
  }

  const res = NextResponse.json({ status });
  res.cookies.set(RC_NACHWEIS_COOKIE, nachweis ?? "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: nachweis ? RC_NACHWEIS_DAUER_SEKUNDEN : 0,
  });
  return res;
}
