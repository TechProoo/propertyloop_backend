/**
 * Marketplace money rules — single source of truth for both order creation and
 * webhook reconciliation, so the amount we charge always matches the amount we
 * verify.
 */

// Buyer-facing service fee, added on top of the cart subtotal. Distinct from
// the vendor commission below: this is paid by the buyer, that is deducted from
// the vendor's payout.
export const BUYER_PLATFORM_FEE_PCT = 1.5;

/** The most a store's own code can take off. */
export const MAX_PERCENT_OFF = 90;

// Commission PropertyLoop takes from a store's sales. The rate follows what the
// store sells, picked from the fixed list in the store form. It does not follow
// the heading a seller types on a product, so building materials filed under
// "Tiles" still get the building materials rate. Anything not listed here pays
// the default. A negotiated rate (MarketplaceStore.commissionPctOverride) wins
// over all of these. The website's pricing page shows these rates.
export const DEFAULT_COMMISSION_PCT = 7;

export const CATEGORY_COMMISSION_PCT: Record<string, number> = {
  'building materials': 5,
  'smart home': 5,
  appliances: 5,
};

/** The commission rate for a store, as a whole-number percent. */
export function resolveCommissionPct(
  storeCategory: string | null | undefined,
  storeOverridePct?: number | null,
): number {
  if (storeOverridePct !== null && storeOverridePct !== undefined) {
    return storeOverridePct;
  }
  const key = (storeCategory ?? '').trim().toLowerCase();
  return CATEGORY_COMMISSION_PCT[key] ?? DEFAULT_COMMISSION_PCT;
}

/** Buyer-facing platform fee for a given subtotal, in whole naira. */
export function platformFeeFor(subtotalNaira: number): number {
  return Math.round(subtotalNaira * (BUYER_PLATFORM_FEE_PCT / 100));
}

/** What a store charges to deliver its part of an order, in whole naira. */
export function deliveryFeeFor(
  store: { deliveryFeeNaira: number; freeDeliveryFrom: number | null },
  storeSubtotalNaira: number,
): number {
  if (
    store.freeDeliveryFrom !== null &&
    storeSubtotalNaira >= store.freeDeliveryFrom
  ) {
    return 0;
  }
  return store.deliveryFeeNaira;
}

/** The percent a typed code takes off at this store; 0 when it is not its code. */
export function percentOffFor(promo: unknown, code?: string | null): number {
  const p = promo as { code?: unknown; percentOff?: unknown } | null;
  const typed = code?.trim().toUpperCase();
  if (!typed || typeof p?.code !== 'string') return 0;
  if (p.code.trim().toUpperCase() !== typed) return 0;
  const pct = Number(p.percentOff);
  return Number.isInteger(pct) && pct >= 1 && pct <= MAX_PERCENT_OFF ? pct : 0;
}

/**
 * The most Paystack takes from a local charge (1.5% + ₦100, capped at ₦2,000).
 * PropertyLoop bears it, so an order is only split when our cut covers it.
 */
export function paystackFeeFor(totalNaira: number): number {
  return Math.min(Math.ceil(totalNaira * 0.015) + 100, 2_000);
}

/** Commission owed to PropertyLoop on a line total, in whole naira. */
export function commissionFor(lineTotalNaira: number, pct: number): number {
  return Math.round(lineTotalNaira * (pct / 100));
}
