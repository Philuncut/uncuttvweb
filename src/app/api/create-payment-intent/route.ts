import { NextResponse } from "next/server";
import { RC_ABGELEHNT, reverseChargeBestaetigt } from "@/lib/rc-nachweis";
import { isCountryBlocked } from "@/lib/blocked-countries";
import { isWholesaleCountryAllowed } from "@/lib/wholesale-allowed-countries";
import { stripe } from "@/lib/stripe";
import type { CartItem } from "@/lib/CartContext";
import {
  applyFreshPricesToCartItems,
  buildCartSnapshotMetadata,
  cartItemsToCartMeta,
} from "@/lib/cart-items-from-context";
import {
  istHaendlerSitzung,
  pruefeBestellpositionen,
  pruefungAlsFehler,
} from "@/lib/bestellpruefung";
import {
  computePaymentIntentAmount,
  formatPiAmountLog,
} from "@/lib/compute-payment-intent-amount";
import {
  buildVideoUtmOrderMeta,
  type VideoUtmInput,
} from "@/lib/video-utm-server";

interface Body {
  items: CartItem[];
  /** WooCommerce coupon code (plaintext, e.g. welcome10). */
  couponCode?: string;
  customerEmail?: string;
  /** Versand in Cent (>= 0), aus Checkout */
  shippingCents?: number;
  /** EU B2B Reverse Charge — echoed in PI metadata when true (optional). */
  isReverseCharge?: boolean;
  /** Wholesale checkout — combined with taxCountry for net→gross PI amount when not RC. */
  isWholesale?: boolean;
  /** ISO2 shipping/billing country for wholesale net VAT gross-up. */
  taxCountry?: string;
  /** B2C: shipping address on PaymentIntent (incl. state for US/IT/…). */
  shippingForStripe?: {
    name: string;
    line1: string;
    city: string;
    postal_code: string;
    country: string;
    state?: string;
  };
  /** Echoed in PI metadata for success page / receipts (e.g. GLS, Post.at). */
  shippingMethodTitle?: string;
  videoUtm?: VideoUtmInput;
  /** Monotonic client counter — stale responses must not overwrite newer PI amounts. */
  piUpdateSeq?: number;
}

export async function POST(request: Request) {
  try {
    const {
      items: rawItems,
      couponCode,
      customerEmail,
      shippingCents,
      isReverseCharge,
      isWholesale,
      taxCountry,
      shippingForStripe,
      shippingMethodTitle,
      videoUtm,
      piUpdateSeq,
    } = (await request.json()) as Body;

    const videoUtmMeta = await buildVideoUtmOrderMeta(videoUtm);

    const resolvedCountry =
      isWholesale === true
        ? (taxCountry ?? "").trim().toUpperCase()
        : (shippingForStripe?.country ?? "").trim().toUpperCase();

    if (resolvedCountry) {
      if (isCountryBlocked(resolvedCountry)) {
        return NextResponse.json(
          {
            error: "country_blocked",
            message: "Versand in dieses Land ist nicht möglich",
          },
          { status: 403 }
        );
      }
      if (isWholesale === true && !isWholesaleCountryAllowed(resolvedCountry)) {
        return NextResponse.json(
          {
            error: "wholesale_eu_only",
            message: "Wholesale ist nur innerhalb der EU verfügbar",
          },
          { status: 403 }
        );
      }
    }

    // Reverse Charge nur mit Nachweis: VIES hat die UID bestätigt, und sie passt
    // zum Lieferland. Dem Kennzeichen aus dem Browser allein wird nicht geglaubt.
    if (
      isReverseCharge === true &&
      !(await reverseChargeBestaetigt(resolvedCountry))
    ) {
      return NextResponse.json(RC_ABGELEHNT, { status: 403 });
    }

    if (!rawItems || rawItems.length === 0) {
      return NextResponse.json(
        { error: "Warenkorb ist leer." },
        { status: 400 }
      );
    }

    // Vor der Zahlung: Produkte, Größen, Lager, Verkaufszeitraum und Preise
    // frisch aus WooCommerce. Der Betrag der Zahlung entsteht aus den
    // Server-Preisen; geänderte Preise gehen als `repriced` an die Kasse.
    const pruefung = await pruefeBestellpositionen(cartItemsToCartMeta(rawItems), {
      isWholesale: isWholesale === true,
      isReverseCharge: isReverseCharge === true,
      haendlerKonto: await istHaendlerSitzung(),
    });
    if (!pruefung.ok) {
      return NextResponse.json(pruefungAlsFehler(pruefung), { status: 409 });
    }
    const items = applyFreshPricesToCartItems(rawItems, pruefung.items);

    let breakdown;
    try {
      breakdown = await computePaymentIntentAmount({
        items,
        couponCode,
        customerEmail,
        shippingCents,
        isWholesale,
        isReverseCharge,
        taxCountry,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Ungültiger Gutschein";
      return NextResponse.json(
        { error: "invalid_coupon", message },
        { status: 400 }
      );
    }

    const { totalCents, couponMeta, shippingCents: ship } = breakdown;

    if (totalCents < 50) {
      return NextResponse.json(
        { error: "Mindestbestellwert nicht erreicht." },
        { status: 400 }
      );
    }

    const shipAddr = shippingForStripe;
    const metaShipTitle =
      typeof shippingMethodTitle === "string" && shippingMethodTitle.trim()
        ? shippingMethodTitle.trim()
        : isWholesale === true
          ? "Wholesale-Versand"
          : "";
    const metaShipCountry =
      isWholesale === true && taxCountry?.trim()
        ? taxCountry.trim().toUpperCase()
        : shipAddr?.country?.trim()
          ? shipAddr.country.trim().toUpperCase()
          : "";

    const stripeShipping =
      shipAddr &&
      isWholesale !== true &&
      shipAddr.name?.trim() &&
      shipAddr.line1?.trim() &&
      shipAddr.city?.trim() &&
      shipAddr.postal_code?.trim() &&
      shipAddr.country?.trim()
        ? {
            name: shipAddr.name.trim(),
            address: {
              line1: shipAddr.line1.trim(),
              city: shipAddr.city.trim(),
              postal_code: shipAddr.postal_code.trim(),
              country: shipAddr.country.trim().toUpperCase(),
              ...(shipAddr.state?.trim()
                ? { state: shipAddr.state.trim() }
                : {}),
            },
          }
        : undefined;

    const couponMetaRecord = couponMeta as Record<string, string>;
    const cartSnapshotMeta = buildCartSnapshotMetadata(items);

    const paymentIntent = await stripe.paymentIntents.create({
      amount: totalCents,
      currency: "eur",
      automatic_payment_methods: { enabled: true },
      ...(stripeShipping ? { shipping: stripeShipping } : {}),
      metadata: {
        cart_items_count: String(items.length),
        ...cartSnapshotMeta,
        coupon_code: couponMetaRecord.coupon_code ?? "",
        coupon_wc_id: couponMetaRecord.coupon_wc_id ?? "",
        discount_amount_cents: couponMetaRecord.discount_amount_cents ?? "",
        discount_label: couponMetaRecord.discount_label ?? "",
        is_reverse_charge: isReverseCharge === true ? "true" : "false",
        shipping_cents: String(ship),
        is_wholesale: isWholesale === true ? "true" : "false",
        shipping_method_title: metaShipTitle,
        shipping_country: metaShipCountry,
        ...(piUpdateSeq != null && Number.isFinite(piUpdateSeq)
          ? { pi_update_seq: String(piUpdateSeq) }
          : {}),
        ...(videoUtmMeta[0]
          ? { utm_source: String(videoUtmMeta[0].value) }
          : {}),
        ...(videoUtmMeta[1]
          ? { utm_video_id: String(videoUtmMeta[1].value) }
          : {}),
        ...(videoUtmMeta[2]
          ? { utm_video_title: String(videoUtmMeta[2].value) }
          : {}),
      },
    });

    console.log(
      formatPiAmountLog(
        "Created",
        paymentIntent.id,
        breakdown,
        items.length,
        piUpdateSeq
      )
    );

    return NextResponse.json({
      clientSecret: paymentIntent.client_secret,
      amount: totalCents,
      couponCodeApplied: breakdown.couponCodeApplied,
      discountCents: breakdown.discountCents,
      couponRejected: breakdown.couponRejected ?? null,
      repriced: pruefung.repriced,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "PaymentIntent fehlgeschlagen.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
