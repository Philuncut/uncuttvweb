import { NextResponse } from "next/server";
import { getCartPersistAuth } from "@/lib/cart-persist-auth";
import { newsletterQuelle, requestNewsletterSignup } from "@/lib/newsletter";
import { setNewsletterSubscribedCustomerMeta } from "@/lib/newsletter-customer-meta";

/**
 * POST /api/newsletter/subscribe -- Body {"email", "website", "language", "quelle"}.
 *
 * "language" ("de" | "en") und "quelle" (shop-footer, shop-banner,
 * shop-warenkorb, shop-kasse) gehen an den eigenen Newsletter-Dienst
 * (lib/newsletter.ts). Der verschickt die Bestätigungsmail (Double-Opt-in)
 * und nach dem Klick die Willkommensmail.
 *
 * Antwort: { success: true, pending: true, doubleOptIn: true } heißt
 * "Bestätigungsmail ist unterwegs", nicht "angemeldet". Die Aufrufer
 * (Newsletter-Block, Handy-Banner, Warenkorb, Kasse) lesen "success"; die
 * Kasse zeigt wegen doubleOptIn "bitte bestätigen". { success: false, error }
 * sonst. Ob es die Adresse schon gibt, verrät die Antwort nicht.
 *
 * "website" ist das Honeypot-Feld: unsichtbar im Formular, Menschen lassen
 * es leer. Steht etwas drin, tun wir so, als wäre alles gut, und rufen
 * den Dienst gar nicht erst.
 *
 * Grenze je IP: ein kleiner Zähler im Speicher der Instanz.
 */
const LIMIT = 5;
const WINDOW_MS = 10 * 60_000;
const counts = new Map<string, { n: number; until: number }>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = counts.get(ip);
  if (!entry || entry.until < now) {
    counts.set(ip, { n: 1, until: now + WINDOW_MS });
    return false;
  }
  entry.n += 1;
  return entry.n > LIMIT;
}

/**
 * Angemeldete Kunden: Vermerk am WooCommerce-Konto, damit der Shop den
 * Newsletter-Hinweis nicht mehr zeigt. Er wird wie bisher beim Absenden
 * gesetzt, nicht erst nach der Bestätigung: der Newsletter-Dienst kennt
 * nur die Adresse und kein WooCommerce-Konto.
 */
async function markNewsletterSubscribedForLoggedInCustomer(): Promise<void> {
  try {
    const auth = await getCartPersistAuth();
    if (!auth) return;
    await setNewsletterSubscribedCustomerMeta(auth.customerId);
  } catch (err) {
    console.error("[Newsletter] WooCommerce meta write failed:", err);
  }
}

export async function POST(request: Request) {
  try {
    const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null;
    if (rateLimited(ip ?? "unbekannt")) {
      return NextResponse.json(
        { success: false, error: "Zu viele Versuche. Bitte später noch einmal." },
        { status: 429 }
      );
    }

    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
      website?: unknown;
      language?: unknown;
      quelle?: unknown;
    } | null;

    if (typeof body?.website === "string" && body.website.trim() !== "") {
      return NextResponse.json({ success: true, pending: true });
    }

    const outcome = await requestNewsletterSignup(body?.email, ip, {
      sprache: body?.language === "en" ? "en" : "de",
      quelle: newsletterQuelle(body?.quelle),
    });

    if (outcome === "sent") {
      await markNewsletterSubscribedForLoggedInCustomer();
      // doubleOptIn: Die Adresse ist erst nach dem Klick in der Mail angemeldet.
      // Die Kasse zeigt dann "bitte bestätigen" statt "angemeldet".
      return NextResponse.json({ success: true, pending: true, doubleOptIn: true });
    }
    if (outcome === "invalid") {
      return NextResponse.json(
        { success: false, error: "Ungültige E-Mail-Adresse." },
        { status: 400 }
      );
    }
    if (outcome === "rate_limited") {
      return NextResponse.json(
        { success: false, error: "Zu viele Versuche. Bitte später noch einmal." },
        { status: 429 }
      );
    }
    if (outcome === "not_configured") {
      console.error("[Newsletter] NEWSLETTER_WEBSITE_KEY fehlt");
    }
    return NextResponse.json(
      { success: false, error: "Anmeldung fehlgeschlagen." },
      { status: 503 }
    );
  } catch (error) {
    console.error("[Newsletter] Error:", error);
    return NextResponse.json(
      { success: false, error: "Anmeldung fehlgeschlagen." },
      { status: 500 }
    );
  }
}
