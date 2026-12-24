/**
 * Gratisversand mit GLS nur für AT und DE (B2C), ab 90 € Warenwert. Der Wert steht
 * in den WooCommerce-Zonen Österreich und Deutschland (min_amount) und muss hier
 * gleich sein. Die übrigen EU-Zonen haben keinen Gratisversand.
 */
export const FREE_SHIPPING_THRESHOLD_EUR = 90;

export const SUGGESTION_COUNTRIES = new Set(["DE", "AT"]);

/** How many filler cards to show in the UI (2×2 grid). */
export const SUGGESTION_COUNT = 4;

/** Below this cart subtotal the nudge is hidden (avoids discouraging “€70+ to go”). */
export const MIN_CART_FOR_SUGGESTION_EUR = 50;

export function shouldShowFreeShippingSuggestion(
  country: string,
  cartTotalGross: number,
  isWholesale: boolean
): boolean {
  if (isWholesale) return false;
  const c = country.trim().toUpperCase();
  if (!SUGGESTION_COUNTRIES.has(c)) return false;
  if (cartTotalGross < MIN_CART_FOR_SUGGESTION_EUR) return false;
  if (cartTotalGross >= FREE_SHIPPING_THRESHOLD_EUR) return false;
  return true;
}

export function getRemainingAmount(cartTotalGross: number): number {
  return Math.max(
    0,
    FREE_SHIPPING_THRESHOLD_EUR - cartTotalGross
  );
}

export function getProgressPercent(cartTotalGross: number): number {
  return Math.min(
    100,
    (cartTotalGross / FREE_SHIPPING_THRESHOLD_EUR) * 100
  );
}
