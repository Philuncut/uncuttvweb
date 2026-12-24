"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { useLanguage } from "@/lib/LanguageContext";
import {
  createT,
  formatTranslation,
  translateDetailHeading,
  translateDetailLabel,
} from "@/lib/translations";
import {
  parseDetails,
  stripInfoGrids,
  type DetailGroup,
} from "@/lib/parse-product-details";
import type { ProductVariant, WooProduct } from "@/lib/types";
import ProductGallery from "@/components/ProductGallery";
import AddToCartButton from "@/components/AddToCartButton";
import { formatPrice } from "@/lib/format-price";
import { PreisHinweis } from "@/components/PreisHinweis";
import { parsePrice } from "@/lib/parse-price";
import { trackViewContent } from "@/lib/meta-pixel";
import {
  getStockDisplay,
  productHasPreOrderCategory,
} from "@/lib/stock-display";
import {
  istVariabel,
  istVarianteBestellbar,
  preisAnzeige,
  produktKaufstatus,
} from "@/lib/varianten";

interface ProductDetailProps {
  product: WooProduct;
  details: DetailGroup[];
  descriptionHtml: string;
  related: WooProduct[];
  badge: { label: string; className: string };
  /** Full raw description including info-grids (for re-parsing after translation) */
  rawDescription: string;
  /** Variables Produkt (Merch): die Größen in Attribut-Reihenfolge. */
  variants?: ProductVariant[];
  /** Verkaufszeitraum (UTC ISO) aus uncuttv_verkauf_von / _bis. */
  verkaufVon?: string | null;
  verkaufBis?: string | null;
}

/* ── Translate helper ── */

async function translateText(text: string, label?: string): Promise<string> {
  if (!text.trim()) return text;
  console.log(`[Translation] Translating ${label || "text"}, length: ${text.length}`);
  try {
    const res = await fetch("/api/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, targetLang: "en" }),
    });
    if (res.ok) {
      const data = await res.json();
      console.log(`[Translation] ${label || "text"} translated, result length: ${data.translated?.length || 0}`);
      return data.translated || text;
    }
    console.log(`[Translation] ${label || "text"} API returned non-ok:`, res.status);
  } catch (e) {
    console.error(`[Translation] ${label || "text"} error:`, e);
  }
  return text;
}

/* ── Größenwahl ── */

function SizePicker({
  variants,
  selectedId,
  onSelect,
  label,
  soldOutTitle,
}: {
  variants: ProductVariant[];
  selectedId: number | null;
  onSelect: (v: ProductVariant) => void;
  label: string;
  soldOutTitle: (size: string) => string;
}) {
  return (
    <div className="mt-6">
      <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#888]">
        {label}
      </p>
      <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {variants.map((v) => {
          const bestellbar = istVarianteBestellbar(v);
          const active = v.id === selectedId;
          return (
            <button
              key={v.id}
              type="button"
              role="radio"
              aria-checked={active}
              aria-disabled={!bestellbar}
              disabled={!bestellbar}
              title={bestellbar ? v.size : soldOutTitle(v.size)}
              onClick={() => bestellbar && onSelect(v)}
              className={`min-w-[52px] cursor-pointer px-4 py-2.5 text-xs font-bold tracking-[0.15em] transition-all duration-200 ${
                active
                  ? "border border-[#c0392b] bg-[#c0392b] text-white shadow-[0_0_12px_rgba(192,57,43,0.5)]"
                  : bestellbar
                    ? "border border-[#333] bg-transparent text-white/80 hover:border-[#c0392b] hover:text-white"
                    : "cursor-not-allowed border border-[#222] bg-transparent text-white/25 line-through"
              }`}
            >
              {v.size}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function ProductDetail({
  product,
  details: originalDetails,
  descriptionHtml: originalDescHtml,
  related,
  badge,
  rawDescription,
  variants,
  verkaufVon,
  verkaufBis,
}: ProductDetailProps) {
  const { language } = useLanguage();
  const t = createT(language);
  const [wholeAuth, setWholeAuth] = useState<boolean | null>(null);

  const variabel = istVariabel(product);
  const sizes = useMemo(() => variants ?? [], [variants]);
  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(
    null
  );
  const selectedVariant = useMemo(
    () => sizes.find((v) => v.id === selectedVariantId) ?? null,
    [sizes, selectedVariantId]
  );

  // Verkaufszeitraum und Lager: dieselbe Regel wie die Karte im Shop.
  const kaufstatus = useMemo(
    () =>
      produktKaufstatus({
        type: product.type,
        stock_status: product.stock_status,
        purchasable: product.purchasable,
        variants: sizes,
        verkauf_von: verkaufVon,
        verkauf_bis: verkaufBis,
      }),
    [product.type, product.stock_status, product.purchasable, sizes, verkaufVon, verkaufBis]
  );
  const isOutOfStock = !kaufstatus.bestellbar;

  const [translatedName, setTranslatedName] = useState(product.name);
  const [translatedRawDesc, setTranslatedRawDesc] = useState(rawDescription);
  const [translatedShort, setTranslatedShort] = useState(
    product.short_description
  );

  // Re-parse details and stripped description from (possibly translated) raw HTML
  const activeDetails = useMemo(
    () => parseDetails(translatedRawDesc),
    [translatedRawDesc]
  );
  const activeDescHtml = useMemo(
    () => stripInfoGrids(translatedRawDesc),
    [translatedRawDesc]
  );

  const badgeLabelKey =
    badge.label === "AUSVERKAUFT"
      ? "AUSVERKAUFT"
      : badge.label === "VORVERKAUF"
        ? "VORVERKAUF"
        : badge.label === "AUF LAGER"
          ? "AUF_LAGER"
          : badge.label === "NICHT MEHR ERHÄLTLICH"
            ? "NICHT_MEHR_ERHAELTLICH"
            : "";
  const translatedBadge = badgeLabelKey ? t(badgeLabelKey) : badge.label;

  const isPreOrder = useMemo(
    () => productHasPreOrderCategory(product.categories),
    [product.categories]
  );

  // Für den Lagerhinweis zählt bei Größen die gewählte Variante.
  const stockSource = variabel
    ? selectedVariant
      ? {
          quantity: selectedVariant.manage_stock
            ? selectedVariant.stock_quantity
            : null,
          status: selectedVariant.stock_status,
        }
      : { quantity: null, status: product.stock_status }
    : { quantity: product.stock_quantity, status: product.stock_status };

  const mightBeRetailLowStock =
    !isPreOrder &&
    stockSource.status !== "outofstock" &&
    typeof stockSource.quantity === "number" &&
    stockSource.quantity >= 1 &&
    stockSource.quantity <= 9;

  const stockDisplay = useMemo(
    () =>
      getStockDisplay(
        stockSource.quantity,
        stockSource.status,
        wholeAuth,
        language,
        { suppressB2CScarcity: isPreOrder }
      ),
    [wholeAuth, stockSource.quantity, stockSource.status, language, isPreOrder]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/auth/session", {
          cache: "no-store",
          credentials: "include",
        });
        if (!res.ok || cancelled) {
          if (!cancelled) setWholeAuth(false);
          return;
        }
        const data = (await res.json()) as { isWholesale?: boolean };
        if (!cancelled) {
          setWholeAuth(
            typeof data.isWholesale === "boolean" ? data.isWholesale : false
          );
        }
      } catch {
        if (!cancelled) setWholeAuth(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (language === "de") {
      setTranslatedName(product.name);
      setTranslatedRawDesc(rawDescription);
      setTranslatedShort(product.short_description);
      return;
    }

    // Translate to English
    translateText(product.name, "product name").then((result) => {
      setTranslatedName(result);
    });

    const rawTextContent = rawDescription?.replace(/<[^>]*>/g, "").trim();

    if (rawTextContent) {
      translateText(rawDescription, "raw description").then((result) => {
        setTranslatedRawDesc(result);
      });
    }

    if (product.short_description) {
      translateText(product.short_description, "short description").then(
        (result) => {
          setTranslatedShort(result);
        }
      );
    }
  }, [language, product.name, rawDescription, product.short_description]);

  useEffect(() => {
    trackViewContent(
      product.id.toString(),
      product.name,
      parsePrice(product.price || "0")
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Preis: gewählte Größe, sonst (bei Größen) "ab"-Preis, sonst wie bisher.
  const preis = useMemo(() => {
    if (variabel && selectedVariant) {
      const aktion =
        selectedVariant.on_sale &&
        parsePrice(selectedVariant.sale_price) > 0 &&
        parsePrice(selectedVariant.regular_price) >
          parsePrice(selectedVariant.sale_price);
      return {
        ab: false,
        price: selectedVariant.price,
        regular_price: aktion ? selectedVariant.regular_price : null,
      };
    }
    return preisAnzeige({
      type: product.type,
      price: product.price,
      regular_price: product.regular_price,
      sale_price: product.sale_price,
      on_sale: product.on_sale,
      variants: sizes,
    });
  }, [variabel, selectedVariant, product, sizes]);

  const disabledLabel = !kaufstatus.bestellbar
    ? kaufstatus.grund === "kommt"
      ? formatTranslation("ERHAELTLICH_AB", language, { datum: kaufstatus.ab })
      : kaufstatus.grund === "vorbei"
        ? t("NICHT_MEHR_ERHAELTLICH")
        : t("AUSVERKAUFT")
    : undefined;

  return (
    <>
      <div className="grid min-w-0 gap-8 lg:grid-cols-[3fr_2fr] lg:gap-12">
        {/* Left — Image Gallery */}
        <ProductGallery images={product.images} />

        {/* Right — Product Info */}
        <div className="min-w-0">
          <h1 className="text-2xl font-black tracking-[0.1em] text-white sm:text-3xl">
            {translatedName.toUpperCase()}
          </h1>

          {/* Price */}
          <div className="mt-4">
            <div className="flex items-baseline gap-3">
              {preis.ab && (
                <span className="text-sm font-bold uppercase tracking-wider text-white/50">
                  {t("AB_PREIS")}
                </span>
              )}
              {preis.regular_price && (
                <span className="text-2xl font-bold text-white/30 line-through">
                  {formatPrice(parsePrice(preis.regular_price))}
                </span>
              )}
              <span className="text-3xl font-black text-[#c0392b]">
                {formatPrice(parsePrice(preis.price))}
              </span>
            </div>
            <PreisHinweis className="mt-1" />
          </div>

          {/* Stock badges */}
          <div className="mt-4 flex flex-wrap gap-2">
            {isOutOfStock ? (
              <span
                className={`inline-block px-4 py-1.5 text-[11px] font-bold tracking-[0.2em] ${badge.className}`}
              >
                {kaufstatus.grund === "kommt"
                  ? formatTranslation("ERHAELTLICH_AB", language, {
                      datum: kaufstatus.ab,
                    })
                  : kaufstatus.grund === "vorbei"
                    ? t("NICHT_MEHR_ERHAELTLICH")
                    : translatedBadge}
              </span>
            ) : (
              <>
                {isPreOrder && (
                  <span
                    className={`inline-block px-4 py-1.5 text-[11px] font-bold tracking-[0.2em] ${badge.className}`}
                  >
                    {translatedBadge}
                  </span>
                )}
                {stockDisplay?.type === "scarcity" && (
                  <div className="inline-block rounded-none border border-[#c0392b]/40 bg-[#c0392b]/10 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[#c0392b] animate-pulse">
                    {stockDisplay.text}
                  </div>
                )}
                {stockDisplay?.type === "wholesale" && (
                  <div className="inline-block rounded-none border border-green-500/40 bg-green-500/10 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-green-400">
                    {stockDisplay.text}
                  </div>
                )}
                {!stockDisplay &&
                  !isPreOrder &&
                  (!mightBeRetailLowStock || wholeAuth !== null) && (
                  <span
                    className={`inline-block px-4 py-1.5 text-[11px] font-bold tracking-[0.2em] ${badge.className}`}
                  >
                    {translatedBadge}
                  </span>
                )}
              </>
            )}
          </div>

          {/* Größen (variables Produkt) */}
          {variabel && sizes.length > 0 && (
            <SizePicker
              variants={sizes}
              selectedId={selectedVariantId}
              onSelect={(v) => setSelectedVariantId(v.id)}
              label={t("GROESSE")}
              soldOutTitle={(size) =>
                formatTranslation("GROESSE_AUSVERKAUFT", language, { groesse: size })
              }
            />
          )}

          {/* Short description */}
          {translatedShort && (
            <div
              className="product-description mt-6 text-sm leading-relaxed text-white/60"
              dangerouslySetInnerHTML={{ __html: translatedShort }}
            />
          )}

          {/* Add to cart */}
          <div className="mt-8">
            <AddToCartButton
              disabled={isOutOfStock}
              disabledLabel={disabledLabel}
              needsSize={variabel && !selectedVariant}
              product={product}
              variant={selectedVariant}
            />
          </div>

          {/* Film details — re-parsed from translated HTML */}
          {activeDetails.length > 0 && (
            <div className="mt-8 border-t border-[#222] pt-6">
              <h3 className="border-l-4 border-[#c0392b] pl-3 text-sm font-black tracking-[0.15em] text-white">
                {t("DETAILS")}
              </h3>
              <div className="mt-4 space-y-6">
                {activeDetails.map((group, gi) => (
                  <div key={gi}>
                    <h4 className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#888]">
                      {translateDetailHeading(group.heading, language)}
                    </h4>
                    {group.entries.length > 0 && (
                      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3">
                        {group.entries.map((d, i) => (
                          <div key={i}>
                            <dt className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#888]">
                              {translateDetailLabel(d.label, language)}
                            </dt>
                            <dd className="mt-0.5 break-words text-sm text-white">
                              {d.value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {group.lines.length > 0 && (
                      <div className="mt-3 space-y-1">
                        {group.lines.map((line, li) => (
                          <p
                            key={li}
                            className="break-words text-sm text-white"
                          >
                            {line}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Category + SKU meta */}
          <div className="mt-6 border-t border-[#222] pt-6">
            <dl className="space-y-2 text-xs text-white/40">
              {product.categories.length > 0 && (
                <div className="flex gap-2">
                  <dt className="font-bold tracking-wider text-white/60">
                    {t("KATEGORIE")}
                  </dt>
                  <dd>
                    {product.categories.map((c) => c.name).join(", ")}
                  </dd>
                </div>
              )}
              {product.sku && (
                <div className="flex gap-2">
                  <dt className="font-bold tracking-wider text-white/60">
                    SKU:
                  </dt>
                  <dd>{product.sku}</dd>
                </div>
              )}
            </dl>
          </div>
        </div>
      </div>

      {/* Product description — stripped of info-grids */}
      {activeDescHtml.replace(/<[^>]*>/g, "").trim() && (
        <section className="mt-16 border-t border-[#222] pt-10">
          <h2 className="border-l-4 border-[#c0392b] pl-4 text-xl font-black tracking-[0.15em] text-white sm:text-2xl">
            {t("BESCHREIBUNG")}
          </h2>
          <div
            className="product-description mt-6 text-sm leading-relaxed text-white/70"
            dangerouslySetInnerHTML={{ __html: activeDescHtml }}
          />
        </section>
      )}

      {/* Related products */}
      {related.length > 0 && (
        <section className="mt-16 border-t border-[#222] pt-10">
          <h2 className="border-l-4 border-[#c0392b] pl-4 text-xl font-black tracking-[0.15em] text-white sm:text-2xl">
            {t("AEHNLICHE_PRODUKTE")}
          </h2>
          <div className="mt-6 grid grid-cols-2 gap-4 sm:gap-6 lg:grid-cols-4">
            {related.map((rp) => {
              const rpImage = rp.images[0]?.src;
              const rpOutOfStock = rp.stock_status === "outofstock";
              const rpVariabel = istVariabel(rp);
              return (
                <Link
                  key={rp.id}
                  href={`/shop/${rp.slug}`}
                  className="group block"
                >
                  <div className="relative aspect-square overflow-hidden bg-[#111] transition-shadow duration-300 group-hover:shadow-[0_0_20px_rgba(192,57,43,0.5)]">
                    {rpImage ? (
                      <img
                        src={rpImage}
                        alt={rp.name}
                        className={`h-full w-full object-cover transition-transform duration-300 group-hover:scale-105 ${
                          rpOutOfStock ? "opacity-50" : ""
                        }`}
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-white/20">
                        NO IMAGE
                      </div>
                    )}
                    {rpOutOfStock && (
                      <span className="absolute top-3 left-3 bg-white/10 px-3 py-1 text-[10px] font-bold tracking-wider text-white/50">
                        {t("AUSVERKAUFT")}
                      </span>
                    )}
                  </div>
                  <div className="mt-3">
                    <h3 className="line-clamp-2 text-sm font-bold leading-tight text-white/90">
                      {rp.name}
                    </h3>
                    <p className="mt-1 text-sm font-bold text-[#c0392b]">
                      {rpVariabel && (
                        <span className="mr-1 text-xs font-normal text-white/50">
                          {t("AB_PREIS")}
                        </span>
                      )}
                      {rp.on_sale && rp.sale_price ? (
                        <>
                          <span className="mr-2 text-white/30 line-through">
                            {formatPrice(parsePrice(rp.regular_price))}
                          </span>
                          {formatPrice(parsePrice(rp.sale_price))}
                        </>
                      ) : (
                        <>{formatPrice(parsePrice(rp.price))}</>
                      )}
                    </p>
                    <PreisHinweis inLink className="mt-0.5" />
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
