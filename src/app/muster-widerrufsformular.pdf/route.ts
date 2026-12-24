import { MUSTER_FORMULAR_PDF_NAME } from "@/lib/widerruf-text";
import { baueWiderrufsformularPdf } from "@/lib/widerrufsformular-pdf";

export const dynamic = "force-static";

export function GET() {
  const pdf = baueWiderrufsformularPdf();
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${MUSTER_FORMULAR_PDF_NAME}"`,
      "Cache-Control": "public, max-age=3600",
    },
  });
}
