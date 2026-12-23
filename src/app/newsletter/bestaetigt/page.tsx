import { redirect } from "next/navigation";

/**
 * Früher das Ziel nach dem Klick auf den Bestätigungslink in der Ghost-Mail.
 * Seit dem 24.12.2026 bestätigt der eigene Newsletter-Dienst auf seiner
 * eigenen Seite (news.uncuttv.at). Alte Links aus Ghost-Mails sollen nicht
 * ins Leere laufen und führen deshalb auf die Startseite.
 */
export const metadata = {
  robots: { index: false, follow: false },
};

export default function NewsletterBestaetigtPage() {
  redirect("/");
}
