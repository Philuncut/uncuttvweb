import { NextResponse } from "next/server";
import { RC_ABGELEHNT, reverseChargeBestaetigt } from "@/lib/rc-nachweis";
import { stripe } from "@/lib/stripe";

type Body = {
  paymentIntentId?: string;
  isReverseCharge?: boolean;
};

/**
 * Attach Reverse Charge flag to a PaymentIntent before confirmation
 * (so sync-order can recover it from Stripe after redirect-only flows).
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Body;
    const id = body.paymentIntentId?.trim();
    if (!id || !id.startsWith("pi_")) {
      return NextResponse.json({ error: "Ungültige paymentIntentId." }, { status: 400 });
    }

    const isRc = body.isReverseCharge === true;
    // Auch hier gilt: Reverse Charge nur mit dem Nachweis aus der VIES-Prüfung.
    if (isRc && !(await reverseChargeBestaetigt())) {
      return NextResponse.json(RC_ABGELEHNT, { status: 403 });
    }

    const existing = await stripe.paymentIntents.retrieve(id);
    const prev = existing.metadata ?? {};

    await stripe.paymentIntents.update(id, {
      metadata: {
        ...prev,
        is_reverse_charge: isRc ? "true" : "false",
        vies_audit: "",
      },
    });

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[payment-intent-meta]", e);
    const message =
      e instanceof Error ? e.message : "PaymentIntent-Update fehlgeschlagen.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
