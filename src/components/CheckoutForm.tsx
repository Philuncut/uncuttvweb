"use client";

import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  forwardRef,
  useImperativeHandle,
  type FormEvent,
} from "react";
import { loadStripe, type StripeExpressCheckoutElementConfirmEvent } from "@stripe/stripe-js";
import {
  Elements,
  CardElement,
  ExpressCheckoutElement,
  useStripe,
  useElements,
} from "@stripe/react-stripe-js";
import {
  PayPalScriptProvider,
  PayPalButtons,
  PayPalMessages,
  FUNDING,
} from "@paypal/react-paypal-js";
import { useCart } from "@/lib/CartContext";
import { useRouter } from "next/navigation";
import { createMetaEventId, trackInitiateCheckout } from "@/lib/meta-pixel";
import { normalizeEuVat, validateEuVatFormat } from "@/lib/vat-format";
import { isReverseChargeEligible } from "@/lib/reverse-charge";
import { parsePrice, parseFixedDiscountEuros } from "@/lib/parse-price";
import { formatPrice } from "@/lib/format-price";
import {
  buildCheckoutOrderExtras,
  buildCheckoutShippingBody,
  markCheckoutPiSynced,
  parsePiIdFromClientSecret,
  persistCheckoutSyncPayload,
  type CheckoutShippingForWoo,
  type StoredCheckoutSyncPayload,
} from "@/lib/checkout-order-extras";
import {
  clearMarketingUtmStorage,
  marketingUtmRequestField,
} from "@/lib/marketing-utm";
import { clearVideoUtmStorage, videoUtmRequestField } from "@/lib/video-utm";
import { standardVatFraction } from "@/lib/woo-vat-split";
import { getShippingLogo } from "@/components/ShippingLogos";
import { filterDeAtShippingRatesForDisplay } from "@/lib/filter-de-at-shipping-rates";
import { isCountryBlocked } from "@/lib/blocked-countries";
import { isWholesaleCountryAllowed } from "@/lib/wholesale-allowed-countries";
import { getWorldCountriesForDropdown } from "@/lib/world-countries";
import { FreeShippingTrigger } from "@/components/FreeShippingTrigger";
import { useLanguage } from "@/lib/LanguageContext";
import { createT, formatTranslation } from "@/lib/translations";
import {
  extractPayPalCaptureAmount,
  extractPayPalCaptureId,
  extractPayPalOrderId,
  isValidCheckoutEmail,
  resolvePayPalCheckoutEmail,
} from "@/lib/paypal-capture";
import {
  reportPayPalOrphanAlert,
  reportPayPalOrphanAlertBestEffort,
} from "@/lib/paypal-orphan-alert-client";
import {
  holeOderErzeugeCheckoutKey,
  loescheCheckoutKey,
  leseGemerkteReservierung,
  merkeReservierung,
  vergissReservierung,
} from "@/lib/checkout-key";
import {
  clearPayPalRecoveryRecord,
  listPayPalRecoveryRecords,
  markPayPalRecoveryAlertSent,
  savePayPalRecoveryRecord,
} from "@/lib/paypal-recovery-storage";
import PreOrderMixedShippingBanner from "@/components/PreOrderMixedShippingBanner";
import {
  cartHasMixedPreOrder,
  cartItemsFingerprint,
} from "@/lib/cart-preorder-mixed";
import {
  COUPON_REMOVE_SENTINEL,
  piCouponMatchesUi,
} from "@/lib/compute-payment-intent-amount";
import {
  bereinigeKasse,
  ergaenzeKnappe,
  ergaenzeNamen,
  knappMeldung,
  nichtVerfuegbarMeldung,
  offeneKnappe,
  problemMeldungen,
  type Kassenbereinigung,
  type KassenProblem,
  type KnapperArtikel,
} from "@/lib/kasse-nicht-verfuegbar";

const stripePromise = loadStripe(
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!
);

/** Autofill overrides inside Stripe Elements iframe (Safari :autofill + Chrome -webkit-autofill). */
const stripeInputAutofillStyle = {
  color: "#ffffff !important",
  backgroundColor: "#111111 !important",
  boxShadow: "0 0 0 1000px #111111 inset !important",
  WebkitTextFillColor: "#ffffff !important",
  caretColor: "#ffffff !important",
  transition: "background-color 5000s ease-in-out 0s !important",
} as const;

const stripeInputAutofillSelectors = [
  ".Input:autofill",
  ".Input:-webkit-autofill",
  ".Input:-webkit-autofill:hover",
  ".Input:-webkit-autofill:focus",
  ".Input:-webkit-autofill:active",
  ".Input:-internal-autofill-selected",
] as const;

const stripeInputAutofillRules = Object.fromEntries(
  stripeInputAutofillSelectors.map((selector) => [
    selector,
    stripeInputAutofillStyle,
  ])
) as Record<(typeof stripeInputAutofillSelectors)[number], typeof stripeInputAutofillStyle>;

/** Shared Elements appearance — CardElement iframe + autofill (mobile Safari/Chrome). */
const stripeElementsAppearance = {
  theme: "night" as const,
  variables: {
    colorPrimary: "#c0392b",
    colorBackground: "#000000",
    colorText: "#ffffff",
    colorTextPlaceholder: "#666666",
    colorDanger: "#c0392b",
    fontFamily: "Arial, Helvetica, sans-serif",
    fontSizeBase: "16px",
    borderRadius: "0px",
  },
  rules: {
    ".Input": {
      color: "#ffffff",
      backgroundColor: "#111111",
      border: "none",
      boxShadow: "none",
    },
    ".Input:focus": {
      color: "#ffffff",
      backgroundColor: "#111111",
    },
    ".Input--invalid": {
      color: "#c0392b",
    },
    ...stripeInputAutofillRules,
  },
};

const cardElementStyle = {
  base: {
    color: "#ffffff",
    backgroundColor: "#111111",
    fontSize: "16px",
    fontFamily: "Arial, Helvetica, sans-serif",
    "::placeholder": { color: "#666666" },
    ":autofill": {
      color: "#ffffff",
      backgroundColor: "#111111",
    },
    ":-webkit-autofill": {
      color: "#ffffff",
      backgroundColor: "#111111",
    },
  },
  invalid: { color: "#c0392b" },
} as const;

type PaymentMethod = "card" | "bank" | "paypal" | "klarna" | "eps";

/** Map machine-readable API error codes; leave German message strings as-is. */
/**
 * Länder ohne Pflicht-Bundesland in der Kasse. WooCommerce liefert für AT
 * und DE zwar Bundesländer (/data/countries), verlangt sie aber selbst
 * nicht; Versandzonen und Steuer hängen hier nur am Land.
 */
const STATE_NICHT_NOETIG = new Set(["AT", "DE"]);

function resolveCheckoutApiError(
  error: string | undefined,
  t: (key: string) => string,
  fallbackKey: string
): string {
  if (!error) return t(fallbackKey);
  switch (error) {
    case "country_blocked":
      return t("CHECKOUT_ERROR_COUNTRY_BLOCKED");
    case "wholesale_eu_only":
      return t("CHECKOUT_ERROR_WHOLESALE_EU_ONLY");
    case "shipping_unavailable":
      return t("CHECKOUT_ERROR_SHIPPING_UNAVAILABLE");
    case "invalid_coupon":
      return t("CHECKOUT_INVALID_COUPON");
    default:
      return error;
  }
}

function resolveValidateCouponError(
  data: { error?: string; errorCode?: string },
  t: (key: string) => string
): string {
  if (data.errorCode === "already_used") {
    return t("CHECKOUT_COUPON_ALREADY_USED");
  }
  if (data.error === "Coupon-Service nicht erreichbar") {
    return t("CHECKOUT_COUPON_SERVICE_ERROR");
  }
  return data.error || t("CHECKOUT_INVALID_COUPON");
}

type ClientShipRate = {
  rate_id: string;
  method_id: string;
  name: string;
  price: number;
  instance_id?: number;
};

/* ── Custom Checkbox ── */

function Checkbox({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center border transition-all duration-200"
        style={{
          backgroundColor: checked ? "#c0392b" : "#111",
          borderColor: checked ? "#c0392b" : "#555",
        }}
      >
        {checked && (
          <svg
            className="h-3 w-3 text-white"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={3}
          >
            <path
              strokeLinecap="square"
              strokeLinejoin="miter"
              d="M5 13l4 4L19 7"
            />
          </svg>
        )}
      </button>
      <span className="text-[11px] leading-relaxed text-white/40">
        {children}
      </span>
    </label>
  );
}

/* ── Payment Method Option ── */

function PaymentOption({
  selected,
  onClick,
  label,
  icon,
}: {
  selected: boolean;
  onClick: () => void;
  label: string;
  icon: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full cursor-pointer items-center justify-between p-4 transition-all duration-200"
      style={{
        backgroundColor: "#111",
        border: selected ? "1px solid #c0392b" : "1px solid #333",
        boxShadow: selected
          ? "0 0 12px rgba(192, 57, 43, 0.3), inset 0 0 8px rgba(192, 57, 43, 0.1)"
          : "none",
      }}
    >
      <div className="flex items-center gap-3">
        <div
          className="flex h-4 w-4 items-center justify-center border"
          style={{
            borderColor: selected ? "#c0392b" : "#555",
            backgroundColor: selected ? "#c0392b" : "transparent",
          }}
        >
          {selected && (
            <div className="h-1.5 w-1.5 bg-white" />
          )}
        </div>
        <span className="text-sm font-bold tracking-wider text-white">
          {label}
        </span>
      </div>
      <div className="flex items-center gap-2 text-white/50">{icon}</div>
    </button>
  );
}

/* ── Styled input helpers ── */

function Label({ children }: { children: React.ReactNode }) {
  return (
    <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.1em] text-[#888]">
      {children}
    </label>
  );
}

function Input({
  value,
  onChange,
  onBlur,
  placeholder,
  type = "text",
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  type?: string;
  required?: boolean;
}) {
  return (
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      placeholder={placeholder}
      required={required}
      className="w-full border border-[#333] bg-[#111] px-3 py-3 text-sm text-white placeholder:text-[#555] outline-none focus:border-[#c0392b]"
    />
  );
}

function Select({
  value,
  onChange,
  options,
  required,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  required?: boolean;
  disabled?: boolean;
}) {
  return (
    <select
      value={value}
      required={required}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className="checkout-select w-full border border-[#333] bg-[#111] px-3 py-3 text-sm text-white outline-none focus:border-[#c0392b] disabled:cursor-not-allowed disabled:opacity-50"
    >
      {options.map((o) => (
        <option
          key={o.value || "_empty"}
          value={o.value}
          className="bg-[#111] text-white"
        >
          {o.label}
        </option>
      ))}
    </select>
  );
}

/* ── Payment icons ── */

function CardIcons() {
  return (
    <div className="flex gap-1.5">
      <span className="border border-[#444] px-1.5 py-0.5 text-[9px] font-bold text-white/60">
        VISA
      </span>
      <span className="border border-[#444] px-1.5 py-0.5 text-[9px] font-bold text-white/60">
        MC
      </span>
    </div>
  );
}

function BankIcon() {
  return (
    <svg
      className="h-5 w-5"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={1.5}
    >
      <path
        strokeLinecap="square"
        d="M12 21v-8.25M15.75 21v-8.25M8.25 21v-8.25M3 9l9-6 9 6M4.5 9.75v10.5h15V9.75"
      />
    </svg>
  );
}

function PayPalIcon() {
  return (
    <span className="text-xs font-bold tracking-wider text-[#00457C]">
      Pay<span className="text-[#0079C1]">Pal</span>
    </span>
  );
}

function KlarnaIcon() {
  return (
    <span className="border border-[#FFB3C7] bg-[#FFB3C7] px-2 py-0.5 text-[9px] font-black text-black">
      Klarna.
    </span>
  );
}

function EpsIcon() {
  return (
    <span className="border border-[#444] px-2 py-0.5 text-[9px] font-bold text-white/60">
      eps
    </span>
  );
}

/* ── Order Summary (right column) ── */

type OrderSummaryProps = {
  couponId: string | null;
  couponName: string | null;
  couponDiscount: string | null;
  onCouponApplied: (
    wcId: string,
    code: string,
    name: string,
    display: string
  ) => void;
  onCouponRemoved: () => void;
  subtotal: number;
  /** Wholesale: hide coupon input and applied-coupon UI (B2C unchanged). */
  hideCoupon?: boolean;
  shippingAmount: number;
  shippingLabel: string;
  shippingLoading: boolean;
  shippingError: string | null;
  shippingNoZone: boolean;
  /** Wholesale non–Reverse-Charge: net lines + net shipping + VAT → gross total. */
  wholesaleNonRcTotals?: {
    itemsNet: number;
    shipNet: number;
    vatTotal: number;
    grossTotal: number;
  } | null;
  /** Mobile accordion body: no duplicate title/chrome. */
  variant?: "default" | "embedded";
  /** For usage_limit_per_user pre-check before payment. */
  customerEmail?: string;
};

function computeOrderGrandTotal(
  subtotal: number,
  couponDiscount: string | null,
  hideCoupon: boolean | undefined,
  shippingAmount: number,
  wholesaleNonRcTotals: OrderSummaryProps["wholesaleNonRcTotals"]
): number {
  const effectiveCouponDiscount = hideCoupon ? null : couponDiscount;
  let discountedSubtotal = subtotal;
  if (effectiveCouponDiscount) {
    const percentMatch = effectiveCouponDiscount.match(/(\d+)%/);
    const fixedEuros = parseFixedDiscountEuros(effectiveCouponDiscount);
    if (percentMatch) {
      const discountAmount = subtotal * (parseFloat(percentMatch[1]) / 100);
      discountedSubtotal = subtotal - discountAmount;
    } else if (fixedEuros != null) {
      discountedSubtotal = Math.max(0, subtotal - fixedEuros);
    }
  }
  return wholesaleNonRcTotals
    ? wholesaleNonRcTotals.grossTotal
    : discountedSubtotal + shippingAmount;
}

function OrderSummaryChevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`h-4 w-4 shrink-0 text-white/50 transition-transform duration-300 ease-in-out ${open ? "rotate-180" : ""}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

function MobileOrderSummaryAccordion(props: OrderSummaryProps) {
  const [open, setOpen] = useState(false);
  const { language } = useLanguage();
  const t = useMemo(() => createT(language), [language]);
  const grandTotal = useMemo(
    () =>
      computeOrderGrandTotal(
        props.subtotal,
        props.couponDiscount,
        props.hideCoupon,
        props.shippingAmount,
        props.wholesaleNonRcTotals
      ),
    [
      props.subtotal,
      props.couponDiscount,
      props.hideCoupon,
      props.shippingAmount,
      props.wholesaleNonRcTotals,
    ]
  );

  return (
    <div className="mb-6 border border-[#222] bg-[#111] md:hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="min-w-0 text-sm font-black tracking-[0.15em] text-white">
          {t("BESTELLUNG")}
          <span className="text-white/40"> · </span>
          <span className="text-white">{formatPrice(grandTotal)}</span>
        </span>
        <OrderSummaryChevron open={open} />
      </button>
      <div
        className="grid transition-[grid-template-rows] duration-300 ease-in-out"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <div className="overflow-hidden">
          <div className="border-t border-[#222]">
            <OrderSummary {...props} variant="embedded" />
            <div className="px-4 pb-3">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="w-full cursor-pointer py-2 text-center text-xs tracking-wide text-white/50 transition-colors hover:text-white/80"
              >
                {t("CHECKOUT_ORDER_SUMMARY_CLOSE")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function OrderSummary({
  couponId,
  couponName,
  couponDiscount,
  onCouponApplied,
  onCouponRemoved,
  subtotal,
  hideCoupon,
  shippingAmount,
  shippingLabel,
  shippingLoading,
  shippingError,
  shippingNoZone,
  wholesaleNonRcTotals = null,
  variant = "default",
  customerEmail,
}: OrderSummaryProps) {
  const { language } = useLanguage();
  const t = useMemo(() => createT(language), [language]);
  const effectiveCouponDiscount = hideCoupon ? null : couponDiscount;

  // Calculate discounted subtotal (wholesale: never subtract coupon in math)
  let discountedSubtotal = subtotal;
  let discountAmount = 0;
  if (effectiveCouponDiscount) {
    const percentMatch = effectiveCouponDiscount.match(/(\d+)%/);
    const fixedEuros = parseFixedDiscountEuros(effectiveCouponDiscount);
    if (percentMatch) {
      discountAmount = subtotal * (parseFloat(percentMatch[1]) / 100);
      discountedSubtotal = subtotal - discountAmount;
    } else if (fixedEuros != null) {
      discountAmount = fixedEuros;
      discountedSubtotal = Math.max(0, subtotal - discountAmount);
    }
  }

  const grandTotal = wholesaleNonRcTotals
    ? wholesaleNonRcTotals.grossTotal
    : discountedSubtotal + shippingAmount;
  const { items } = useCart();
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const validate = useCallback(async () => {
    if (!code.trim()) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/validate-coupon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: code.trim(),
          cartTotal: Math.round(subtotal * 100),
          cartItems: items.map((item) => ({
            product_id: Number(item.product.id),
            quantity: Math.max(1, item.quantity),
            price_cents: Math.round(parsePrice(item.product.price) * 100),
          })),
          customerEmail: customerEmail?.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.valid) {
        const display =
          data.displayLabel ??
          (data.percent_off
            ? `−${data.percent_off}%`
            : data.amount_off
              ? `−${data.amount_off}`
              : "");
        onCouponApplied(
          String(data.couponId),
          data.couponCode ?? code.trim().toLowerCase(),
          data.name,
          display
        );
        setCode("");
      } else {
        setError(resolveValidateCouponError(data, t));
      }
    } catch {
      setError(t("CHECKOUT_COUPON_VALIDATE_ERROR"));
    } finally {
      setLoading(false);
    }
  }, [code, items, subtotal, onCouponApplied, customerEmail, t]);

  const embedded = variant === "embedded";

  return (
    <div
      className={
        embedded ? "p-4 pt-3" : "border border-[#222] bg-[#111] p-6"
      }
    >
      {!embedded ? (
        <h2 className="border-l-4 border-[#c0392b] pl-3 text-sm font-black tracking-[0.15em] text-white">
          {t("BESTELLUNG")}
        </h2>
      ) : null}

      <div className={embedded ? "space-y-3" : "mt-4 space-y-3"}>
        {items.map(({ product, quantity, variant }) => {
          const image = product.images[0]?.src;
          const price = parsePrice(product.price || "0");
          return (
            <div
              key={variant?.id ? `${product.id}:${variant.id}` : product.id}
              className="flex items-center gap-3"
            >
              <div className="h-[48px] w-[48px] shrink-0 overflow-hidden bg-[#1a1a1a]">
                {image ? (
                  <img
                    src={image}
                    alt={product.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[10px] text-white/20">
                    —
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="line-clamp-1 text-xs font-bold text-white/80">
                  {product.name}
                </p>
                <p className="text-[10px] text-white/40">
                  {variant?.size ? (
                    <>
                      <span className="font-bold text-[#c0392b]">
                        {t("GROESSE_LABEL")}: {variant.size}
                      </span>
                      {" · "}
                    </>
                  ) : null}
                  {formatTranslation("CHECKOUT_QUANTITY", language, {
                    qty: String(quantity),
                  })}
                </p>
              </div>
              <span className="shrink-0 text-sm font-bold text-white">
                {formatPrice(price * quantity)}
              </span>
            </div>
          );
        })}
      </div>

      <div className="my-4 border-t border-[#222]" />

      {!hideCoupon &&
        (couponId ? (
          <div className="mb-4 flex items-center justify-between bg-[#0a0a0a] px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold tracking-wider text-green-400">
                {couponName}
              </span>
              <span className="text-xs text-green-400/70">{couponDiscount}</span>
            </div>
            <button
              type="button"
              onClick={onCouponRemoved}
              className="cursor-pointer bg-transparent text-xs text-white/30 hover:text-white/60"
            >
              ×
            </button>
          </div>
        ) : (
          <div className="mb-4">
            <div className="flex gap-2">
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && validate()}
                placeholder={t("GUTSCHEIN_PLACEHOLDER")}
                className="flex-1 border border-[#333] bg-[#0a0a0a] px-3 py-2 text-xs text-white placeholder:text-white/30 outline-none focus:border-[#c0392b]"
              />
              <button
                type="button"
                onClick={validate}
                disabled={loading}
                className="shrink-0 cursor-pointer border border-[#c0392b] bg-transparent px-4 py-2 text-[10px] font-bold tracking-wider text-[#c0392b] transition-colors hover:bg-[#c0392b] hover:text-white disabled:opacity-50"
              >
                {loading ? "..." : t("EINLOESEN")}
              </button>
            </div>
            {error && (
              <p className="mt-1 text-[10px] text-[#c0392b]">{error}</p>
            )}
          </div>
        ))}

      <div className="space-y-2">
        {wholesaleNonRcTotals ? (
          <>
            <div className="flex justify-between text-xs text-white/50">
              <span>{t("CHECKOUT_SUBTOTAL_NET")}</span>
              <span>{formatPrice(wholesaleNonRcTotals.itemsNet)}</span>
            </div>
            <div className="flex justify-between text-xs text-white/50">
              <span className="flex flex-col gap-0.5">
                <span>{t("CHECKOUT_SHIPPING_NET")}</span>
                {shippingLabel && !shippingLoading && !shippingError && (
                  <span className="text-[9px] font-normal text-white/35">
                    {shippingLabel}
                  </span>
                )}
              </span>
              <span className="text-right">
                {shippingLoading ? (
                  <span className="text-white/40">{t("CHECKOUT_SHIPPING_CALCULATING")}</span>
                ) : shippingError ? (
                  <span className="text-[10px] text-[#c0392b]">{shippingError}</span>
                ) : shippingNoZone ? (
                  <span className="text-[10px] text-[#c0392b]">
                    {t("CHECKOUT_SHIPPING_UNAVAILABLE")}
                  </span>
                ) : wholesaleNonRcTotals.shipNet === 0 ? (
                  <span className="text-green-400/90">{t("CHECKOUT_FREE_SHIPPING")}</span>
                ) : (
                  formatPrice(wholesaleNonRcTotals.shipNet)
                )}
              </span>
            </div>
            <div className="flex justify-between text-xs text-white/50">
              <span>{t("CHECKOUT_VAT")}</span>
              <span>{formatPrice(wholesaleNonRcTotals.vatTotal)}</span>
            </div>
          </>
        ) : (
          <>
            <div className="flex justify-between text-xs text-white/50">
              <span>{t("ZWISCHENSUMME")}</span>
              <span>{formatPrice(subtotal)}</span>
            </div>
            {effectiveCouponDiscount && discountAmount > 0 && (
              <div className="flex justify-between text-xs text-green-400">
                <span>
                  {formatTranslation("CHECKOUT_DISCOUNT_LABEL", language, {
                    discount: effectiveCouponDiscount,
                  })}
                </span>
                <span>−{formatPrice(discountAmount)}</span>
              </div>
            )}
            <div className="flex justify-between text-xs text-white/50">
              <span className="flex flex-col gap-0.5">
                <span>{t("CHECKOUT_SHIPPING_LINE")}</span>
                {shippingLabel && !shippingLoading && !shippingError && (
                  <span className="text-[9px] font-normal text-white/35">
                    {shippingLabel}
                  </span>
                )}
              </span>
              <span className="text-right">
                {shippingLoading ? (
                  <span className="text-white/40">{t("CHECKOUT_SHIPPING_CALCULATING")}</span>
                ) : shippingError ? (
                  <span className="text-[10px] text-[#c0392b]">{shippingError}</span>
                ) : shippingNoZone ? (
                  <span className="text-[10px] text-[#c0392b]">
                    {t("CHECKOUT_SHIPPING_UNAVAILABLE")}
                  </span>
                ) : shippingAmount === 0 ? (
                  <span className="text-green-400/90">{t("CHECKOUT_FREE_SHIPPING")}</span>
                ) : (
                  formatPrice(shippingAmount)
                )}
              </span>
            </div>
          </>
        )}
        <div className="flex justify-between border-t border-[#222] pt-2">
          <span className="text-sm font-bold tracking-wider text-white/60">
            {wholesaleNonRcTotals ? t("CHECKOUT_TOTAL_GROSS") : t("GESAMT")}
          </span>
          <span className="text-xl font-black text-white">
            {formatPrice(grandTotal)}
          </span>
        </div>
      </div>

      {!embedded ? (
        <>
          <p className="mt-4 text-[10px] text-white/30">
            {t("CHECKOUT_SHIPPING_FOOTER")}
          </p>

          <div className="mt-4 flex items-center gap-2 text-white/30">
            <svg
              className="h-4 w-4 shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="square"
                d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"
              />
            </svg>
            <span className="text-[10px]">{t("SSL_HINWEIS")}</span>
          </div>
        </>
      ) : null}
    </div>
  );
}

/* ── Hinweis: Artikel inzwischen ausverkauft und aus dem Warenkorb entfernt ── */

function NichtVerfuegbarHinweis({
  namen,
  korbLeer,
  className = "",
}: {
  namen: string[];
  korbLeer: boolean;
  className?: string;
}) {
  const { language } = useLanguage();
  if (namen.length === 0) return null;
  return (
    <div
      role="alert"
      className={`border border-[#c0392b] bg-[#c0392b]/10 px-4 py-3 text-left ${className}`}
    >
      <p className="text-sm font-bold text-white">
        {nichtVerfuegbarMeldung(namen, language)}
      </p>
      <p className="mt-1 text-xs text-white/60">
        {createT(language)(
          korbLeer
            ? "CHECKOUT_UNAVAILABLE_CART_EMPTY"
            : "CHECKOUT_UNAVAILABLE_REMOVED"
        )}
      </p>
    </div>
  );
}

/* ── Hinweis: mehr im Warenkorb als noch da ist, mit Knopf "Menge anpassen" ── */

function KnappHinweis({
  artikel,
  mengeImKorb,
  onAnpassen,
  className = "",
}: {
  artikel: KnapperArtikel[];
  mengeImKorb: (a: KnapperArtikel) => number;
  onAnpassen: (a: KnapperArtikel) => void;
  className?: string;
}) {
  const { language } = useLanguage();
  if (artikel.length === 0) return null;
  return (
    <div
      role="alert"
      className={`space-y-4 border border-[#c0392b] bg-[#c0392b]/10 px-4 py-3 text-left ${className}`}
    >
      {artikel.map((a) => (
        <div key={`${a.id}:${a.variation_id ?? 0}`}>
          <p className="text-sm font-bold text-white">
            {knappMeldung(a, language)}
          </p>
          <p className="mt-1 text-xs text-white/60">
            {formatTranslation("CHECKOUT_ITEM_LIMITED_HINT", language, {
              imKorb: String(mengeImKorb(a)),
            })}
          </p>
          <button
            type="button"
            onClick={() => onAnpassen(a)}
            className="mt-3 cursor-pointer bg-[#c0392b] px-4 py-2 text-xs font-bold tracking-[0.1em] text-white transition-colors hover:bg-[#e74c3c]"
          >
            {formatTranslation("CHECKOUT_ADJUST_QTY", language, {
              menge: String(a.verfuegbar),
            })}
          </button>
        </div>
      ))}
    </div>
  );
}

/* ── Inner form (needs Stripe hooks) ── */

/* ── Stable PayPal Button wrapper — prevents re-mount on parent re-renders ── */

function computePayPalOrderTotalEuro({
  totalPrice,
  couponDiscount,
  shippingAmount,
  resolvedOrderTotalEuro,
}: {
  totalPrice: number;
  couponDiscount: string | null;
  shippingAmount: number;
  resolvedOrderTotalEuro?: number | null;
}): number {
  if (
    resolvedOrderTotalEuro != null &&
    Number.isFinite(resolvedOrderTotalEuro)
  ) {
    return resolvedOrderTotalEuro;
  }
  let paypalTotal = totalPrice;
  if (couponDiscount) {
    const pctMatch = couponDiscount.match(/(\d+)%/);
    const fixEuros = parseFixedDiscountEuros(couponDiscount);
    if (pctMatch) paypalTotal = totalPrice * (1 - parseFloat(pctMatch[1]) / 100);
    else if (fixEuros != null) paypalTotal = Math.max(0, totalPrice - fixEuros);
  }
  return paypalTotal + shippingAmount;
}

type CheckoutCustomerSnapshot = {
  email: string;
  firstName: string;
  lastName: string;
  street: string;
  zip: string;
  city: string;
  country: string;
  state: string;
};

function PayPalButtonWrapper({
  totalPrice,
  couponDiscount,
  shippingAmount,
  resolvedOrderTotalEuro,
  onApprove,
  onError,
  onCancel,
  disabled,
  onBeforePayPalCreateOrder,
}: {
  totalPrice: number;
  couponDiscount: string | null;
  /** Brutto-Versand in EUR (nach Rabatt auf Warenkorb addieren) */
  shippingAmount: number;
  /** Wenn gesetzt (z. B. Wholesale AT netto→brutto), dieser Betrag statt totalPrice + Versand + Gutschein. */
  resolvedOrderTotalEuro?: number | null;
  onApprove: (data: Record<string, unknown>, actions: { order?: { capture: () => Promise<Record<string, unknown>> } }) => Promise<void>;
  onError: () => void;
  /** Kunde schließt das PayPal-Fenster, ohne zu zahlen. */
  onCancel?: () => void;
  disabled?: boolean;
  /** Wholesale: block PayPal order creation until company + UID format are valid. */
  onBeforePayPalCreateOrder?: () => Promise<void>;
}) {
  const { language } = useLanguage();
  const t = useMemo(() => createT(language), [language]);

  const paypalScriptOptions = useMemo(
    () => ({
      clientId: process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID || "",
      currency: "EUR",
      intent: "capture" as const,
      enableFunding: "paylater",
      disableFunding:
        "credit,card,bancontact,blik,eps,giropay,ideal,mybank,p24,sepa,sofort,venmo",
      components: "buttons,messages",
      locale: language === "en" ? "en_US" : "de_DE",
    }),
    [language]
  );

  const paypalOrderTotalEuro = useMemo(
    () =>
      computePayPalOrderTotalEuro({
        totalPrice,
        couponDiscount,
        shippingAmount,
        resolvedOrderTotalEuro,
      }),
    [totalPrice, couponDiscount, shippingAmount, resolvedOrderTotalEuro]
  );

  const paypalButtonForceReRender = [
    totalPrice,
    couponDiscount,
    shippingAmount,
    resolvedOrderTotalEuro ?? -1,
    disabled,
    paypalOrderTotalEuro,
  ];

  // Memoize createOrder so PayPal doesn't reinitialize
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const createOrder = useCallback(
    async (_data: any, actions: any) => {
      if (onBeforePayPalCreateOrder) {
        await onBeforePayPalCreateOrder();
      }
      return await actions.order.create({
        intent: "CAPTURE",
        purchase_units: [
          {
            amount: {
              currency_code: "EUR",
              value: paypalOrderTotalEuro.toFixed(2),
            },
            description: t("CHECKOUT_PAYPAL_ORDER_DESCRIPTION"),
          },
        ],
      });
    },
    [paypalOrderTotalEuro, onBeforePayPalCreateOrder, t]
  );

  const paypalButtonStyle = {
    shape: "rect" as const,
    layout: "vertical" as const,
    height: 48,
  };

  return (
    <PayPalScriptProvider options={paypalScriptOptions}>
      <PayPalMessages
        amount={paypalOrderTotalEuro}
        placement="payment"
        style={{ layout: "text", logo: { type: "inline" } }}
        forceReRender={paypalButtonForceReRender}
      />
      <PayPalButtons
        fundingSource={FUNDING.PAYPAL}
        disabled={disabled}
        style={{
          ...paypalButtonStyle,
          color: "gold",
          label: "paypal",
        }}
        createOrder={createOrder}
        onApprove={onApprove}
        onError={onError}
        onCancel={onCancel}
        forceReRender={paypalButtonForceReRender}
      />
      <PayPalButtons
        fundingSource={FUNDING.PAYLATER}
        disabled={disabled}
        style={paypalButtonStyle}
        createOrder={createOrder}
        onApprove={onApprove}
        onError={onError}
        onCancel={onCancel}
        forceReRender={paypalButtonForceReRender}
      />
    </PayPalScriptProvider>
  );
}

const expressCheckoutOptions = {
  buttonType: {
    applePay: "buy" as const,
    googlePay: "buy" as const,
  },
  buttonTheme: {
    applePay: "black" as const,
    googlePay: "black" as const,
  },
  buttonHeight: 48,
  paymentMethods: {
    applePay: "always" as const,
    googlePay: "always" as const,
    paypal: "never" as const,
    link: "never" as const,
    klarna: "never" as const,
  },
};

type StripeCardConfirmResult =
  | { ok: true; paymentIntentId: string }
  | { ok: false; errorMessage: string };

export type StripeClientSecretPaymentHandle = {
  confirmCardPayment: () => Promise<StripeCardConfirmResult>;
};

type StripeClientSecretPaymentProps = {
  clientSecret: string;
  cardBillingDetails: {
    name: string;
    email: string;
    address: {
      line1: string;
      postal_code: string;
      city: string;
      state?: string;
      country: string;
    };
  };
  onExpressProcessing: (processing: boolean) => void;
  onExpressError: (message: string) => void;
  onExpressSuccess: (paymentIntentId: string) => void;
  validateBeforeWalletPay: () => string | null;
  runWholesalePiPreflight: (piId: string | null) => Promise<boolean>;
  buildWalletSyncPayload: (piId: string) => StoredCheckoutSyncPayload;
  t: (key: string) => string;
};

const StripeClientSecretPayment = forwardRef<
  StripeClientSecretPaymentHandle,
  StripeClientSecretPaymentProps
>(function StripeClientSecretPayment(
  {
    clientSecret,
    cardBillingDetails,
    onExpressProcessing,
    onExpressError,
    onExpressSuccess,
    validateBeforeWalletPay,
    runWholesalePiPreflight,
    buildWalletSyncPayload,
    t,
  },
  ref
) {
  const stripe = useStripe();
  const elements = useElements();

  useImperativeHandle(
    ref,
    () => ({
      confirmCardPayment: async (): Promise<StripeCardConfirmResult> => {
        if (!stripe || !elements || !clientSecret) {
          return {
            ok: false,
            errorMessage: t("CHECKOUT_ERROR_PAYMENT_SETUP"),
          };
        }
        const cardElement = elements.getElement(CardElement);
        if (!cardElement) {
          return {
            ok: false,
            errorMessage: t("CHECKOUT_ERROR_CARD_ELEMENT"),
          };
        }
        const { error: stripeError, paymentIntent } =
          await stripe.confirmCardPayment(clientSecret, {
            payment_method: {
              card: cardElement,
              billing_details: cardBillingDetails,
            },
          });
        if (stripeError) {
          return {
            ok: false,
            errorMessage:
              stripeError.message || t("CHECKOUT_ERROR_PAYMENT_FAILED"),
          };
        }
        if (paymentIntent?.status === "succeeded") {
          return { ok: true, paymentIntentId: paymentIntent.id };
        }
        return {
          ok: false,
          errorMessage: t("CHECKOUT_ERROR_PAYMENT_FAILED"),
        };
      },
    }),
    [stripe, elements, clientSecret, cardBillingDetails, t]
  );

  const handleExpressWalletConfirm = useCallback(
    async (event: StripeExpressCheckoutElementConfirmEvent) => {
      if (!stripe || !elements || !clientSecret) return;

      const validationError = validateBeforeWalletPay();
      if (validationError) {
        onExpressError(validationError);
        event.paymentFailed?.({ reason: "fail", message: validationError });
        return;
      }

      onExpressProcessing(true);

      const piId = parsePiIdFromClientSecret(clientSecret);
      if (!(await runWholesalePiPreflight(piId))) {
        const msg = t("CHECKOUT_ERROR_PAYMENT_PREP_FAILED");
        onExpressError(msg);
        event.paymentFailed?.({ reason: "fail", message: msg });
        onExpressProcessing(false);
        return;
      }

      const { error: submitError } = await elements.submit();
      if (submitError) {
        const msg =
          submitError.message || t("CHECKOUT_ERROR_PAYMENT_FAILED");
        onExpressError(msg);
        event.paymentFailed?.({ reason: "fail", message: msg });
        onExpressProcessing(false);
        return;
      }

      if (piId) {
        persistCheckoutSyncPayload(piId, buildWalletSyncPayload(piId));
      }

      const returnUrl = `${window.location.origin}/bestellung/erfolg?method=wallet`;

      const { error: confirmError, paymentIntent } =
        await stripe.confirmPayment({
          elements,
          clientSecret,
          confirmParams: { return_url: returnUrl },
          redirect: "if_required",
        });

      if (confirmError) {
        const msg =
          confirmError.message || t("CHECKOUT_ERROR_PAYMENT_FAILED");
        onExpressError(msg);
        event.paymentFailed?.({ reason: "fail", message: msg });
        onExpressProcessing(false);
        return;
      }

      if (paymentIntent?.status === "succeeded") {
        onExpressSuccess(paymentIntent.id);
        return;
      }

      onExpressProcessing(false);
    },
    [
      stripe,
      elements,
      clientSecret,
      validateBeforeWalletPay,
      runWholesalePiPreflight,
      buildWalletSyncPayload,
      onExpressProcessing,
      onExpressError,
      onExpressSuccess,
      t,
    ]
  );

  return (
    <>
      <div style={{ padding: 0, background: "transparent" }}>
        <ExpressCheckoutElement
          options={expressCheckoutOptions}
          onConfirm={handleExpressWalletConfirm}
        />
      </div>
      <div
        style={{
          borderBottom: "1px solid rgba(255,255,255,0.1)",
          margin: "24px 0",
        }}
      />
    </>
  );
});

function CheckoutInner() {
  const router = useRouter();
  const {
    items,
    totalPrice,
    clearCart,
    applyServerPrices,
    removeFromCart,
    updateQuantity,
  } = useCart();
  const { language } = useLanguage();
  const t = useMemo(() => createT(language), [language]);

  const initiateCheckoutTracked = useRef(false);
  const initiateCheckoutEventIdRef = useRef(createMetaEventId());

  const [email, setEmail] = useState("");
  const [newsletter, setNewsletter] = useState(false);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [street, setStreet] = useState("");
  const [zip, setZip] = useState("");
  const [city, setCity] = useState("");
  const [country, setCountry] = useState("AT");
  const [state, setState] = useState("");
  const [provinceOptions, setProvinceOptions] = useState<
    { code: string; name: string }[]
  >([]);
  const [provinceListLoading, setProvinceListLoading] = useState(false);
  const [checkoutMode, setCheckoutMode] = useState<"unset" | "guest">("unset");
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isWholesale, setIsWholesale] = useState(false);
  const [isNewsletterSubscribed, setIsNewsletterSubscribed] = useState(false);
  // Eigener Newsletter-Dienst: Bestätigungsmail ist unterwegs, angemeldet ist man erst nach dem Klick.
  const [newsletterConfirmPending, setNewsletterConfirmPending] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [company, setCompany] = useState("");
  const [vat, setVat] = useState("");
  const [vatFieldError, setVatFieldError] = useState("");
  /** Ergebnis der VIES-Prüfung für genau diese UID (siehe /api/vat-check). */
  const [viesPruefung, setViesPruefung] = useState<{
    uid: string;
    status: "laeuft" | "gueltig" | "ungueltig" | "nicht_erreichbar";
  } | null>(null);

  useEffect(() => {
    if (initiateCheckoutTracked.current || items.length === 0) return;

    // Meta: content_ids auf die Variante (Größe), wenn die Zeile eine hat.
    const lineItems = items.map((i) => ({
      product_id: (i.variant?.id ?? i.product.id).toString(),
      quantity: i.quantity,
      price: parsePrice(i.product.price || "0"),
    }));
    const eventId = initiateCheckoutEventIdRef.current;

    const fireInitiateCheckout = (withUserData: boolean) => {
      if (initiateCheckoutTracked.current) return;
      initiateCheckoutTracked.current = true;
      void trackInitiateCheckout(
        totalPrice,
        lineItems,
        withUserData
          ? {
              email: email.trim(),
              firstName: firstName.trim(),
              lastName: lastName.trim(),
              city: city.trim() || undefined,
              zip: zip.trim() || undefined,
              state: state.trim() || undefined,
              country: country.trim().toUpperCase() || undefined,
            }
          : undefined,
        eventId
      );
    };

    const hasBilling =
      email.trim().length > 0 &&
      firstName.trim().length > 0 &&
      lastName.trim().length > 0;

    if (hasBilling) {
      fireInitiateCheckout(true);
      return;
    }

    const fallback = window.setTimeout(() => fireInitiateCheckout(false), 8000);
    return () => window.clearTimeout(fallback);
  }, [
    items,
    totalPrice,
    email,
    firstName,
    lastName,
    city,
    zip,
    state,
    country,
  ]);

  const checkoutCustomerRef = useRef<CheckoutCustomerSnapshot>({
    email: "",
    firstName: "",
    lastName: "",
    street: "",
    zip: "",
    city: "",
    country: "AT",
    state: "",
  });
  checkoutCustomerRef.current = {
    email,
    firstName,
    lastName,
    street,
    zip,
    city,
    country,
    state,
  };
  const companyRef = useRef(company);
  companyRef.current = company;
  const vatRef = useRef(vat);
  vatRef.current = vat;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        try {
          const sessionRes = await fetch("/api/auth/session", {
            cache: "no-store",
          });
          if (!cancelled && sessionRes.ok) {
            const s = await sessionRes.json();
            setIsLoggedIn(s.isLoggedIn === true);
            setIsWholesale(s.isWholesale === true);
            setIsNewsletterSubscribed(s.isNewsletterSubscribed === true);
          }
        } catch {
          /* ignore */
        }

        let filledFromProfile = false;
        try {
          const profileRes = await fetch("/api/auth/profile", {
            cache: "no-store",
          });
          if (profileRes.ok) {
            const p = (await profileRes.json()) as {
              email?: string;
              first_name?: string;
              last_name?: string;
              billing?: {
                company?: string;
                vat?: string;
                address_1?: string;
                postcode?: string;
                city?: string;
                country?: string;
                state?: string;
              };
            };
            if (cancelled) return;
            if (p.billing?.company)
              setCompany(String(p.billing.company).trim());
            if (p.billing?.vat)
              setVat(String(p.billing.vat).trim().toUpperCase());
            if (p.email) setEmail(p.email);
            if (p.first_name) setFirstName(p.first_name);
            if (p.last_name) setLastName(p.last_name);
            if (p.billing?.address_1) setStreet(p.billing.address_1);
            if (p.billing?.postcode) setZip(p.billing.postcode);
            if (p.billing?.city) setCity(p.billing.city);
            if (p.billing?.country) setCountry(p.billing.country);
            if (p.billing?.state) setState(String(p.billing.state).trim());
            filledFromProfile = true;
          }
        } catch {
          /* fall through */
        }

        if (!filledFromProfile) {
          try {
            const res = await fetch("/api/auth/me");
            if (!res.ok || cancelled) return;
            const data = await res.json();
            if (cancelled) return;
            if (data.email) setEmail(data.email);
            if (data.firstName) setFirstName(data.firstName);
            if (data.lastName) setLastName(data.lastName);
            if (data.billing?.address_1) setStreet(data.billing.address_1);
            if (data.billing?.postcode) setZip(data.billing.postcode);
            if (data.billing?.city) setCity(data.billing.city);
            if (data.billing?.country) setCountry(data.billing.country);
            if (data.billing?.state) setState(String(data.billing.state).trim());
          } catch {
            /* guest */
          }
        }
      } finally {
        if (!cancelled) {
          setSessionReady(true);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  // Initialise checkout mode from sessionStorage once we know the session state.
  useEffect(() => {
    if (!sessionReady) return;
    if (isLoggedIn || isWholesale) {
      // Logged-in and wholesale users skip the selection step entirely.
      setCheckoutMode("guest");
      return;
    }
    try {
      if (sessionStorage.getItem("checkout_mode") === "guest") {
        setCheckoutMode("guest");
      }
      // else: remains "unset" — card split is shown
    } catch {
      // sessionStorage unavailable — keep "unset" so user sees the cards and chooses actively
    }
  }, [sessionReady, isLoggedIn, isWholesale]);

  const countrySelectOptions = useMemo(
    () =>
      getWorldCountriesForDropdown().map((c) => ({
        value: c.code,
        label: c.name,
      })),
    []
  );

  const validCountryCodes = useMemo(
    () => new Set(countrySelectOptions.map((o) => o.value)),
    [countrySelectOptions]
  );

  useEffect(() => {
    if (!sessionReady) return;
    if (!validCountryCodes.has(country)) {
      setCountry("AT");
    }
  }, [sessionReady, country, validCountryCodes]);

  const countryBlocksCheckout = useMemo(
    () =>
      isCountryBlocked(country) ||
      (isWholesale &&
        !isWholesaleCountryAllowed(country.trim().toUpperCase())),
    [country, isWholesale]
  );

  useEffect(() => {
    let cancelled = false;
    // Österreich und Deutschland brauchen kein Bundesland: WooCommerce
    // führt die Länder zwar mit Bundesländern (seit einer WC-Version auch
    // DE), blendet das Feld in seiner eigenen Kasse aber aus. Ohne Liste
    // wird hier weder gefragt noch verlangt.
    if (STATE_NICHT_NOETIG.has(country.trim().toUpperCase())) {
      setProvinceOptions([]);
      setProvinceListLoading(false);
      return;
    }
    setProvinceListLoading(true);
    setProvinceOptions([]);
    void (async () => {
      try {
        const r = await fetch(
          `/api/woo-states/${encodeURIComponent(country)}`
        );
        const data = (await r.json()) as {
          states?: { code: string; name: string }[];
        };
        if (cancelled) return;
        setProvinceOptions(Array.isArray(data.states) ? data.states : []);
      } catch {
        if (!cancelled) setProvinceOptions([]);
      } finally {
        if (!cancelled) setProvinceListLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [country]);

  useEffect(() => {
    if (provinceListLoading) return;
    if (provinceOptions.length === 0) return;
    if (!state.trim()) return;
    const ok = provinceOptions.some((p) => p.code === state);
    if (!ok) setState("");
  }, [provinceListLoading, provinceOptions, state]);

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("card");

  const [couponId, setCouponId] = useState<string | null>(null);
  const [couponCode, setCouponCode] = useState<string | null>(null);
  const [couponName, setCouponName] = useState<string | null>(null);
  const [couponDiscount, setCouponDiscount] = useState<string | null>(null);
  const [couponNotice, setCouponNotice] = useState<string | null>(null);

  const [clientSecret, setClientSecret] = useState("");
  const [paymentIntentError, setPaymentIntentError] = useState("");
  /** "Preise wurden aktualisiert" -- bleibt stehen, bis der Warenkorb sich wieder ändert. */
  const [priceNotice, setPriceNotice] = useState("");
  const clientSecretRef = useRef(clientSecret);
  clientSecretRef.current = clientSecret;
  const piUpdateSeqRef = useRef(0);
  const stripePiPaymentRef = useRef<StripeClientSecretPaymentHandle>(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");
  const [autoCouponApplied, setAutoCouponApplied] = useState(false);
  const [piCouponSynced, setPiCouponSynced] = useState(true);
  const [couponRemovePending, setCouponRemovePending] = useState(false);
  const [urlCouponPending, setUrlCouponPending] = useState(false);

  const [shipFetchLoading, setShipFetchLoading] = useState(false);
  const [shipResolved, setShipResolved] = useState(false);
  const [shipRate, setShipRate] = useState<number | null>(null);
  const [shipLabel, setShipLabel] = useState("");
  const [shipMethodId, setShipMethodId] = useState("");
  const [shipRateId, setShipRateId] = useState("");
  const [shipInstanceId, setShipInstanceId] = useState<number | undefined>(
    undefined
  );
  const [shipOptions, setShipOptions] = useState<ClientShipRate[]>([]);
  const [shipMultiChoice, setShipMultiChoice] = useState(false);
  const [selectedShipRateId, setSelectedShipRateId] = useState("");
  const selectedShipRateIdRef = useRef(selectedShipRateId);
  selectedShipRateIdRef.current = selectedShipRateId;
  const [shipError, setShipError] = useState<string | null>(null);
  const [shipNoZone, setShipNoZone] = useState(false);
  const [stripeShipCents, setStripeShipCents] = useState<number | null>(null);

  /**
   * Ausverkaufte Artikel: Meldung mit Namen, Zeile raus aus dem Warenkorb.
   * Gilt an allen Stellen, an denen der Server den Bestand prüft (siehe
   * lib/kasse-nicht-verfuegbar.ts).
   *
   * Vorsicht mit der eigenen Reservierung: Hält dieser Tab gerade ein
   * Einzelstück fest oder gibt es eben zurück, meldet der Server den eigenen
   * Artikel als ausverkauft. `reservierungsStandRef` zählt jede Änderung
   * daran; eine Prüfung, die davor losging, entfernt dann nichts.
   */
  const [nichtVerfuegbar, setNichtVerfuegbar] = useState<string[]>([]);
  /** "Nur noch N Stück": Hinweis oben mit Knopf "Menge anpassen". */
  const [knappGemeldet, setKnappGemeldet] = useState<KnapperArtikel[]>([]);
  /** Stößt den Warenkorb-Abgleich neu an, z. B. wenn die Versandabfrage scheitert. */
  const [korbPruefAnstoss, setKorbPruefAnstoss] = useState(0);
  const reservierungsStandRef = useRef(0);
  const freigabeLaeuftRef = useRef<Promise<void> | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const raeumeNichtVerfuegbareAus = useCallback(
    (
      problems: KassenProblem[] | undefined,
      standVorher: number | "sicher"
    ): Kassenbereinigung => {
      const sicher =
        standVorher === "sicher" ||
        (reservierungsStandRef.current === standVorher &&
          leseGemerkteReservierung() === undefined);
      const ergebnis = bereinigeKasse(
        problems,
        itemsRef.current.map((i) => ({
          id: Number(i.product.id),
          variation_id: i.variant?.id,
          name: i.product.name,
        })),
        { ausverkaufteEntfernen: sicher }
      );
      for (const z of ergebnis.entfernen) removeFromCart(z.id, z.variation_id);
      if (ergebnis.nichtVerfuegbar.length > 0) {
        setNichtVerfuegbar((bisher) =>
          ergaenzeNamen(bisher, ergebnis.nichtVerfuegbar)
        );
      }
      if (ergebnis.knapp.length > 0) {
        setKnappGemeldet((bisher) => ergaenzeKnappe(bisher, ergebnis.knapp));
      }
      return ergebnis;
    },
    [removeFromCart]
  );

  // Der Hinweis gilt nur, solange die Menge im Warenkorb wirklich zu hoch ist.
  const knappOffen = useMemo(
    () =>
      offeneKnappe(
        knappGemeldet,
        items.map((i) => ({
          id: Number(i.product.id),
          variation_id: i.variant?.id,
          name: i.product.name,
          qty: i.quantity,
        }))
      ),
    [knappGemeldet, items]
  );

  const mengeImKorb = useCallback(
    (a: KnapperArtikel) =>
      items.find(
        (i) =>
          Number(i.product.id) === a.id &&
          (i.variant?.id ?? 0) === (a.variation_id ?? 0)
      )?.quantity ?? 0,
    [items]
  );

  /**
   * Knopf "Menge auf X anpassen": nur die Menge im Warenkorb. Der geänderte
   * Warenkorb stößt Abgleich, Versandabfrage und Zahlung von selbst neu an.
   */
  const passeMengeAn = useCallback(
    (a: KnapperArtikel) => {
      updateQuantity(a.id, a.verfuegbar, a.variation_id);
      setError("");
      setPaymentIntentError("");
    },
    [updateQuantity]
  );

  useEffect(() => {
    if (!isWholesale) return;
    setCouponId(null);
    setCouponCode(null);
    setCouponName(null);
    setCouponDiscount(null);
    setAutoCouponApplied(false);
    setCouponNotice(null);
  }, [isWholesale]);

  useEffect(() => {
    if (isWholesale && couponId) {
      setCouponId(null);
      setCouponCode(null);
      setCouponName(null);
      setCouponDiscount(null);
      setAutoCouponApplied(false);
      setCouponNotice(null);
    }
  }, [isWholesale, couponId]);

  const applyValidatedCoupon = useCallback(
    (
      data: {
        couponId: number | string;
        couponCode?: string;
        name?: string;
        displayLabel?: string;
        percent_off?: number;
        amount_off?: string;
      },
      fallbackCode: string
    ) => {
      const display =
        data.displayLabel ??
        (data.percent_off
          ? `−${data.percent_off}%`
          : data.amount_off
            ? `−${data.amount_off}`
            : "");
      setCouponId(String(data.couponId));
      setCouponCode(
        (data.couponCode ?? fallbackCode).trim().toLowerCase()
      );
      setCouponName(data.name || fallbackCode);
      setCouponDiscount(display);
      setAutoCouponApplied(true);
      setCouponNotice(null);
      setCouponRemovePending(false);
    },
    []
  );

  // Read ?coupon= from URL and auto-apply (B2C / guest only)
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!sessionReady) return;
    if (isWholesale) return;
    if (items.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const urlCoupon = params.get("coupon");
    if (!urlCoupon?.trim()) return;
    const couponFromUrl = urlCoupon.trim();
    setUrlCouponPending(true);

    async function applyCoupon() {
      try {
        const res = await fetch("/api/validate-coupon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: couponFromUrl,
            cartTotal: Math.round(totalPrice * 100),
            cartItems: items.map((item) => ({
              product_id: Number(item.product.id),
              quantity: Math.max(1, item.quantity),
              price_cents: Math.round(parsePrice(item.product.price) * 100),
            })),
            customerEmail: email.trim() || undefined,
          }),
        });
        const data = await res.json();

        if (data.valid) {
          applyValidatedCoupon(data, couponFromUrl);
        } else if (data.errorCode === "already_used") {
          setCouponNotice(t("CHECKOUT_COUPON_ALREADY_USED"));
          setAutoCouponApplied(false);
        } else {
          setCouponNotice(t("CHECKOUT_COUPON_URL_INVALID"));
          setAutoCouponApplied(false);
        }
      } catch {
        setCouponNotice(t("CHECKOUT_COUPON_VALIDATE_ERROR"));
      } finally {
        setUrlCouponPending(false);
      }
    }
    void applyCoupon();
  }, [
    sessionReady,
    isWholesale,
    items,
    totalPrice,
    email,
    applyValidatedCoupon,
    t,
  ]);

  const couponSyncRequired = useMemo(() => {
    if (isWholesale) return false;
    if (couponRemovePending || urlCouponPending) return true;
    return Boolean(couponCode?.trim());
  }, [isWholesale, couponRemovePending, urlCouponPending, couponCode]);

  useEffect(() => {
    if (!couponSyncRequired) {
      setPiCouponSynced(true);
      return;
    }
    setPiCouponSynced(false);
  }, [couponSyncRequired, couponCode]);

  const itemsKey = items.map((i) => `${i.product.id}:${i.quantity}`).join(",");

  useEffect(() => {
    if (!sessionReady) return;

    if (items.length === 0) {
      setShipFetchLoading(false);
      setShipResolved(true);
      setShipRate(0);
      setShipLabel("");
      setShipMethodId("none");
      setShipRateId("");
      setShipInstanceId(undefined);
      setShipOptions([]);
      setShipMultiChoice(false);
      setSelectedShipRateId("");
      setShipError(null);
      setShipNoZone(false);
      setStripeShipCents(0);
      return;
    }

    if (isWholesale) {
      setShipFetchLoading(false);
      setShipResolved(true);
      setShipRate(10);
      setShipLabel(t("ORDER_SUCCESS_WHOLESALE_SHIPPING"));
      setShipMethodId("flat_rate");
      setShipRateId("wholesale_flat");
      setShipInstanceId(undefined);
      setShipOptions([]);
      setShipMultiChoice(false);
      setSelectedShipRateId("wholesale_flat");
      setShipError(null);
      setShipNoZone(false);
      setStripeShipCents(1000);
      return;
    }

    if (provinceListLoading) {
      setShipFetchLoading(true);
      setShipResolved(false);
      setStripeShipCents(null);
      setShipRate(null);
      return;
    }

    if (provinceOptions.length > 0 && !state.trim()) {
      setShipFetchLoading(false);
      setShipResolved(true);
      setShipError(t("CHECKOUT_ERROR_SHIPPING_PROVINCE"));
      setShipNoZone(false);
      setShipRate(null);
      setShipLabel("");
      setShipMethodId("");
      setShipRateId("");
      setShipInstanceId(undefined);
      setShipOptions([]);
      setShipMultiChoice(false);
      setSelectedShipRateId("");
      setStripeShipCents(null);
      return;
    }

    let cancelled = false;
    setShipFetchLoading(true);
    setShipError(null);
    setShipNoZone(false);
    setShipResolved(false);
    setStripeShipCents(null);
    setShipRate(null);
    setShipOptions([]);
    setShipMultiChoice(false);
    setSelectedShipRateId("");
    setShipInstanceId(undefined);

    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/shipping-rate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            // Der Store-API-Warenkorb braucht bei Größen die Variante.
            items: items.map((i) => ({
              id: i.variant?.id ?? i.product.id,
              quantity: i.quantity,
            })),
            country,
            state: state.trim() || undefined,
            postcode: zip,
            city,
            address_1: street,
            isWholesale: false,
          }),
        });
        const data = (await res.json()) as {
          rate?: number | null;
          label?: string;
          method_id?: string;
          rate_id?: string;
          instance_id?: number;
          source?: string;
          error?: string;
          message?: string;
          rates?: ClientShipRate[];
          multiple?: boolean;
          selectedRateId?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          if (res.status === 403 && data.error === "country_blocked") {
            setShipError(t("CHECKOUT_ERROR_COUNTRY_BLOCKED"));
          } else if (res.status === 403 && data.error === "wholesale_eu_only") {
            setShipError(t("CHECKOUT_ERROR_WHOLESALE_EU_ONLY"));
          } else if (res.status === 503 || data.error === "shipping_unavailable") {
            setShipError(t("CHECKOUT_ERROR_SHIPPING_UNAVAILABLE"));
          } else {
            setShipError(t("CHECKOUT_ERROR_SHIPPING_UNAVAILABLE"));
          }
          // Häufigster Grund: Ein Artikel ist inzwischen ausverkauft, die
          // Store-API nimmt ihn nicht mehr an. Der Warenkorb-Abgleich findet
          // das, wirft die Zeile raus und sagt es dem Kunden; danach läuft
          // die Versandabfrage mit dem Rest neu.
          setKorbPruefAnstoss((n) => n + 1);
          setShipResolved(true);
          setStripeShipCents(null);
          setShipRate(null);
          setShipOptions([]);
          setShipMultiChoice(false);
          setSelectedShipRateId("");
          setShipInstanceId(undefined);
          return;
        }
        if (data.source === "no-zone" || data.rate === null) {
          setShipRate(null);
          setShipLabel(data.label || t("CHECKOUT_SHIPPING_UNAVAILABLE"));
          setShipMethodId("");
          setShipRateId("");
          setShipInstanceId(undefined);
          setShipOptions([]);
          setShipMultiChoice(false);
          setSelectedShipRateId("");
          setShipNoZone(true);
          setShipResolved(true);
          setStripeShipCents(null);
          return;
        }
        const rowsRaw: ClientShipRate[] = Array.isArray(data.rates)
          ? data.rates.filter(
              (r) =>
                r &&
                typeof r.rate_id === "string" &&
                typeof r.method_id === "string" &&
                typeof r.name === "string" &&
                typeof r.price === "number"
            )
          : [];
        const rows = filterDeAtShippingRatesForDisplay(rowsRaw, country);
        const multi =
          data.multiple === true &&
          rows.length > 1 &&
          (country === "AT" || country === "DE");

        setShipOptions(rows);

        /** Priorität: gültige Nutzerwahl (z. B. Post) → API-ID falls noch in rows → günstigste Rate (nach Filter i. d. R. kostenlose GLS). */
        const prevSel = selectedShipRateIdRef.current;
        const selId = (() => {
          if (rows.length === 0) return "";
          if (prevSel && rows.some((r) => r.rate_id === prevSel)) {
            return prevSel;
          }
          if (
            multi &&
            data.selectedRateId &&
            rows.some((r) => r.rate_id === data.selectedRateId)
          ) {
            return data.selectedRateId;
          }
          return rows[0].rate_id;
        })();
        setShipMultiChoice(multi);
        setSelectedShipRateId(selId);

        const row = rows.find((r) => r.rate_id === selId) ?? rows[0];
        if (!row) {
          setShipRate(null);
          setShipLabel("");
          setShipMethodId("");
          setShipRateId("");
          setShipInstanceId(undefined);
          setShipNoZone(true);
          setShipResolved(true);
          setStripeShipCents(null);
          return;
        }

        setShipRate(row.price);
        setShipLabel(row.name);
        setShipMethodId(row.method_id || "flat_rate");
        setShipRateId(row.rate_id);
        setShipInstanceId(
          typeof row.instance_id === "number" ? row.instance_id : undefined
        );
        setShipNoZone(false);
        setShipResolved(true);
        setStripeShipCents(Math.round(row.price * 100));
      } catch {
        if (!cancelled) {
          setShipError(t("CHECKOUT_ERROR_SHIPPING_UNAVAILABLE"));
          setKorbPruefAnstoss((n) => n + 1);
          setShipResolved(true);
          setStripeShipCents(null);
          setShipRate(null);
          setShipOptions([]);
          setShipMultiChoice(false);
          setSelectedShipRateId("");
          setShipInstanceId(undefined);
        }
      } finally {
        if (!cancelled) setShipFetchLoading(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    sessionReady,
    isWholesale,
    itemsKey,
    country,
    state,
    zip,
    city,
    street,
    provinceListLoading,
    provinceOptions,
    items.length,
    t,
  ]);

  // Kommt Reverse Charge nach Land und UID-Format in Frage? Gewährt wird es erst,
  // wenn VIES die UID bestätigt hat.
  const rcKommtInFrage = useMemo(
    () =>
      isReverseChargeEligible({
        isWholesale,
        vat,
        shippingCountry: country,
      }),
    [isWholesale, vat, country]
  );
  const vatNorm = useMemo(() => normalizeEuVat(vat), [vat]);

  useEffect(() => {
    if (!rcKommtInFrage) {
      setViesPruefung(null);
      return;
    }
    let abgebrochen = false;
    setViesPruefung({ uid: vatNorm, status: "laeuft" });
    const timer = setTimeout(() => {
      void (async () => {
        let status: "gueltig" | "ungueltig" | "nicht_erreichbar" = "nicht_erreichbar";
        try {
          const res = await fetch("/api/vat-check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ vat: vatNorm }),
          });
          const data = (await res.json()) as { status?: string };
          if (data.status === "gueltig" || data.status === "ungueltig") {
            status = data.status;
          }
        } catch {
          status = "nicht_erreichbar";
        }
        if (!abgebrochen) setViesPruefung({ uid: vatNorm, status });
      })();
    }, 500);
    return () => {
      abgebrochen = true;
      clearTimeout(timer);
    };
  }, [rcKommtInFrage, vatNorm]);

  const viesStatus =
    rcKommtInFrage && viesPruefung && viesPruefung.uid === vatNorm
      ? viesPruefung.status
      : null;
  // Fällt VIES aus oder kennt es die UID nicht: kein Reverse Charge, Steuersatz des Landes.
  const wholesaleReverseCharge = rcKommtInFrage && viesStatus === "gueltig";

  const piShippingReady = useMemo(() => {
    if (items.length === 0) return false;
    if (!sessionReady) return false;
    if (countryBlocksCheckout) return false;
    if (isWholesale) return true;
    if (!shipResolved || shipFetchLoading) return false;
    if (shipError || shipNoZone || shipRate === null) return false;
    if (stripeShipCents === null) return false;
    return true;
  }, [
    items.length,
    sessionReady,
    countryBlocksCheckout,
    isWholesale,
    shipResolved,
    shipFetchLoading,
    shipError,
    shipNoZone,
    shipRate,
    stripeShipCents,
  ]);

  const piCheckoutReady = useMemo(() => {
    if (!piShippingReady) return false;
    if (isWholesale) return true;
    return piCouponSynced;
  }, [piShippingReady, isWholesale, piCouponSynced]);

  const paymentIntentRequestBody = useMemo(
    () => ({
      items,
      couponCode: isWholesale
        ? undefined
        : couponRemovePending
          ? COUPON_REMOVE_SENTINEL
          : couponCode?.trim()
            ? couponCode.trim().toLowerCase()
            : undefined,
      customerEmail: isWholesale ? undefined : email.trim() || undefined,
      shippingCents: isWholesale ? 1000 : (stripeShipCents ?? 0),
      isReverseCharge: isWholesale ? wholesaleReverseCharge : false,
      ...(isWholesale
        ? { isWholesale: true, taxCountry: country }
        : {
            shippingForStripe: {
              name: `${firstName} ${lastName}`.trim(),
              line1: street.trim(),
              city: city.trim(),
              postal_code: zip.trim(),
              country: country.trim().toUpperCase(),
              ...(state.trim() ? { state: state.trim() } : {}),
            },
            shippingMethodTitle: shipLabel.trim() || undefined,
          }),
      ...videoUtmRequestField(),
      ...marketingUtmRequestField(),
    }),
    [
      items,
      couponCode,
      couponRemovePending,
      email,
      isWholesale,
      stripeShipCents,
      wholesaleReverseCharge,
      country,
      firstName,
      lastName,
      street,
      city,
      zip,
      state,
      shipLabel,
    ]
  );

  // PaymentIntent for Stripe (card, Klarna, EPS, Express wallets) — create once, then update
  useEffect(() => {
    if (!piShippingReady) return;

    let cancelled = false;
    const removePendingAtRequest = couponRemovePending;
    const expectedUiCoupon = removePendingAtRequest ? null : couponCode;

    async function ensurePI() {
      setPaymentIntentError("");
      // Erst die eigene Reservierung zurück, sonst meldet die Prüfung den
      // eigenen Artikel als ausverkauft.
      if (freigabeLaeuftRef.current) {
        await freigabeLaeuftRef.current;
        if (cancelled) return;
      }
      const reservierungsStand = reservierungsStandRef.current;
      const secret = clientSecretRef.current.trim();
      const piId = secret ? parsePiIdFromClientSecret(secret) : null;
      const useUpdate = Boolean(piId && secret);
      const endpoint = useUpdate
        ? "/api/update-payment-intent"
        : "/api/create-payment-intent";
      const seq = ++piUpdateSeqRef.current;
      const payload = useUpdate
        ? { ...paymentIntentRequestBody, paymentIntentId: piId, piUpdateSeq: seq }
        : { ...paymentIntentRequestBody, piUpdateSeq: seq };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        clientSecret?: string;
        error?: string;
        message?: string;
        stale?: boolean;
        couponCodeApplied?: string | null;
        couponRejected?: "already_used" | null;
        repriced?: Array<{ id: number; variation_id?: number; neu: string }>;
        problems?: KassenProblem[];
      };
      if (cancelled || seq !== piUpdateSeqRef.current) return;

      // Frische Preise vom Server in den Warenkorb übernehmen; die Kasse
      // zeigt den Hinweis, der Betrag der Zahlung stimmt schon.
      const uebernimmPreise = () => {
        if (Array.isArray(data.repriced) && data.repriced.length > 0) {
          applyServerPrices(
            data.repriced.map((r) => ({
              id: r.id,
              variation_id: r.variation_id,
              price: r.neu,
            }))
          );
          setPriceNotice(t("CHECKOUT_PRICES_UPDATED"));
        }
      };

      if (!res.ok) {
        if (!piId) setClientSecret("");
        if (res.status === 409 && data.error === "cart_invalid") {
          uebernimmPreise();
          // Ausverkaufte Zeilen fliegen raus (Hinweis oben in der Kasse);
          // der geänderte Warenkorb stößt diese Abfrage von selbst neu an.
          const bereinigt = raeumeNichtVerfuegbareAus(
            data.problems,
            reservierungsStand
          );
          if (bereinigt.entfernen.length > 0 && bereinigt.bleibt.length === 0) {
            return;
          }
          setPaymentIntentError(
            problemMeldungen(bereinigt.bleibt, language) ||
              (bereinigt.entfernen.length === 0 &&
              typeof data.message === "string" &&
              data.message
                ? data.message
                : t("CHECKOUT_CART_INVALID"))
          );
          return;
        }
        if (res.status === 403 && data.error === "country_blocked") {
          setPaymentIntentError(t("CHECKOUT_ERROR_COUNTRY_BLOCKED"));
        } else if (res.status === 403 && data.error === "wholesale_eu_only") {
          setPaymentIntentError(t("CHECKOUT_ERROR_WHOLESALE_EU_ONLY"));
        } else if (data.error === "invalid_coupon") {
          setCouponId(null);
          setCouponCode(null);
          setCouponName(null);
          setCouponDiscount(null);
          setAutoCouponApplied(false);
          setCouponRemovePending(false);
          setPaymentIntentError(t("CHECKOUT_INVALID_COUPON"));
        } else if (typeof data.error === "string" && data.error) {
          setPaymentIntentError(
            resolveCheckoutApiError(
              data.error,
              t,
              "CHECKOUT_ERROR_PAYMENT_INTENT"
            )
          );
        } else {
          setPaymentIntentError(t("CHECKOUT_ERROR_PAYMENT_INTENT"));
        }
        return;
      }
      setPaymentIntentError("");
      if (data.stale) return;
      uebernimmPreise();
      if (data.couponRejected === "already_used") {
        setCouponRemovePending(false);
        setCouponId(null);
        setCouponCode(null);
        setCouponName(null);
        setCouponDiscount(null);
        setAutoCouponApplied(false);
        setCouponNotice(t("CHECKOUT_COUPON_ALREADY_USED"));
        setPiCouponSynced(true);
      }
      if (data.clientSecret) {
        setClientSecret(data.clientSecret);
      }
      if (data.couponRejected === "already_used") {
        return;
      }
      if (
        piCouponMatchesUi(
          expectedUiCoupon,
          data.couponCodeApplied,
          removePendingAtRequest
        )
      ) {
        setPiCouponSynced(true);
        if (removePendingAtRequest) {
          setCouponRemovePending(false);
        }
      }
    }

    ensurePI();
    return () => {
      cancelled = true;
    };
  }, [
    piShippingReady,
    paymentIntentRequestBody,
    couponCode,
    couponRemovePending,
    setClientSecret,
    raeumeNichtVerfuegbareAus,
    language,
    t,
  ]);

  // Eine Zeile je Produkt UND Größe: variation_id und Größe gehen mit an
  // den Server (Prüfung, Bestellanlage, Positions-Meta "Größe: L").
  const cartMeta = useMemo(
    () =>
      items.map((i) => ({
        id: Number(i.product.id),
        name: i.product.name,
        qty: Math.max(1, i.quantity),
        price: i.product.price,
        ...(i.variant && i.variant.id > 0
          ? {
              variation_id: i.variant.id,
              size: i.variant.size,
              size_slug: i.variant.size_slug,
            }
          : {}),
      })),
    [items]
  );

  /**
   * Vor einer Zahlung, die der Browser selbst anstößt (PayPal-Knopf): den
   * Warenkorb vom Server prüfen lassen (Produkte, Größen, Lager, Verkaufs-
   * zeitraum, Preise frisch aus WooCommerce). Probleme oder geänderte
   * Preise brechen den Klick ab -- die Kasse zeigt die Meldung, übernimmt
   * neue Preise in den Warenkorb, und der nächste Klick läuft mit dem
   * richtigen Betrag.
   */
  const pruefeWarenkorbVorPayPal = useCallback(async () => {
    const reservierungsStand = reservierungsStandRef.current;
    const res = await fetch("/api/checkout/pruefung", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: cartMeta,
        isWholesale,
        isReverseCharge: wholesaleReverseCharge,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      problems?: KassenProblem[];
      repriced?: Array<{ id: number; variation_id?: number; neu: string }>;
      message?: string;
    };
    if (!res.ok || !data.ok) {
      // Ausverkaufte Zeilen raus und mit Namen melden; der Klick bricht ab,
      // der nächste läuft mit dem bereinigten Warenkorb.
      const bereinigt = raeumeNichtVerfuegbareAus(
        data.problems,
        reservierungsStand
      );
      const text =
        [
          nichtVerfuegbarMeldung(bereinigt.nichtVerfuegbar, language),
          problemMeldungen(bereinigt.bleibt, language),
        ]
          .filter(Boolean)
          .join(" ") ||
        data.message ||
        t("CHECKOUT_CART_INVALID");
      if (Array.isArray(data.repriced) && data.repriced.length > 0) {
        applyServerPrices(
          data.repriced.map((r) => ({
            id: r.id,
            variation_id: r.variation_id,
            price: r.neu,
          }))
        );
      }
      setError(text);
      throw new Error(text);
    }
    if (Array.isArray(data.repriced) && data.repriced.length > 0) {
      applyServerPrices(
        data.repriced.map((r) => ({
          id: r.id,
          variation_id: r.variation_id,
          price: r.neu,
        }))
      );
      const text = t("CHECKOUT_PRICES_UPDATED");
      setError(text);
      throw new Error(text);
    }
  }, [
    cartMeta,
    isWholesale,
    wholesaleReverseCharge,
    language,
    t,
    applyServerPrices,
    raeumeNichtVerfuegbareAus,
  ]);

  const customerData = {
    email,
    firstName,
    lastName,
    street,
    zip,
    city,
    country,
    ...(state.trim() ? { state: state.trim() } : {}),
  };

  const wholesaleCheckoutBlocked = useMemo(
    () =>
      isWholesale &&
      (!company.trim() ||
        !vat.trim() ||
        !validateEuVatFormat(vat) ||
        // Solange die VIES-Prüfung läuft, steht der Steuerbetrag noch nicht fest.
        (rcKommtInFrage && (viesStatus === null || viesStatus === "laeuft"))),
    [isWholesale, company, vat, rcKommtInFrage, viesStatus]
  );

  const rechtshinweis = (
    <p className="mb-3 mt-6 text-[11px] leading-relaxed text-white/50">
      {t("CHECKOUT_RECHTSHINWEIS")
        .split(/(\{\{widerruf\}\}|\{\{datenschutz\}\}|\{\{versand\}\})/)
        .map((teil, i) => {
          const ziel =
            teil === "{{widerruf}}"
              ? { href: "/rueckerstattung", text: t("LINK_WIDERRUF") }
              : teil === "{{datenschutz}}"
                ? { href: "/datenschutz", text: t("LINK_DATENSCHUTZ") }
                : teil === "{{versand}}"
                  ? { href: "/versand", text: t("LINK_VERSANDINFO") }
                  : null;
          return ziel ? (
            <a
              key={i}
              href={ziel.href}
              target="_blank"
              rel="noopener"
              className="text-white/80 underline hover:text-white"
            >
              {ziel.text}
            </a>
          ) : (
            <span key={i}>{teil}</span>
          );
        })}
    </p>
  );

  const showPreOrderMixedBanner = useMemo(
    () => !isWholesale && cartHasMixedPreOrder(items),
    [isWholesale, items]
  );

  const [preOrderBannerDismissed, setPreOrderBannerDismissed] = useState(false);
  const cartFingerprint = useMemo(
    () => cartItemsFingerprint(items),
    [items]
  );

  useEffect(() => {
    setPreOrderBannerDismissed(false);
  }, [cartFingerprint]);

  // Der Preis-Hinweis gilt für den Warenkorb, der ihn ausgelöst hat; ändert
  // der Kunde Menge oder Artikel (Fingerabdruck), verschwindet er wieder.
  // Eine reine Preisänderung lässt den Fingerabdruck unberührt.
  useEffect(() => {
    setPriceNotice("");
  }, [cartFingerprint]);

  /**
   * Warenkorb-Abgleich beim Betreten der Kasse und nach jeder Änderung:
   * Zeilen, die es so nicht mehr gibt, fliegen raus, bevor Versand und
   * Zahlung daran scheitern. Anlass: Ein Warenkorb aus der Zeit, als die
   * Merch-Artikel noch einfache Produkte waren, trug die Eltern-ID ohne
   * Größe -- die Store-API lehnt so eine Zeile ab ("Fehlende Attribute"),
   * und die Kasse zeigte keine Versandart mehr. Preise werden dabei gleich
   * auf den Stand des Servers gebracht.
   */
  const cartCheckedFingerprintRef = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionReady || items.length === 0) return;
    // Der Anstoß (gescheiterte Versandabfrage) prüft denselben Warenkorb neu.
    const pruefSchluessel = `${cartFingerprint}#${korbPruefAnstoss}`;
    if (cartCheckedFingerprintRef.current === pruefSchluessel) return;
    cartCheckedFingerprintRef.current = pruefSchluessel;
    let cancelled = false;
    void (async () => {
      try {
        // Erst die eigene Reservierung zurück (Rückkehr von Klarna/PayPal),
        // sonst gilt der eigene Artikel hier als ausverkauft.
        if (freigabeLaeuftRef.current) {
          await freigabeLaeuftRef.current;
          if (cancelled) return;
        }
        const reservierungsStand = reservierungsStandRef.current;
        const res = await fetch("/api/checkout/pruefung", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: cartMeta,
            isWholesale,
            isReverseCharge: wholesaleReverseCharge,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          problems?: Array<{
            id: number;
            variation_id?: number;
            code?: string;
            message?: { de?: string; en?: string };
          }>;
          repriced?: Array<{ id: number; variation_id?: number; neu: string }>;
        };
        if (cancelled || (!res.ok && !Array.isArray(data.problems))) return;
        if (Array.isArray(data.repriced) && data.repriced.length > 0) {
          applyServerPrices(
            data.repriced.map((r) => ({
              id: r.id,
              variation_id: r.variation_id,
              price: r.neu,
            }))
          );
          setPriceNotice(t("CHECKOUT_PRICES_UPDATED"));
        }
        // Ausverkauft: raus aus dem Warenkorb, Hinweis mit Namen oben in
        // der Kasse. Bliebe die Zeile stehen, scheiterte die Versandabfrage
        // an ihr und die Kasse hinge ohne Erklärung.
        const bereinigt = raeumeNichtVerfuegbareAus(
          data.problems,
          reservierungsStand
        );
        // Dazu Zeilen, die nie bestellbar werden: ohne Größe, unbekannte
        // Größe, Produkt weg oder nicht veröffentlicht. Verkaufszeitraum
        // bleibt stehen und wird beim Bezahlen gemeldet.
        const weg = bereinigt.nieBestellbar;
        // "Nur noch 2 Stück": Zeile bleibt, aber der Kunde muss es lesen,
        // denn auch daran scheitert die Versandabfrage.
        const knapp = bereinigt.bleibt.filter(
          (p) => p.code === "ausverkauft" && Number(p.verfuegbar) > 0
        );
        if (knapp.length > 0 && weg.length === 0) {
          setError(problemMeldungen(knapp, language));
        }
        if (weg.length > 0) {
          for (const p of weg) removeFromCart(p.id, p.variation_id);
          setError(
            `${t("CHECKOUT_LINE_REMOVED")} ${weg
              .map((p) => (language === "en" ? p.message?.en : p.message?.de))
              .filter(Boolean)
              .join(" ")}`
          );
        }
      } catch {
        // Netzfehler: die Prüfung läuft beim Bezahlen ohnehin noch einmal.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    sessionReady,
    items.length,
    cartFingerprint,
    korbPruefAnstoss,
    cartMeta,
    isWholesale,
    wholesaleReverseCharge,
    applyServerPrices,
    removeFromCart,
    raeumeNichtVerfuegbareAus,
    language,
    t,
  ]);

  const paypalCouponDiscount = useMemo(
    () => (isWholesale ? null : couponDiscount),
    [isWholesale, couponDiscount]
  );

  const bankPaymentText = isWholesale
    ? t("BANK_TEXT_WHOLESALE")
    : t("BANK_TEXT_B2C");

  const checkoutShippingForWoo = useMemo((): CheckoutShippingForWoo | null => {
    if (!shipResolved || shipError) return null;
    if (shipNoZone || shipRate === null) return null;
    if (shipMethodId === "none" && shipRate === 0) return null;
    return {
      rate: shipRate,
      label: shipLabel || t("ORDER_SUCCESS_SHIPPING_DEFAULT"),
      method_id: shipMethodId || "flat_rate",
      ...(shipRateId ? { rate_id: shipRateId } : {}),
      ...(typeof shipInstanceId === "number"
        ? { instance_id: shipInstanceId }
        : {}),
    };
  }, [
    shipResolved,
    shipError,
    shipNoZone,
    shipRate,
    shipMethodId,
    shipLabel,
    shipRateId,
    shipInstanceId,
    t,
  ]);

  const shippingBlocksCheckout = useMemo(() => {
    if (countryBlocksCheckout) return true;
    if (isWholesale) return false;
    if (items.length === 0) return false;
    if (!sessionReady) return true;
    if (!shipResolved || shipFetchLoading) return true;
    if (shipError) return true;
    if (shipNoZone || shipRate === null) return true;
    if (stripeShipCents === null) return true;
    return false;
  }, [
    isWholesale,
    items.length,
    sessionReady,
    shipResolved,
    shipFetchLoading,
    shipError,
    shipNoZone,
    shipRate,
    stripeShipCents,
    countryBlocksCheckout,
  ]);

  const orderSummaryShippingAmount = useMemo(() => {
    if (!shipResolved || shipFetchLoading || shipError) return 0;
    if (shipNoZone || shipRate === null) return 0;
    return shipRate;
  }, [shipResolved, shipFetchLoading, shipError, shipNoZone, shipRate]);

  const wholesaleNonRcTotals = useMemo(() => {
    if (!isWholesale || wholesaleReverseCharge) return null;
    if (items.length === 0) return null;
    const r = standardVatFraction(country);
    const itemsNet = items.reduce(
      (s, i) =>
        s +
        Math.max(0, parsePrice(i.product.price)) * Math.max(1, i.quantity),
      0
    );
    const shipNet = orderSummaryShippingAmount;
    const netSum = itemsNet + shipNet;
    const grossCents = items.reduce((sum, i) => {
      const lineNet =
        Math.max(0, parsePrice(i.product.price)) * Math.max(1, i.quantity);
      return sum + Math.round(lineNet * (1 + r) * 100);
    }, 0) + Math.round(shipNet * (1 + r) * 100);
    const grossTotal = grossCents / 100;
    const vatTotal = Math.round((grossTotal - netSum) * 100) / 100;
    return { itemsNet, shipNet, vatTotal, grossTotal };
  }, [
    isWholesale,
    wholesaleReverseCharge,
    items,
    country,
    orderSummaryShippingAmount,
  ]);

  const uiShippingLoading =
    items.length > 0 &&
    ((!sessionReady && !isWholesale) ||
      shipFetchLoading ||
      (!isWholesale && provinceListLoading));

  const runWholesalePiPreflight = useCallback(
    async (piId: string | null): Promise<boolean> => {
      if (!isWholesale || !piId) return true;
      try {
        const piRes = await fetch("/api/payment-intent-meta", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paymentIntentId: piId,
            isReverseCharge: wholesaleReverseCharge,
          }),
        });
        return piRes.ok;
      } catch {
        return false;
      }
    },
    [isWholesale, wholesaleReverseCharge]
  );

  /**
   * Einzelstücke: Beim Klick auf "Jetzt kaufen" (und beim PayPal-Knopf)
   * bucht der Server den Bestand ab, BEVOR die Zahlung bestätigt wird.
   * Hat ein anderer Kunde inzwischen gekauft, fliegt der Artikel aus dem
   * Warenkorb und die Zahlung beginnt nicht. Betrifft nur Produkte mit dem
   * Schlagwort "einzelstueck"; für alle anderen antwortet der Server sofort
   * mit "nichts zu reservieren". Schlüssel: PaymentIntent-ID (Stripe) oder
   * die Kennung des Kassenvorgangs (PayPal, piId = null).
   */
  const reservierungsMeldungRef = useRef("");

  const gibReservierungFrei = useCallback(async (piId: string | null) => {
    vergissReservierung();
    // Solange die Freigabe läuft, steht der eigene Artikel beim Server noch
    // als ausverkauft da: Prüfungen warten darauf bzw. entfernen nichts.
    reservierungsStandRef.current++;
    const lauf = (async () => {
      try {
        await fetch("/api/checkout/reservierung-freigeben", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          keepalive: true,
          body: JSON.stringify(
            piId
              ? { paymentIntentId: piId }
              : { checkoutKey: holeOderErzeugeCheckoutKey() }
          ),
        });
      } catch {
        // Die Reservierung läuft sonst nach 15 Minuten von selbst ab.
      }
    })();
    freigabeLaeuftRef.current = lauf;
    await lauf;
    reservierungsStandRef.current++;
    if (freigabeLaeuftRef.current === lauf) freigabeLaeuftRef.current = null;
  }, []);

  const reserviereEinzelstuecke = useCallback(
    async (piId: string | null): Promise<boolean> => {
      reservierungsMeldungRef.current = "";
      // Ab hier kann der eigene Artikel beim Server als ausverkauft gelten.
      reservierungsStandRef.current++;
      let meldung = "";
      try {
        const res = await fetch("/api/checkout/reservieren", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(piId
              ? { paymentIntentId: piId }
              : { checkoutKey: holeOderErzeugeCheckoutKey() }),
            items: cartMeta,
            locale: language,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          reserviert?: number;
          message?: string;
          problems?: KassenProblem[];
        };
        if (res.ok) {
          if ((data.reserviert ?? 0) > 0) merkeReservierung(piId);
          return true;
        }
        if (res.status === 409 && Array.isArray(data.problems)) {
          // Ein anderer Kunde war schneller. Hier ist sicher, dass es nicht
          // die eigene Reservierung ist: Der Server hat sie eben abgelehnt.
          const bereinigt = raeumeNichtVerfuegbareAus(data.problems, "sicher");
          meldung =
            nichtVerfuegbarMeldung(bereinigt.nichtVerfuegbar, language) ||
            `${t("CHECKOUT_LINE_REMOVED")} ${data.message ?? ""}`.trim();
        } else {
          meldung = data.message || t("CHECKOUT_ERROR_PAYMENT_PREP_FAILED");
        }
      } catch {
        meldung = t("CHECKOUT_ERROR_CONNECTION");
      }
      reservierungsMeldungRef.current = meldung;
      setError(meldung);
      return false;
    },
    [cartMeta, language, raeumeNichtVerfuegbareAus, t]
  );

  // Zurück in der Kasse nach abgebrochener Zahlung (z. B. Klarna): die eigene
  // Reservierung freigeben, sonst stünde der Artikel 15 Minuten lang als
  // ausverkauft im Weg. Nicht, solange eine bezahlte PayPal-Bestellung noch
  // auf ihren Wiederanlauf wartet; bezahlte Stripe-Zahlungen schützt der Server.
  useEffect(() => {
    const gemerkt = leseGemerkteReservierung();
    if (gemerkt === undefined) return;
    if (listPayPalRecoveryRecords().length > 0) return;
    void gibReservierungFrei(gemerkt);
  }, [gibReservierungFrei]);

  /** Apple/Google Pay: Händlerprüfung wie bisher, danach reservieren. */
  const vorWalletZahlung = useCallback(
    async (piId: string | null): Promise<boolean> =>
      (await runWholesalePiPreflight(piId)) &&
      (await reserviereEinzelstuecke(piId)),
    [runWholesalePiPreflight, reserviereEinzelstuecke]
  );

  /** PayPal-Knopf: Warenkorb prüfen wie bisher, danach reservieren. */
  const vorPayPalZahlung = useCallback(async () => {
    // Zweiter Klick nach abgebrochenem PayPal-Fenster: erst die eigene
    // Reservierung zurück, sonst meldet die Prüfung den Artikel als ausverkauft.
    if (
      leseGemerkteReservierung() === null &&
      listPayPalRecoveryRecords().length === 0
    ) {
      await gibReservierungFrei(null);
    }
    await pruefeWarenkorbVorPayPal();
    if (!(await reserviereEinzelstuecke(null))) {
      throw new Error(reservierungsMeldungRef.current || "Reservierung fehlgeschlagen");
    }
  }, [gibReservierungFrei, pruefeWarenkorbVorPayPal, reserviereEinzelstuecke]);

  const beiPayPalFehler = useCallback(() => {
    const meldung = reservierungsMeldungRef.current;
    reservierungsMeldungRef.current = "";
    setError(meldung || t("CHECKOUT_PAYPAL_FAILED"));
    if (listPayPalRecoveryRecords().length === 0) void gibReservierungFrei(null);
  }, [gibReservierungFrei, t]);

  const beiPayPalAbbruch = useCallback(() => {
    if (listPayPalRecoveryRecords().length === 0) void gibReservierungFrei(null);
  }, [gibReservierungFrei]);

  const validateBeforeWalletPay = useCallback((): string | null => {
    if (isWholesale) {
      if (!company.trim()) return t("CHECKOUT_ERROR_COMPANY_REQUIRED");
      if (!vat.trim() || !validateEuVatFormat(vat)) {
        return t("CHECKOUT_ERROR_UID_REQUIRED");
      }
    }
    if (shippingBlocksCheckout) return t("CHECKOUT_ERROR_SHIPPING_BLOCKED");
    if (couponSyncRequired && !piCouponSynced) {
      return t("CHECKOUT_COUPON_SYNCING");
    }
    return null;
  }, [
    isWholesale,
    company,
    vat,
    shippingBlocksCheckout,
    couponSyncRequired,
    piCouponSynced,
    t,
  ]);

  const buildWalletSyncPayload = useCallback(
    (_piId: string): StoredCheckoutSyncPayload => ({
      ...customerData,
      ...buildCheckoutOrderExtras(company, vat),
      ...(checkoutShippingForWoo
        ? { checkoutShipping: checkoutShippingForWoo }
        : {}),
      isReverseCharge: wholesaleReverseCharge,
      ...(isWholesale ? { isWholesale: true } : {}),
      ...videoUtmRequestField(),
      ...marketingUtmRequestField(),
    }),
    [
      customerData,
      company,
      vat,
      checkoutShippingForWoo,
      wholesaleReverseCharge,
      isWholesale,
    ]
  );

  const handleExpressSuccess = useCallback(
    async (paymentIntentId: string) => {
      setNichtVerfuegbar([]);
      try {
        const syncBody = {
          paymentIntentId,
          checkoutKey: holeOderErzeugeCheckoutKey(),
          customer: customerData,
          items: cartMeta,
          ...buildCheckoutOrderExtras(company, vat),
          ...buildCheckoutShippingBody(checkoutShippingForWoo),
          ...(wholesaleReverseCharge ? { isReverseCharge: true } : {}),
          ...(isWholesale ? { isWholesale: true } : {}),
          ...videoUtmRequestField(),
          ...marketingUtmRequestField(),
        };
        await fetch("/api/sync-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(syncBody),
        });
        markCheckoutPiSynced(paymentIntentId);
      } catch {
        // non-blocking
      }
      clearCart();
      clearVideoUtmStorage();
      clearMarketingUtmStorage();
      router.push("/bestellung/erfolg?payment_intent=" + paymentIntentId);
    },
    [
      customerData,
      cartMeta,
      company,
      vat,
      checkoutShippingForWoo,
      wholesaleReverseCharge,
      isWholesale,
      clearCart,
      router,
    ]
  );

  const cardBillingDetails = useMemo(
    () => ({
      name: `${firstName} ${lastName}`,
      email,
      address: {
        line1: street,
        postal_code: zip,
        city,
        state: state.trim() || undefined,
        country,
      },
    }),
    [firstName, lastName, email, street, zip, city, state, country]
  );

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setProcessing(true);
      setError("");
      // Der Hinweis "nicht mehr verfügbar" ist gelesen; ein neuer Fund setzt ihn wieder.
      setNichtVerfuegbar([]);

      if (isWholesale) {
        if (!company.trim()) {
          setError(t("CHECKOUT_ERROR_COMPANY_REQUIRED"));
          setProcessing(false);
          return;
        }
        if (!vat.trim() || !validateEuVatFormat(vat)) {
          setError(t("CHECKOUT_ERROR_UID_REQUIRED"));
          setVatFieldError(t("CHECKOUT_VALIDATION_UID_FORMAT"));
          setProcessing(false);
          return;
        }
      }

      if (shippingBlocksCheckout) {
        setError(t("CHECKOUT_ERROR_SHIPPING_BLOCKED"));
        setProcessing(false);
        return;
      }

      if (
        (paymentMethod === "card" ||
          paymentMethod === "klarna" ||
          paymentMethod === "eps") &&
        couponSyncRequired &&
        !piCouponSynced
      ) {
        setError(t("CHECKOUT_COUPON_SYNCING"));
        setProcessing(false);
        return;
      }

      if (paymentMethod === "card") {
        if (!clientSecret) {
          setProcessing(false);
          return;
        }

        const piId = parsePiIdFromClientSecret(clientSecret);
        if (!(await runWholesalePiPreflight(piId))) {
          setError(t("CHECKOUT_ERROR_PAYMENT_PREP_FAILED"));
          setProcessing(false);
          return;
        }

        // Einzelstücke festhalten, bevor die Karte belastet wird.
        if (!(await reserviereEinzelstuecke(piId))) {
          setProcessing(false);
          return;
        }

        const cardResult =
          await stripePiPaymentRef.current?.confirmCardPayment();
        if (!cardResult?.ok) {
          void gibReservierungFrei(piId);
          setError(
            cardResult?.errorMessage || t("CHECKOUT_ERROR_PAYMENT_FAILED")
          );
          setProcessing(false);
          return;
        }

        const paidPiId = cardResult.paymentIntentId;
        const cardSyncPayload = {
          ...customerData,
          items: cartMeta,
          ...buildCheckoutOrderExtras(company, vat),
          ...(checkoutShippingForWoo
            ? { checkoutShipping: checkoutShippingForWoo }
            : {}),
          ...(wholesaleReverseCharge ? { isReverseCharge: true } : {}),
          ...(isWholesale ? { isWholesale: true } : {}),
          ...videoUtmRequestField(),
          ...marketingUtmRequestField(),
        };
        persistCheckoutSyncPayload(paidPiId, cardSyncPayload);

        const syncBody = {
          paymentIntentId: paidPiId,
          checkoutKey: holeOderErzeugeCheckoutKey(),
          customer: customerData,
          ...buildCheckoutOrderExtras(company, vat),
          ...buildCheckoutShippingBody(checkoutShippingForWoo),
          ...(wholesaleReverseCharge ? { isReverseCharge: true } : {}),
          ...(isWholesale ? { isWholesale: true } : {}),
          ...videoUtmRequestField(),
          ...marketingUtmRequestField(),
          items: cartMeta,
        };

        try {
          const syncRes = await fetch("/api/sync-order", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(syncBody),
          });
          const syncData = (await syncRes.json().catch(() => ({}))) as {
            success?: boolean;
            orderNumber?: string;
            message?: string;
            error?: string;
          };

          if (!syncRes.ok || !syncData.success) {
            console.error("[checkout/card] sync-order failed", {
              status: syncRes.status,
              pi: paidPiId,
              items: cartMeta.length,
              error: syncData.message ?? syncData.error,
            });
            setError(
              `${t("CHECKOUT_ERROR_ORDER_SYNC_FAILED")} (${paidPiId})`
            );
            setProcessing(false);
            return;
          }

          markCheckoutPiSynced(paidPiId);
          // Bestellung angelegt: Der nächste Einkauf ist ein neuer Kassenvorgang.
          loescheCheckoutKey();
        } catch (syncErr) {
          console.error("[checkout/card] sync-order error", paidPiId, syncErr);
          setError(
            `${t("CHECKOUT_ERROR_ORDER_SYNC_FAILED")} (${paidPiId})`
          );
          setProcessing(false);
          return;
        }

        clearCart();
        clearVideoUtmStorage();
        clearMarketingUtmStorage();
        router.push("/bestellung/erfolg?payment_intent=" + paidPiId);
      } else if (paymentMethod === "bank") {
        try {
          const bankBody = {
            customer: customerData,
            items: cartMeta,
            ...buildCheckoutOrderExtras(company, vat),
            ...buildCheckoutShippingBody(checkoutShippingForWoo),
            ...(wholesaleReverseCharge ? { isReverseCharge: true } : {}),
            ...(isWholesale ? { isWholesale: true } : {}),
            locale: language,
            ...videoUtmRequestField(),
            ...marketingUtmRequestField(),
            ...(!isWholesale
              ? {
                  couponCode: couponCode ?? "",
                  customerEmail: email.trim() || undefined,
                }
              : {}),
          };
          const bankReservierungsStand = reservierungsStandRef.current;
          const res = await fetch("/api/create-bank-order", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(bankBody),
          });
          const data = await res.json();
          if (data.success) {
            clearCart();
            clearVideoUtmStorage();
            clearMarketingUtmStorage();
            router.push(
              "/bestellung/erfolg?method=bank&order_id=" +
                data.orderId +
                (isWholesale ? "&wholesale=1" : "")
            );
          } else if (res.status === 409 && data.error === "cart_invalid") {
            // Serverprüfung: Artikel nicht mehr bestellbar oder Preis
            // geändert. Preise übernehmen, Meldung zeigen, nichts anlegen.
            if (Array.isArray(data.repriced) && data.repriced.length > 0) {
              applyServerPrices(
                (data.repriced as Array<{ id: number; variation_id?: number; neu: string }>).map(
                  (r) => ({ id: r.id, variation_id: r.variation_id, price: r.neu })
                )
              );
            }
            // Inzwischen ausverkauft (z. B. Einzelstück von jemand anderem
            // gekauft): raus aus dem Warenkorb, Meldung mit Namen.
            const bereinigt = raeumeNichtVerfuegbareAus(
              Array.isArray(data.problems)
                ? (data.problems as KassenProblem[])
                : undefined,
              bankReservierungsStand
            );
            setError(
              [
                nichtVerfuegbarMeldung(bereinigt.nichtVerfuegbar, language),
                problemMeldungen(bereinigt.bleibt, language),
              ]
                .filter(Boolean)
                .join(" ") ||
                (typeof data.message === "string" && data.message
                  ? data.message
                  : t("CHECKOUT_CART_INVALID"))
            );
            setProcessing(false);
          } else {
            setError(
              resolveCheckoutApiError(
                data.error,
                t,
                "CHECKOUT_ERROR_ORDER_FAILED"
              )
            );
            setProcessing(false);
          }
        } catch {
          setError(t("CHECKOUT_ERROR_CONNECTION"));
          setProcessing(false);
        }
      } else if (paymentMethod === "klarna" || paymentMethod === "eps") {
        const stripe = await stripePromise;
        if (!stripe || !clientSecret) {
          setProcessing(false);
          return;
        }

        const returnUrl = `${window.location.origin}/bestellung/erfolg?method=${paymentMethod}`;

        // Confirm payment with redirect for Klarna/EPS
        const billingDetails = {
          name: `${firstName} ${lastName}`,
          email,
          address: {
            line1: street,
            postal_code: zip,
            city,
            state: state.trim() || undefined,
            country,
          },
        };

        const piIdForStorage = parsePiIdFromClientSecret(clientSecret);
        if (isWholesale && piIdForStorage) {
          try {
            const piRes = await fetch("/api/payment-intent-meta", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                paymentIntentId: piIdForStorage,
                isReverseCharge: wholesaleReverseCharge,
              }),
            });
            if (!piRes.ok) {
              setError(
                t("CHECKOUT_ERROR_PAYMENT_PREP_FAILED")
              );
              setProcessing(false);
              return;
            }
          } catch {
            setError(
              t("CHECKOUT_ERROR_PAYMENT_PREP_FAILED")
            );
            setProcessing(false);
            return;
          }
        }

        // Einzelstücke festhalten, bevor es zu Klarna/EPS weitergeht.
        if (!(await reserviereEinzelstuecke(piIdForStorage))) {
          setProcessing(false);
          return;
        }

        if (piIdForStorage) {
          persistCheckoutSyncPayload(piIdForStorage, {
            ...customerData,
            items: cartMeta,
            ...buildCheckoutOrderExtras(company, vat),
            ...(checkoutShippingForWoo
              ? { checkoutShipping: checkoutShippingForWoo }
              : {}),
            isReverseCharge: wholesaleReverseCharge,
            ...(isWholesale ? { isWholesale: true } : {}),
            ...videoUtmRequestField(),
            ...marketingUtmRequestField(),
          });
        }

        const { error: confirmError } = await stripe.confirmPayment({
          clientSecret,
          confirmParams: {
            return_url: returnUrl,
            payment_method_data: {
              type: paymentMethod as "klarna" | "eps",
              billing_details: billingDetails,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } as any,
          },
        });

        if (confirmError) {
          void gibReservierungFrei(piIdForStorage);
          setError(confirmError.message || t("CHECKOUT_ERROR_PAYMENT_FAILED"));
          setProcessing(false);
        }
        // If successful, Stripe redirects — no code runs after this
      }
    },
    [
      clientSecret,
      paymentMethod,
      runWholesalePiPreflight,
      reserviereEinzelstuecke,
      gibReservierungFrei,
      firstName,
      lastName,
      email,
      street,
      zip,
      city,
      country,
      state,
      items,
      cartMeta,
      customerData,
      company,
      vat,
      isWholesale,
      clearCart,
      router,
      shippingBlocksCheckout,
      checkoutShippingForWoo,
      wholesaleReverseCharge,
      couponSyncRequired,
      piCouponSynced,
      checkoutShippingForWoo,
      couponCode,
      raeumeNichtVerfuegbareAus,
      t,
      language,
    ]
  );

  // PayPal handlers
  const handlePayPalApprove = useCallback(
    async (_data: Record<string, unknown>, actions: { order?: { capture: () => Promise<Record<string, unknown>> } }) => {
      setProcessing(true);
      setError("");
      setNichtVerfuegbar([]);

      let captured: Record<string, unknown> | undefined;
      try {
        captured = (await actions.order?.capture()) as
          | Record<string, unknown>
          | undefined;
      } catch (captureErr) {
        console.error("[PayPal] capture failed:", captureErr);
        setError(t("CHECKOUT_PAYPAL_FAILED"));
        setProcessing(false);
        return;
      }

      const paypalOrderId = extractPayPalOrderId(captured);
      const captureId = extractPayPalCaptureId(captured);
      const captureAmount = extractPayPalCaptureAmount(captured);
      const formSnapshot = checkoutCustomerRef.current;
      const payer = captured?.payer as { email_address?: string } | undefined;
      const paypalEmail = resolvePayPalCheckoutEmail(
        captured,
        formSnapshot.email
      );

      if (!paypalOrderId) {
        console.error("[PayPal] Missing order id after capture", captured);
        setError(t("CHECKOUT_PAYPAL_FAILED"));
        setProcessing(false);
        return;
      }

      if (!isValidCheckoutEmail(paypalEmail)) {
        console.error("[PayPal] Empty email after capture, blocking sync", {
          paypalOrderId,
          captureId,
          payerEmail: payer?.email_address,
          formEmail: formSnapshot.email,
        });
        await reportPayPalOrphanAlert({
          reason: "empty_email_pre_sync",
          paypalOrderId,
          captureId,
          amount: captureAmount || undefined,
          payerEmail: payer?.email_address,
          formEmail: formSnapshot.email,
        });
        setError(
          formatTranslation("CHECKOUT_PAYPAL_EMAIL_MISSING", language, {
            orderId: paypalOrderId,
          })
        );
        setProcessing(false);
        return;
      }

      const paypalIntentId = `paypal_${paypalOrderId}`;
      const customer = {
        email: paypalEmail,
        firstName: formSnapshot.firstName,
        lastName: formSnapshot.lastName,
        street: formSnapshot.street,
        zip: formSnapshot.zip,
        city: formSnapshot.city,
        country: formSnapshot.country,
        ...(formSnapshot.state.trim()
          ? { state: formSnapshot.state.trim() }
          : {}),
      };

      const paypalSyncBody = {
        paymentIntentId: paypalIntentId,
        checkoutKey: holeOderErzeugeCheckoutKey(),
        customer,
        items: cartMeta,
        ...buildCheckoutOrderExtras(companyRef.current, vatRef.current),
        ...buildCheckoutShippingBody(checkoutShippingForWoo),
        ...(wholesaleReverseCharge ? { isReverseCharge: true } : {}),
        ...(isWholesale ? { isWholesale: true } : {}),
        ...videoUtmRequestField(),
        ...marketingUtmRequestField(),
        ...(!isWholesale
          ? {
              couponCode: couponCode ?? "",
              customerEmail: paypalEmail,
            }
          : {}),
      };

      savePayPalRecoveryRecord({
        paypalOrderId,
        captureId,
        captureAmount,
        savedAt: new Date().toISOString(),
        syncBody: paypalSyncBody,
      });

      try {
        const syncRes = await fetch("/api/sync-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(paypalSyncBody),
        });

        if (!syncRes.ok) {
          let errorData: Record<string, unknown> = {};
          try {
            errorData = (await syncRes.json()) as Record<string, unknown>;
          } catch {
            errorData = { message: await syncRes.text().catch(() => "") };
          }

          console.error("[PayPal] sync-order failed:", {
            status: syncRes.status,
            error: errorData,
            paypalOrderId,
          });

          setError(
            formatTranslation("CHECKOUT_PAYPAL_SYNC_FAILED", language, {
              orderId: paypalOrderId,
            })
          );
          setProcessing(false);
          return;
        }

        clearPayPalRecoveryRecord(paypalOrderId);
        // Bestellung angelegt: Der nächste Einkauf ist ein neuer Kassenvorgang.
        loescheCheckoutKey();
        clearCart();
        clearVideoUtmStorage();
        clearMarketingUtmStorage();
        router.push(
          `/bestellung/erfolg?method=paypal&payment_intent=${encodeURIComponent(paypalIntentId)}`
        );
      } catch (syncErr) {
        const syncErrorMessage =
          syncErr instanceof Error ? syncErr.message : String(syncErr);

        console.error("[PayPal] sync-order network error:", {
          paypalOrderId,
          captureId,
          error: syncErrorMessage,
        });

        const alertPayload = {
          reason: "sync_order_network_exception",
          paypalOrderId,
          captureId,
          amount: captureAmount || undefined,
          email: paypalEmail,
          syncError: syncErrorMessage,
          cartItems: cartMeta,
          rawBody: paypalSyncBody,
        };

        const beaconSent = reportPayPalOrphanAlertBestEffort(alertPayload, {
          preferBeacon: true,
        });
        if (beaconSent) {
          markPayPalRecoveryAlertSent(paypalOrderId);
        }

        setError(
          formatTranslation("CHECKOUT_PAYPAL_NETWORK_RECOVERY", language, {
            orderId: paypalOrderId,
            captureId: captureId || paypalOrderId,
          })
        );
        setProcessing(false);
      }
    },
    [
      cartMeta,
      clearCart,
      router,
      checkoutShippingForWoo,
      wholesaleReverseCharge,
      isWholesale,
      couponCode,
      language,
      t,
    ]
  );

  if (items.length === 0) {
    // Leer, weil der letzte Artikel inzwischen ausverkauft ist: Meldung mit
    // Namen und ein Knopf zurück in den Shop.
    if (nichtVerfuegbar.length > 0) {
      return (
        <div className="mx-auto max-w-xl px-4 py-20 text-center sm:px-6">
          <NichtVerfuegbarHinweis namen={nichtVerfuegbar} korbLeer />
          <a
            href="/shop"
            className="mt-6 inline-block bg-[#c0392b] px-8 py-4 text-sm font-bold tracking-[0.2em] text-white transition-all duration-300 hover:bg-[#e74c3c]"
          >
            {t("ZURUECK_ZUM_SHOP").toUpperCase()}
          </a>
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-7xl px-4 py-20 text-center sm:px-6">
        <p className="text-white/50">{t("WARENKORB_LEER")}</p>
        <a
          href="/shop"
          className="mt-4 inline-block text-sm text-[#c0392b] hover:underline"
        >
          {t("ZURUECK_ZUM_SHOP")}
        </a>
      </div>
    );
  }

  const showForm = checkoutMode === "guest" || isLoggedIn;

  const needsStripe = paymentMethod === "card" || paymentMethod === "klarna" || paymentMethod === "eps";
  const isStripeDisabled =
    needsStripe &&
    (!clientSecret ||
      Boolean(paymentIntentError.trim()) ||
      !piCouponSynced);

  const couponSyncBlocking =
    needsStripe && couponSyncRequired && !piCouponSynced;

  const orderSummaryProps: OrderSummaryProps = {
    couponId,
    couponName,
    couponDiscount,
    onCouponApplied: (wcId, code, name, display) => {
      setCouponRemovePending(false);
      setCouponId(wcId);
      setCouponCode(code);
      setCouponName(name);
      setCouponDiscount(display);
      setAutoCouponApplied(true);
      setCouponNotice(null);
    },
    onCouponRemoved: () => {
      setCouponRemovePending(true);
      setPiCouponSynced(false);
      setCouponId(null);
      setCouponCode(null);
      setCouponName(null);
      setCouponDiscount(null);
      setAutoCouponApplied(false);
      setCouponNotice(null);
    },
    subtotal: totalPrice,
    hideCoupon: isWholesale,
    shippingAmount: orderSummaryShippingAmount,
    shippingLabel: shipLabel,
    shippingLoading: uiShippingLoading,
    shippingError: shipError,
    shippingNoZone: shipNoZone,
    wholesaleNonRcTotals,
    customerEmail: email.trim() || undefined,
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14">
      <div className="grid gap-8 lg:grid-cols-[3fr_2fr] lg:gap-12">
        {/* Left — Form */}
        <form onSubmit={handleSubmit}>
          <NichtVerfuegbarHinweis
            namen={nichtVerfuegbar}
            korbLeer={false}
            className="mb-6"
          />
          <KnappHinweis
            artikel={knappOffen}
            mengeImKorb={mengeImKorb}
            onAnpassen={passeMengeAn}
            className="mb-6"
          />
          {showPreOrderMixedBanner && !preOrderBannerDismissed && (
            <PreOrderMixedShippingBanner
              className="mb-6"
              onDismiss={() => setPreOrderBannerDismissed(true)}
            />
          )}
          <MobileOrderSummaryAccordion {...orderSummaryProps} />
          {/* ── Mode-selection cards ── shown to guests before the form ── */}
          {!showForm && sessionReady && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2" style={{ marginBottom: 32 }}>
              {/* ── Left card: Sign in ── */}
              <div
                style={{
                  borderLeft: "3px solid #c0392b",
                  border: "1px solid rgba(192,57,43,0.3)",
                  borderLeftWidth: 3,
                  borderLeftColor: "#c0392b",
                  background: "rgba(192,57,43,0.05)",
                  padding: 24,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                {/* Login icon */}
                <svg
                  width="28"
                  height="28"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#c0392b"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  <polyline points="10 17 15 12 10 7" />
                  <line x1="15" y1="12" x2="3" y2="12" />
                </svg>
                <div style={{ flex: 1 }}>
                  <p
                    style={{
                      fontSize: 16,
                      fontWeight: 700,
                      color: "#fff",
                      letterSpacing: "0.05em",
                      margin: "0 0 8px",
                    }}
                  >
                    {t("CHECKOUT_EXISTING_CUSTOMER_TITLE")}
                  </p>
                  <p
                    style={{
                      fontSize: 13,
                      color: "rgba(255,255,255,0.6)",
                      lineHeight: 1.5,
                      margin: 0,
                    }}
                  >
                    {t("CHECKOUT_EXISTING_CUSTOMER_SUBTITLE")}
                  </p>
                </div>
                <a
                  href="/konto/login?redirect=/checkout"
                  style={{
                    display: "block",
                    width: "100%",
                    padding: "12px 0",
                    background: "#c0392b",
                    color: "#fff",
                    textAlign: "center",
                    fontSize: 12,
                    fontWeight: 700,
                    letterSpacing: "0.15em",
                    textTransform: "uppercase",
                    textDecoration: "none",
                    transition: "background 0.2s",
                  }}
                  onMouseEnter={(e) =>
                    ((e.currentTarget as HTMLAnchorElement).style.background =
                      "#d04534")
                  }
                  onMouseLeave={(e) =>
                    ((e.currentTarget as HTMLAnchorElement).style.background =
                      "#c0392b")
                  }
                >
                  {t("ANMELDEN")}
                </a>
              </div>

              {/* ── Right card: Guest ── */}
              <div
                style={{
                  border: "1px solid rgba(255,255,255,0.1)",
                  background: "rgba(255,255,255,0.03)",
                  padding: 24,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                {/* Guest icon */}
                <svg
                  width="28"
                  height="28"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="rgba(255,255,255,0.7)"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
                <div style={{ flex: 1 }}>
                  <p
                    style={{
                      fontSize: 16,
                      fontWeight: 700,
                      color: "#fff",
                      letterSpacing: "0.05em",
                      margin: "0 0 8px",
                    }}
                  >
                    {t("CHECKOUT_GUEST_TITLE")}
                  </p>
                  <p
                    style={{
                      fontSize: 13,
                      color: "rgba(255,255,255,0.6)",
                      lineHeight: 1.5,
                      margin: 0,
                    }}
                  >
                    {t("CHECKOUT_GUEST_SUBTITLE")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    try {
                      sessionStorage.setItem("checkout_mode", "guest");
                    } catch {
                      // private browsing — proceed anyway
                    }
                    setCheckoutMode("guest");
                  }}
                  style={{
                    display: "block",
                    width: "100%",
                    padding: "12px 0",
                    background: "transparent",
                    border: "1px solid rgba(255,255,255,0.3)",
                    color: "#fff",
                    fontSize: 12,
                    fontWeight: 700,
                    letterSpacing: "0.15em",
                    textTransform: "uppercase",
                    cursor: "pointer",
                    transition: "border-color 0.2s",
                  }}
                  onMouseEnter={(e) =>
                    ((e.currentTarget as HTMLButtonElement).style.borderColor =
                      "#fff")
                  }
                  onMouseLeave={(e) =>
                    ((e.currentTarget as HTMLButtonElement).style.borderColor =
                      "rgba(255,255,255,0.3)")
                  }
                >
                  {t("CHECKOUT_GUEST_BUTTON")}
                </button>
              </div>
            </div>
          )}

          {/* ── Full form — visible once a mode is chosen or user is logged in ── */}
          {showForm && (
            <>

          {/* Auto-applied coupon banner (B2C / guest only — wholesale must not stack discounts) */}
          {couponNotice && (
            <div
              role="status"
              className="mb-4 border border-[#c0392b]/40 bg-[#c0392b]/10 px-4 py-3 text-sm text-[#e74c3c]"
            >
              {couponNotice}
            </div>
          )}

          {!isWholesale && autoCouponApplied && couponCode && couponId && (
            <div
              style={{
                background: "rgba(39, 174, 96, 0.08)",
                borderLeft: "4px solid #27ae60",
                padding: "14px 16px",
                marginBottom: 24,
                display: "flex",
                alignItems: "center",
                gap: 10,
              }}
            >
              <span
                style={{
                  background: "#27ae60",
                  color: "white",
                  width: 22,
                  height: 22,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 14,
                  fontWeight: "bold",
                  flexShrink: 0,
                }}
              >
                ✓
              </span>
              <div>
                <p style={{ color: "#27ae60", fontSize: 13, fontWeight: "bold", margin: 0 }}>
                  {formatTranslation("CHECKOUT_COUPON_ACTIVE_TITLE", language, {
                    code: couponName || "WELCOME10",
                  })}
                </p>
                <p style={{ color: "rgba(39,174,96,0.7)", fontSize: 11, margin: "2px 0 0" }}>
                  {t("CHECKOUT_COUPON_ACTIVE_SUB")}
                </p>
              </div>
            </div>
          )}

          {/* Kontakt */}
          <section>
            <h2 className="border-l-4 border-[#c0392b] pl-3 text-sm font-black tracking-[0.15em] text-white">
              {t("KONTAKT")}
            </h2>
            <div className="mt-4">
              <Label>{t("E_MAIL")}</Label>
              <Input
                type="email"
                value={email}
                onChange={setEmail}
                placeholder={t("CHECKOUT_PLACEHOLDER_EMAIL")}
                required
              />
            </div>
          </section>

          {/* Lieferadresse */}
          <section className="mt-8">
            <h2 className="border-l-4 border-[#c0392b] pl-3 text-sm font-black tracking-[0.15em] text-white">
              {t("LIEFERADRESSE")}
            </h2>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <Label>{t("VORNAME")}</Label>
                <Input
                  value={firstName}
                  onChange={setFirstName}
                  placeholder={t("CHECKOUT_PLACEHOLDER_FIRST")}
                  required
                />
              </div>
              <div>
                <Label>{t("NACHNAME")}</Label>
                <Input
                  value={lastName}
                  onChange={setLastName}
                  placeholder={t("CHECKOUT_PLACEHOLDER_LAST")}
                  required
                />
              </div>
            </div>
            <div className="mt-3">
              <Label>{t("STRASSE")}</Label>
              <Input
                value={street}
                onChange={setStreet}
                placeholder={t("CHECKOUT_PLACEHOLDER_STREET")}
                required
              />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <Label>{t("PLZ")}</Label>
                <Input
                  value={zip}
                  onChange={setZip}
                  placeholder={t("CHECKOUT_PLACEHOLDER_ZIP")}
                  required
                />
              </div>
              <div>
                <Label>{t("ORT")}</Label>
                <Input
                  value={city}
                  onChange={setCity}
                  placeholder={t("CHECKOUT_PLACEHOLDER_CITY")}
                  required
                />
              </div>
            </div>
            {provinceOptions.length > 0 && (
              <div className="mt-3">
                <Label>{t("CHECKOUT_PROVINZ")}</Label>
                <Select
                  value={state}
                  onChange={setState}
                  required
                  disabled={provinceListLoading}
                  options={[
                    {
                      value: "",
                      label: provinceListLoading
                        ? t("CHECKOUT_PROVINCE_LOADING")
                        : t("CHECKOUT_SELECT_PLACEHOLDER"),
                    },
                    ...provinceOptions.map((p) => ({
                      value: p.code,
                      label: p.name,
                    })),
                  ]}
                />
              </div>
            )}
            <div className="mt-3">
              <Label>{t("LAND")}</Label>
              <Select
                value={country}
                onChange={(v) => {
                  setCountry(v);
                  setState("");
                  setPaymentIntentError("");
                  setError("");
                }}
                options={countrySelectOptions}
              />
            </div>
            {isWholesale &&
              country.trim() &&
              !isWholesaleCountryAllowed(country.trim().toUpperCase()) && (
                <p className="mt-1 rounded border border-amber-600/45 bg-amber-950/35 px-2 py-1.5 text-[10px] text-amber-200/95">
                  {t("CHECKOUT_ERROR_WHOLESALE_EU_ONLY")}
                </p>
              )}
            {!isWholesale && items.length > 0 && (
              <FreeShippingTrigger
                variant="checkout"
                shippingCountry={country.trim().toUpperCase()}
                isWholesale={isWholesale}
                observeActive
              />
            )}
            {!isWholesale &&
              shipMultiChoice &&
              (country === "AT" || country === "DE") &&
              shipOptions.length > 1 &&
              shipResolved &&
              !shipError &&
              !shipNoZone && (
                <div className="mt-6 border border-[#222] bg-[#111] p-4">
                  <Label>{t("CHECKOUT_VERSANDART")}</Label>
                  <div className="mt-3 space-y-3">
                    {shipOptions.map((opt) => (
                      <label
                        key={opt.rate_id}
                        className="flex cursor-pointer items-center gap-3"
                      >
                        <input
                          type="radio"
                          name="shipMethod"
                          checked={selectedShipRateId === opt.rate_id}
                          onChange={() => {
                            setSelectedShipRateId(opt.rate_id);
                            setShipRate(opt.price);
                            setShipLabel(opt.name);
                            setShipMethodId(opt.method_id);
                            setShipRateId(opt.rate_id);
                            setShipInstanceId(
                              typeof opt.instance_id === "number"
                                ? opt.instance_id
                                : undefined
                            );
                            setStripeShipCents(Math.round(opt.price * 100));
                          }}
                          className="h-4 w-4 accent-[#c0392b]"
                        />
                        {getShippingLogo(opt.name)}
                        <span className="flex-1 text-sm text-white/90">
                          {opt.name}
                        </span>
                        <span className="text-sm font-bold text-[#c0392b]">
                          {formatPrice(opt.price)}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            <div className="mt-3">
              <Label>
                {t("FIRMA")}{" "}
                {!isWholesale && t("CHECKOUT_FIRMA_OPTIONAL")}
              </Label>
              <Input
                value={company}
                onChange={(v) => {
                  setCompany(v);
                  if (error && isWholesale) setError("");
                }}
                placeholder={t("CHECKOUT_PLACEHOLDER_COMPANY")}
                required={isWholesale}
              />
            </div>
            {isWholesale && (
              <div className="mt-3">
                <Label>{t("CHECKOUT_UID_LABEL")}</Label>
                <Input
                  value={vat}
                  onChange={(v) => {
                    setVat(v.toUpperCase());
                    setVatFieldError("");
                    if (error) setError("");
                  }}
                  onBlur={() => {
                    if (!vat.trim()) {
                      setVatFieldError(t("CHECKOUT_VALIDATION_UID_REQUIRED"));
                      return;
                    }
                    if (!validateEuVatFormat(vat)) {
                      setVatFieldError(t("CHECKOUT_VALIDATION_UID_FORMAT"));
                      return;
                    }
                    setVatFieldError("");
                  }}
                  placeholder={t("CHECKOUT_PLACEHOLDER_UID")}
                  required
                />
                {vatFieldError && (
                  <p className="mt-1 text-[10px] text-[#c0392b]">{vatFieldError}</p>
                )}
                {!vatFieldError && viesStatus === "laeuft" && (
                  <p className="mt-1 text-[10px] text-white/50">{t("CHECKOUT_VIES_PRUEFT")}</p>
                )}
                {!vatFieldError && viesStatus === "gueltig" && (
                  <p className="mt-1 text-[10px] text-white/60">{t("CHECKOUT_VIES_GUELTIG")}</p>
                )}
                {!vatFieldError && viesStatus === "ungueltig" && (
                  <p className="mt-1 text-[10px] text-[#c0392b]">{t("CHECKOUT_VIES_UNGUELTIG")}</p>
                )}
                {!vatFieldError && viesStatus === "nicht_erreichbar" && (
                  <p className="mt-1 text-[10px] text-[#c0392b]">
                    {t("CHECKOUT_VIES_NICHT_ERREICHBAR")}
                  </p>
                )}
              </div>
            )}
          </section>

          {/* 10% SPAREN — Newsletter opt-in + WELCOME coupon (B2C / guest only) */}
          {!isWholesale && !autoCouponApplied && !isNewsletterSubscribed && (
            <div
              className="mt-8"
              style={{
                border: "1px solid #c0392b",
                background: "rgba(192,57,43,0.04)",
                padding: "16px",
              }}
            >
              <Checkbox checked={newsletter} onChange={(v) => {
                setNewsletter(v);
                if (!v || !email.trim()) return;

                void fetch("/api/newsletter/subscribe", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ email: email.trim(), language, quelle: "shop-kasse" }),
                })
                  .then((r) => r.json())
                  .then((data) => {
                    if (data.alreadySubscribed) {
                      setIsNewsletterSubscribed(true);
                      setError(t("CHECKOUT_NEWSLETTER_ALREADY"));
                      setNewsletter(false);
                      return;
                    }
                    if (data.success && data.doubleOptIn) {
                      setNewsletterConfirmPending(true);
                    } else if (data.success) {
                      setIsNewsletterSubscribed(true);
                    }
                  })
                  .catch(() => {});

                if (!couponCode && items.length > 0) {
                  void fetch("/api/validate-coupon", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      code: "WELCOME10",
                      cartTotal: Math.round(totalPrice * 100),
                      cartItems: items.map((item) => ({
                        product_id: Number(item.product.id),
                        quantity: Math.max(1, item.quantity),
                        price_cents: Math.round(
                          parsePrice(item.product.price) * 100
                        ),
                      })),
                      customerEmail: email.trim(),
                    }),
                  })
                    .then((r) => r.json())
                    .then((data) => {
                      if (data.valid) {
                        applyValidatedCoupon(data, "WELCOME10");
                      } else if (data.errorCode === "already_used") {
                        setCouponNotice(t("CHECKOUT_COUPON_ALREADY_USED"));
                        setNewsletter(false);
                      }
                    })
                    .catch(() => {});
                }
              }}>
                <span style={{ color: "#c0392b", fontWeight: "bold" }}>
                  {t("CHECKOUT_NEWSLETTER_SPAREN")}
                </span>
                {t("CHECKOUT_NEWSLETTER_OPTIN")}
              </Checkbox>
              {newsletterConfirmPending && (
                <p role="status" className="mt-2 text-xs text-white/70">
                  {t("CHECKOUT_NEWSLETTER_CONFIRM")}
                </p>
              )}
            </div>
          )}

          {/* Zahlung */}
          <section className="mt-8">
            <h2 className="border-l-4 border-[#c0392b] pl-3 text-sm font-black tracking-[0.15em] text-white">
              {t("ZAHLUNG")}
            </h2>

            {clientSecret && !paymentIntentError.trim() ? (
              <Elements
                key={clientSecret}
                stripe={stripePromise}
                options={{
                  clientSecret,
                  appearance: stripeElementsAppearance,
                }}
              >
                <StripeClientSecretPayment
                  ref={stripePiPaymentRef}
                  clientSecret={clientSecret}
                  cardBillingDetails={cardBillingDetails}
                  onExpressProcessing={setProcessing}
                  onExpressError={(msg) => {
                    // Meldung der Reservierung ("inzwischen ausverkauft") hat Vorrang.
                    setError(reservierungsMeldungRef.current || msg);
                    reservierungsMeldungRef.current = "";
                    void gibReservierungFrei(
                      parsePiIdFromClientSecret(clientSecret)
                    );
                    if (isWholesale && msg === t("CHECKOUT_ERROR_UID_REQUIRED")) {
                      setVatFieldError(t("CHECKOUT_VALIDATION_UID_FORMAT"));
                    }
                  }}
                  onExpressSuccess={handleExpressSuccess}
                  validateBeforeWalletPay={validateBeforeWalletPay}
                  runWholesalePiPreflight={vorWalletZahlung}
                  buildWalletSyncPayload={buildWalletSyncPayload}
                  t={t}
                />
                <div className="mt-4 space-y-2">
              <PaymentOption
                selected={paymentMethod === "card"}
                onClick={() => setPaymentMethod("card")}
                label={t("KREDITKARTE")}
                icon={<CardIcons />}
              />
              <PaymentOption
                selected={paymentMethod === "bank"}
                onClick={() => setPaymentMethod("bank")}
                label={t("UEBERWEISUNG")}
                icon={<BankIcon />}
              />
              <PaymentOption
                selected={paymentMethod === "paypal"}
                onClick={() => setPaymentMethod("paypal")}
                label="PAYPAL"
                icon={<PayPalIcon />}
              />
              <PaymentOption
                selected={paymentMethod === "klarna"}
                onClick={() => setPaymentMethod("klarna")}
                label="KLARNA"
                icon={<KlarnaIcon />}
              />
              <PaymentOption
                selected={paymentMethod === "eps"}
                onClick={() => setPaymentMethod("eps")}
                label={t("CHECKOUT_EPS_TRANSFER")}
                icon={<EpsIcon />}
              />
                </div>

                {/* Payment method content */}
                <div className="mt-4">
              {paymentMethod === "card" && (
                <div className="border border-[#333] bg-[#111] p-4">
                  <CardElement
                    options={{
                      hidePostalCode: true,
                      style: cardElementStyle,
                    }}
                  />
                </div>
              )}

              {paymentMethod === "bank" && (
                <div className="border border-[#333] bg-[#111] p-4">
                  <p className="text-xs leading-relaxed text-white/50">
                    {bankPaymentText}
                    <br /><br />
                    <strong style={{ color: "rgba(255,255,255,0.8)" }}>
                      UncutTV GmbH<br />
                      Raiffeisen Landesbank Tirol AG<br />
                      IBAN: AT52 3600 0000 0083 4978<br />
                      BIC: RZTIAT22
                    </strong>
                  </p>
                  {isWholesale && (
                    <p
                      style={{
                        fontSize: "12px",
                        color: "#888",
                        marginTop: "12px",
                        lineHeight: "1.5",
                      }}
                    >
                      {t("BANK_HINT_WHOLESALE")}
                    </p>
                  )}
                </div>
              )}

              {paymentMethod === "paypal" && (
                <div className="border border-[#333] bg-[#111] p-4">
                  {rechtshinweis}
                  {process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID ? (
                    <PayPalButtonWrapper
                      totalPrice={totalPrice}
                      couponDiscount={paypalCouponDiscount}
                      shippingAmount={orderSummaryShippingAmount}
                      resolvedOrderTotalEuro={
                        wholesaleNonRcTotals?.grossTotal ?? null
                      }
                      onApprove={handlePayPalApprove}
                      disabled={
                        wholesaleCheckoutBlocked || shippingBlocksCheckout
                      }
                      onError={beiPayPalFehler}
                      onCancel={beiPayPalAbbruch}
                      onBeforePayPalCreateOrder={async () => {
                        if (wholesaleCheckoutBlocked) {
                          throw new Error(t("CHECKOUT_PAYPAL_WHOLESALE_BLOCKED"));
                        }
                        await vorPayPalZahlung();
                      }}
                    />
                  ) : (
                    <p className="text-xs text-white/30">
                      {t("CHECKOUT_PAYPAL_UNAVAILABLE")}
                    </p>
                  )}
                </div>
              )}

              {paymentMethod === "klarna" && (
                <div className="border border-[#333] bg-[#111] p-4">
                  <p className="text-xs leading-relaxed text-white/50">
                    {t("CHECKOUT_KLARNA_REDIRECT")}
                  </p>
                </div>
              )}

              {paymentMethod === "eps" && (
                <div className="border border-[#333] bg-[#111] p-4">
                  <p className="text-xs leading-relaxed text-white/50">
                    {t("CHECKOUT_EPS_REDIRECT")}
                  </p>
                </div>
              )}
                </div>
              </Elements>
            ) : (
              <>
                <div className="mt-4 space-y-2">
                  <PaymentOption
                    selected={paymentMethod === "card"}
                    onClick={() => setPaymentMethod("card")}
                    label={t("KREDITKARTE")}
                    icon={<CardIcons />}
                  />
                  <PaymentOption
                    selected={paymentMethod === "bank"}
                    onClick={() => setPaymentMethod("bank")}
                    label={t("UEBERWEISUNG")}
                    icon={<BankIcon />}
                  />
                  <PaymentOption
                    selected={paymentMethod === "paypal"}
                    onClick={() => setPaymentMethod("paypal")}
                    label="PAYPAL"
                    icon={<PayPalIcon />}
                  />
                  <PaymentOption
                    selected={paymentMethod === "klarna"}
                    onClick={() => setPaymentMethod("klarna")}
                    label="KLARNA"
                    icon={<KlarnaIcon />}
                  />
                  <PaymentOption
                    selected={paymentMethod === "eps"}
                    onClick={() => setPaymentMethod("eps")}
                    label={t("CHECKOUT_EPS_TRANSFER")}
                    icon={<EpsIcon />}
                  />
                </div>
                <div className="mt-4">
                  {paymentMethod === "card" && (
                    <div className="border border-[#333] bg-[#111] p-4">
                      <p className="text-xs text-white/50">
                        {paymentIntentError.trim() ||
                          (couponSyncBlocking
                            ? t("CHECKOUT_COUPON_SYNCING")
                            : piShippingReady
                              ? t("CHECKOUT_ERROR_PAYMENT_INTENT")
                              : t("CHECKOUT_ERROR_SHIPPING_BLOCKED"))}
                      </p>
                    </div>
                  )}
                  {paymentMethod === "bank" && (
                    <div className="border border-[#333] bg-[#111] p-4">
                      <p className="text-xs leading-relaxed text-white/50">
                        {bankPaymentText}
                        <br /><br />
                        <strong style={{ color: "rgba(255,255,255,0.8)" }}>
                          UncutTV GmbH<br />
                          Raiffeisen Landesbank Tirol AG<br />
                          IBAN: AT52 3600 0000 0083 4978<br />
                          BIC: RZTIAT22
                        </strong>
                      </p>
                      {isWholesale && (
                        <p
                          style={{
                            fontSize: "12px",
                            color: "#888",
                            marginTop: "12px",
                            lineHeight: "1.5",
                          }}
                        >
                          {t("BANK_HINT_WHOLESALE")}
                        </p>
                      )}
                    </div>
                  )}
                  {paymentMethod === "paypal" && (
                    <div className="border border-[#333] bg-[#111] p-4">
                      {process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID ? (
                        <PayPalButtonWrapper
                          totalPrice={totalPrice}
                          couponDiscount={paypalCouponDiscount}
                          shippingAmount={orderSummaryShippingAmount}
                          resolvedOrderTotalEuro={
                            wholesaleNonRcTotals?.grossTotal ?? null
                          }
                          onApprove={handlePayPalApprove}
                          disabled={
                            wholesaleCheckoutBlocked || shippingBlocksCheckout
                          }
                          onError={beiPayPalFehler}
                      onCancel={beiPayPalAbbruch}
                          onBeforePayPalCreateOrder={async () => {
                            if (wholesaleCheckoutBlocked) {
                              throw new Error(
                                t("CHECKOUT_PAYPAL_WHOLESALE_BLOCKED")
                              );
                            }
                            await vorPayPalZahlung();
                          }}
                        />
                      ) : (
                        <p className="text-xs text-white/30">
                          {t("CHECKOUT_PAYPAL_UNAVAILABLE")}
                        </p>
                      )}
                    </div>
                  )}
                  {paymentMethod === "klarna" && (
                    <div className="border border-[#333] bg-[#111] p-4">
                      <p className="text-xs leading-relaxed text-white/50">
                        {t("CHECKOUT_KLARNA_REDIRECT")}
                      </p>
                    </div>
                  )}
                  {paymentMethod === "eps" && (
                    <div className="border border-[#333] bg-[#111] p-4">
                      <p className="text-xs leading-relaxed text-white/50">
                        {t("CHECKOUT_EPS_REDIRECT")}
                      </p>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>

          {/* Error */}
          {priceNotice && !paymentIntentError && (
            <p className="mt-4 text-sm text-[#e0a800]">{priceNotice}</p>
          )}
          {paymentIntentError && (
            <p className="mt-4 text-sm text-[#c0392b]">{paymentIntentError}</p>
          )}
          {error && (
            <p className="mt-4 text-sm text-[#c0392b]">{error}</p>
          )}

          {/* Hinweis auf Widerruf, Datenschutz und Versand, direkt über dem Kaufknopf */}
          {paymentMethod !== "paypal" && rechtshinweis}

          {/* Submit — hide for PayPal (it has its own button) */}
          {paymentMethod !== "paypal" && (
            <>
              <button
                type="submit"
                disabled={
                  processing ||
                  isStripeDisabled ||
                  wholesaleCheckoutBlocked ||
                  shippingBlocksCheckout
                }
                className="mt-8 flex w-full cursor-pointer items-center justify-center bg-[#c0392b] py-4 text-sm font-bold tracking-[0.2em] text-white transition-all duration-300 hover:bg-[#e74c3c] hover:shadow-[0_0_20px_rgba(192,57,43,0.5)] disabled:cursor-default disabled:opacity-60"
              >
                {processing || couponSyncBlocking ? (
                  <div className="h-5 w-5 animate-spin border-2 border-white border-t-transparent" />
                ) : (
                  t("JETZT_KAUFEN")
                )}
              </button>
              {couponSyncBlocking && (
                <p className="mt-2 text-center text-xs text-white/50">
                  {t("CHECKOUT_COUPON_SYNCING")}
                </p>
              )}
            </>
          )}

            </>
          )} {/* end showForm */}
        </form>

        {/* Right — Order Summary (tablet/desktop; hidden below md) */}
        <div className="hidden md:block lg:sticky lg:top-[80px] lg:self-start">
          <OrderSummary {...orderSummaryProps} />
        </div>
      </div>
    </div>
  );
}

export default function CheckoutForm() {
  return <CheckoutInner />;
}
