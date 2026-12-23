/**
 * Newsletter-Anmeldung mit Double-Opt-in beim eigenen Newsletter-Dienst
 * (news.uncuttv.at); dieselbe Liste nutzen uncuttv.app und UncutTV Social.
 *
 * Die Route schickt die Anmeldung an NEWSLETTER_API_URL/newsletter/anmelden.
 * Der Dienst verschickt die Bestätigungsmail und nach der Bestätigung die
 * Willkommensmail. Ghost ist seit dem 24.12.2026 nicht mehr angebunden.
 *
 * Der Dienst bekommt die Anfrage von unserem Server, nicht vom Besucher.
 * Damit seine Grenze je IP trotzdem den Besucher zählt, reichen wir dessen
 * IP in X-Newsletter-Besucher-IP weiter; der Dienst glaubt ihr nur zusammen
 * mit NEWSLETTER_WEBSITE_KEY.
 */

export type NewsletterOutcome =
  | "sent"
  | "invalid"
  | "rate_limited"
  | "unavailable"
  | "not_configured";

/** Woher eine Anmeldung kam. Der Dienst speichert die Kennung als Quelle. */
export const NEWSLETTER_QUELLEN = [
  "shop-footer",
  "shop-banner",
  "shop-warenkorb",
  "shop-kasse",
] as const;
export type NewsletterQuelle = (typeof NEWSLETTER_QUELLEN)[number];
export const NEWSLETTER_QUELLE_STANDARD: NewsletterQuelle = "shop-footer";

/** Nur Kennungen aus der Liste; alles andere wird zum Standard. */
export function newsletterQuelle(raw: unknown): NewsletterQuelle {
  return (NEWSLETTER_QUELLEN as readonly unknown[]).includes(raw)
    ? (raw as NewsletterQuelle)
    : NEWSLETTER_QUELLE_STANDARD;
}

export type NewsletterOptionen = {
  sprache?: "de" | "en";
  quelle?: NewsletterQuelle;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TIMEOUT_MS = 10_000;

/** Anmeldung beim eigenen Newsletter-Dienst (POST /newsletter/anmelden). */
async function signupBeimDienst(
  email: string,
  ip: string | null,
  optionen: NewsletterOptionen
): Promise<NewsletterOutcome> {
  const base = (process.env.NEWSLETTER_API_URL?.trim() || "https://news.uncuttv.at").replace(/\/+$/, "");
  const key = process.env.NEWSLETTER_WEBSITE_KEY?.trim();
  if (!key) return "not_configured";

  let res: Response;
  try {
    res = await fetch(`${base}/newsletter/anmelden`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Newsletter-Website-Key": key,
        ...(ip ? { "X-Newsletter-Besucher-IP": ip } : {}),
      },
      body: JSON.stringify({
        email,
        sprache: optionen.sprache === "en" ? "en" : "de",
        quelle: optionen.quelle ?? NEWSLETTER_QUELLE_STANDARD,
        // Das Honeypot-Feld des Dienstes. Unsere Route hat es schon geprüft.
        website: "",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    console.error("[Newsletter] Dienst nicht erreichbar:", err instanceof Error ? err.message : err);
    return "unavailable";
  }

  if (res.ok) return "sent";
  if (res.status === 400) return "invalid";
  if (res.status === 429) return "rate_limited";
  console.error("[Newsletter] Dienst antwortet", res.status);
  return "unavailable";
}

export async function requestNewsletterSignup(
  rawEmail: unknown,
  ip: string | null,
  optionen: NewsletterOptionen = {}
): Promise<NewsletterOutcome> {
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 254) return "invalid";

  return signupBeimDienst(email, ip, optionen);
}
