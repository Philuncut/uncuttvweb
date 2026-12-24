"use client";

import {
  useState,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
} from "react";
import Link from "next/link";
import Image from "next/image";
import { AKTION_PARAMETER, istImAngebot } from "@/lib/hero-overlay";
import { useSearchParams } from "next/navigation";
import type { ShopListProduct, WooCategory } from "@/lib/types";
import SearchInput from "@/components/SearchInput";
import MobileBanner from "@/components/MobileBanner";
import { useLanguage } from "@/lib/LanguageContext";
import {
  createT,
  formatTranslation,
  translateCategoryName,
} from "@/lib/translations";
import { formatPrice } from "@/lib/format-price";
import { PreisHinweis } from "@/components/PreisHinweis";
import { parsePrice } from "@/lib/parse-price";
import { ProductCardQuickAdd } from "@/components/ProductCardQuickAdd";
import { loadAuthSession } from "@/lib/session-client";
import {
  getStockDisplay,
  productHasPreOrderCategory,
} from "@/lib/stock-display";
import {
  BRANDNEU_SLUG,
  INSTOCK_SLUG,
  OOP_SLUG,
  hasCatSlug,
  sortProducts,
  vorverkaufProdukte,
} from "@/lib/shop-sections";
import {
  MERCH_SLUG,
  istVariabel,
  preisAnzeige,
  produktKaufstatus,
} from "@/lib/varianten";

/* ── FilterPill ── */
const pillGlow =
  "0 0 8px rgba(192,57,43,0.8), 0 0 20px rgba(192,57,43,0.4)";
const pillActiveGlow =
  "0 0 12px rgba(192,57,43,0.6), 0 0 30px rgba(192,57,43,0.3)";

function FilterPill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const [hovered, setHovered] = useState(false);

  const style: React.CSSProperties = active
    ? {
        background: "#c0392b",
        border: "1px solid #c0392b",
        color: "#fff",
        letterSpacing: "0.2em",
        boxShadow: pillActiveGlow,
        transition: "all 0.3s ease",
      }
    : {
        background: "transparent",
        border: `1px solid ${hovered ? "#c0392b" : "#333"}`,
        color: hovered ? "#fff" : "#888",
        letterSpacing: hovered ? "0.25em" : "0.15em",
        textShadow: hovered ? pillGlow : "none",
        boxShadow: "none",
        transition: "all 0.3s ease",
      };

  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="shrink-0 cursor-pointer px-5 text-xs font-bold uppercase"
      style={{ height: 36, ...style }}
    >
      {children}
    </button>
  );
}

/* ── Helpers ── */
// Kategorie-Slugs, hasCatSlug und sortProducts liegen in
// src/lib/shop-sections.ts, weil /start dieselbe Auswahl zeigt.

type Badge = { label: string; tone: "muted" | "accent" };

/**
 * Das Abzeichen oben links auf der Karte. Verkaufszeitraum vor Lager:
 * "AB 31.10." bzw. "NICHT MEHR ERHÄLTLICH", sonst "AUSVERKAUFT" (bei
 * variablen Produkten erst, wenn keine Größe mehr bestellbar ist), sonst
 * "VORVERKAUF".
 */
function getBadge(
  product: ShopListProduct,
  t: (key: string) => string,
  language: "de" | "en"
): Badge | null {
  const status = produktKaufstatus(product);
  if (!status.bestellbar) {
    if (status.grund === "kommt") {
      return {
        label: formatTranslation("ERHAELTLICH_AB", language, { datum: status.ab }),
        tone: "accent",
      };
    }
    if (status.grund === "vorbei") {
      return { label: t("NICHT_MEHR_ERHAELTLICH"), tone: "muted" };
    }
    return { label: t("AUSVERKAUFT"), tone: "muted" };
  }
  if (product.categories.some((c) => c.slug.includes("vorverkauf")))
    return { label: t("VORVERKAUF"), tone: "accent" };
  return null;
}

/* ── ProductCard ── */

/** Raster: 2 Spalten mobil, 4 ab lg. Eine Reihe = höchstens 4 Karten. */
/** Kein WooCommerce-Kategorie-Filter, sondern "alles mit Angebotspreis" (?aktion=1). */
const AKTION_FILTER = -1;

const GRID_COLS_MAX = 4;
/** Kartenbreite für next/image: ein Viertel ab lg, sonst die Hälfte. */
const CARD_IMAGE_SIZES = "(min-width: 1024px) 25vw, 50vw";

function ProductCard({
  product,
  muted,
  wholesaleSession,
  eager = false,
}: {
  product: ShopListProduct;
  muted?: boolean;
  /** `null` = session not fetched yet — hide scarcity overlays. */
  wholesaleSession: boolean | null;
  /** Erste sichtbare Reihe lädt sofort, alles darunter erst beim Scrollen. */
  eager?: boolean;
}) {
  const [cardFlash, setCardFlash] = useState(false);
  const { language } = useLanguage();
  const t = createT(language);
  const status = produktKaufstatus(product);
  const badge: Badge | null = muted
    ? { label: t("AUSVERKAUFT"), tone: "muted" }
    : getBadge(product, t, language);
  const image = product.images[0]?.src;
  // Variable Produkte (Größen) brauchen die Produktseite zur Größenwahl.
  const showQuickAdd =
    !muted && status.bestellbar && !istVariabel(product);
  const preis = preisAnzeige(product);

  const isPreOrder = productHasPreOrderCategory(product.categories);
  const scarcityChip =
    !muted && status.bestellbar && !istVariabel(product)
      ? getStockDisplay(
          product.stock_quantity,
          product.stock_status,
          wholesaleSession,
          language,
          { suppressB2CScarcity: isPreOrder }
        )
      : null;
  const scarcityGridLabel =
    scarcityChip?.type === "scarcity" ? scarcityChip.gridLabel : null;

  const triggerCardFlash = useCallback(() => {
    setCardFlash(true);
    window.setTimeout(() => setCardFlash(false), 300);
  }, []);

  return (
    <Link href={`/shop/${product.slug}`} className="group block">
      <div
        data-quick-add-root
        className={`relative aspect-square overflow-hidden bg-[#111] transition-shadow duration-300 ${
          cardFlash
            ? "shadow-[0_0_20px_rgba(192,57,43,0.6)]"
            : "group-hover:shadow-[0_0_20px_rgba(192,57,43,0.5)]"
        } ${muted ? "grayscale opacity-60" : ""}`}
      >
        {image ? (
          // next/image skaliert das WordPress-Original auf die Rasterbreite
          // (vorher kamen 200 bis 600 KB je Cover unskaliert). `fill` nutzt
          // den quadratischen, relativ positionierten Rahmen darüber.
          // data-product-image bleibt: ProductCardQuickAdd sucht das Bild
          // darüber für die Flug-Animation in den Warenkorb.
          <Image
            data-product-image
            src={image}
            alt={product.name}
            fill
            sizes={CARD_IMAGE_SIZES}
            loading={eager ? "eager" : "lazy"}
            className={`object-cover transition-transform duration-300 group-hover:scale-105 ${
              !muted && !status.bestellbar && status.grund !== "kommt"
                ? "opacity-50"
                : ""
            }`}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-white/20">
            NO IMAGE
          </div>
        )}
        {badge && (
          <span
            className={`absolute top-3 left-3 px-3 py-1 text-[10px] font-bold tracking-wider ${
              badge.tone === "muted"
                ? "bg-white/10 text-white/50"
                : "bg-[#c0392b] text-white"
            }`}
          >
            {badge.label}
          </span>
        )}
        {scarcityGridLabel && (
          <span
            className="absolute top-3 right-3 bg-[rgba(192,57,43,0.95)] px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-white"
            title={language === "de" ? "Geringer Lagerbestand" : "Low stock"}
          >
            {scarcityGridLabel}
          </span>
        )}
        {showQuickAdd && (
          <ProductCardQuickAdd
            productForCart={product}
            onCardFlash={triggerCardFlash}
          />
        )}
      </div>
      <div className="mt-3">
        <h3 className="line-clamp-2 text-sm font-bold leading-tight text-white/90">
          {product.name}
        </h3>
        <p className="mt-1 text-sm font-bold text-[#c0392b]">
          {preis.ab && (
            <span className="mr-1 text-xs font-normal text-white/50">
              {t("AB_PREIS")}
            </span>
          )}
          {preis.regular_price && (
            <span className="mr-2 text-white/30 line-through">
              {formatPrice(parsePrice(preis.regular_price))}
            </span>
          )}
          {formatPrice(parsePrice(preis.price))}
        </p>
        <PreisHinweis inLink className="mt-0.5" />
      </div>
    </Link>
  );
}

/* ── SectionTitle ── */
function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="border-l-4 border-[#c0392b] pl-4 text-2xl font-black tracking-[0.15em] text-white sm:text-3xl">
      {children}
    </h2>
  );
}

/* ── ExpandableSection ── */
function ExpandableSection({
  title,
  products,
  defaultRows,
  muted,
  id,
  wholesaleSession,
  eagerFirstRow = false,
}: {
  title: string;
  products: ShopListProduct[];
  defaultRows: number;
  muted?: boolean;
  id?: string;
  wholesaleSession: boolean | null;
  /** Nur der oberste Abschnitt der Seite: seine erste Reihe lädt sofort. */
  eagerFirstRow?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const { language } = useLanguage();
  const t = createT(language);
  const [contentHeight, setContentHeight] = useState<number | undefined>(
    undefined
  );

  // cols: 2 on mobile, 4 on lg+
  const colsDesktop = 4;
  const colsMobile = 2;
  const defaultCountDesktop = defaultRows * colsDesktop;
  const defaultCountMobile = defaultRows * colsMobile;
  // Use the larger count so all cards render in DOM; CSS grid handles visible rows
  const defaultCount = Math.max(defaultCountDesktop, defaultCountMobile);

  const visibleProducts = expanded ? products : products.slice(0, defaultCount);
  const canExpand = products.length > defaultCount;

  const measureHeight = useCallback(() => {
    if (contentRef.current) {
      setContentHeight(contentRef.current.scrollHeight);
    }
  }, []);

  useEffect(() => {
    measureHeight();
  }, [expanded, measureHeight]);

  // Remeasure on resize
  useEffect(() => {
    window.addEventListener("resize", measureHeight);
    return () => window.removeEventListener("resize", measureHeight);
  }, [measureHeight]);

  if (products.length === 0) return null;

  return (
    <section id={id}>
      <SectionTitle>{title}</SectionTitle>
      <div
        style={{
          height: contentHeight !== undefined ? contentHeight : "auto",
          transition: "height 0.4s ease",
          overflow: "hidden",
        }}
      >
        <div ref={contentRef}>
          <div className="mt-6 grid grid-cols-2 gap-4 px-3 sm:gap-6 sm:px-5 lg:grid-cols-4 lg:px-6">
            {visibleProducts.map((product, index) => (
              <ProductCard
                key={product.id}
                product={product}
                muted={muted}
                wholesaleSession={wholesaleSession}
                eager={eagerFirstRow && index < GRID_COLS_MAX}
              />
            ))}
          </div>
        </div>
      </div>

      {canExpand && (
        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="cursor-pointer border border-[#c0392b] bg-transparent px-8 py-3 text-xs font-bold tracking-wider text-[#c0392b] transition-colors duration-200 hover:bg-[#c0392b] hover:text-white"
          >
            {expanded ? t("WENIGER_ANZEIGEN") : t("MEHR_ANSEHEN")}
          </button>
        </div>
      )}
    </section>
  );
}

/* ── ShopContent ── */
interface ShopContentProps {
  products: ShopListProduct[];
  categories: WooCategory[];
}

export default function ShopContent({
  products,
  categories,
}: ShopContentProps) {
  const [activeCategory, setActiveCategory] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [flatVisible, setFlatVisible] = useState(8);
  const [wholesaleSession, setWholesaleSession] = useState<boolean | null>(
    null
  );
  const filterScrollAnchorRef = useRef<HTMLDivElement>(null);
  const filterBarRef = useRef<HTMLDivElement>(null);
  const productAreaRef = useRef<HTMLElement>(null);
  const shouldScrollAfterFilterRef = useRef(false);
  const searchParams = useSearchParams();
  const { language } = useLanguage();
  const t = createT(language);

  const scrollToFilterBarIfNeeded = useCallback(() => {
    const filterEl = filterBarRef.current;
    const anchorEl = filterScrollAnchorRef.current;
    const productEl = productAreaRef.current;
    if (!filterEl || !anchorEl) return;

    const navHeight = 60;
    const filterRect = filterEl.getBoundingClientRect();
    const firstCard = productEl?.querySelector<HTMLElement>("a.group.block");
    const cardRect = firstCard?.getBoundingClientRect();

    // Sticky filter always has top≈60 when pinned — use first product card instead.
    const productsInView =
      cardRect != null &&
      cardRect.top >= filterRect.bottom + 4 &&
      cardRect.top <= window.innerHeight * 0.85;

    if (productsInView) return;

    anchorEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const handleFilterSelect = useCallback((categoryId: number | null) => {
    shouldScrollAfterFilterRef.current = true;
    setActiveCategory(categoryId);
    setFlatVisible(8);
  }, []);

  // Über session-client: dieselbe Anfrage wie Navbar und CartContext.
  useEffect(() => {
    let cancelled = false;
    void loadAuthSession().then((session) => {
      if (!cancelled) setWholesaleSession(session.isWholesale);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync filter from ?kategorie= (banner links, navbar, direct URL)
  useEffect(() => {
    // ?aktion=1: alles mit Angebotspreis. Ziel des Sale-Overlays im Hero;
    // dafür gibt es keinen eigenen Filterknopf.
    if (searchParams.get(AKTION_PARAMETER) === "1") {
      shouldScrollAfterFilterRef.current = true;
      setActiveCategory(AKTION_FILTER);
      setFlatVisible(8);
      return;
    }
    const slug = searchParams.get("kategorie");
    if (!slug) return;
    const match = categories.find(
      (c) =>
        c.slug === slug ||
        c.slug === slug.replace(/-/g, "") ||
        c.name.toLowerCase() === slug.replace(/-/g, " ")
    );
    if (match) {
      setActiveCategory(match.id);
      setFlatVisible(8);
    }
  }, [searchParams, categories]);

  const vorverkauf = useMemo(
    () => vorverkaufProdukte(products),
    [products]
  );

  const brandneu = useMemo(
    () => sortProducts(products.filter((p) => hasCatSlug(p, BRANDNEU_SLUG))),
    [products]
  );

  const inStock = useMemo(
    () =>
      sortProducts(
        products.filter(
          (p) => hasCatSlug(p, INSTOCK_SLUG) && !hasCatSlug(p, OOP_SLUG)
        )
      ),
    [products]
  );

  const filteredFlat = useMemo(() => {
    if (activeCategory === null) return null;
    if (activeCategory === AKTION_FILTER) {
      return sortProducts(products.filter((p) => istImAngebot(p)));
    }
    return sortProducts(
      products.filter((p) =>
        p.categories.some((c) => c.id === activeCategory)
      )
    );
  }, [products, activeCategory]);

  const searchResults = useMemo(() => {
    if (!search.trim()) return null;
    const q = search.toLowerCase();
    return sortProducts(
      products.filter((p) => p.name.toLowerCase().includes(q))
    );
  }, [products, search]);

  const showFlat = searchResults !== null || filteredFlat !== null;
  const flatProducts = searchResults ?? filteredFlat ?? [];

  // Der oberste nicht leere Abschnitt stellt die erste sichtbare Reihe;
  // nur dort laden die Bilder sofort, alle anderen erst beim Scrollen.
  const firstSection: "vorverkauf" | "brandneu" | "inStock" =
    vorverkauf.length > 0 ? "vorverkauf" : brandneu.length > 0 ? "brandneu" : "inStock";

  useLayoutEffect(() => {
    if (!shouldScrollAfterFilterRef.current) return;
    shouldScrollAfterFilterRef.current = false;
    scrollToFilterBarIfNeeded();
  }, [activeCategory, flatVisible, showFlat, scrollToFilterBarIfNeeded]);

  return (
    <>
      {/* Search */}
      <div className="border-b border-[#1a1a1a] bg-[#0a0a0a]">
        <SearchInput value={search} onChange={setSearch} />
      </div>

      {/* Mobile banner — between search and category bar */}
      <MobileBanner />

      {/* Scroll target (non-sticky) — sticky filter breaks offsetTop / rect+scrollY */}
      <div
        ref={filterScrollAnchorRef}
        className="h-0 scroll-mt-[60px]"
        aria-hidden
      />

      {/* Sticky category bar */}
      <div
        ref={filterBarRef}
        id="shop-filter-bar"
        className="relative sticky z-30 border-b border-[#1a1a1a] bg-[#0a0a0a]/95 backdrop-blur-sm"
        // Unter der festen Navbar (60 px), die ihrerseits unter der Leiste
        // des Verbunds sitzt (--universe-bar-height, ohne Leiste 0).
        style={{ top: "calc(60px + var(--universe-bar-height, 0px))" }}
      >
        {/* Right fade to indicate scrollability */}
        <div className="pointer-events-none absolute right-0 top-0 z-10 h-full w-16 bg-gradient-to-l from-[#0a0a0a] to-transparent" />
        <div
          className="flex gap-2 overflow-x-scroll px-4 py-3 scrollbar-none sm:px-6"
          style={{ paddingRight: 48 }}
        >
          <FilterPill
            active={activeCategory === null}
            onClick={() => handleFilterSelect(null)}
          >
            {t("ALLE")}
          </FilterPill>
          {(() => {
            // Die Filterknöpfe: feste Liste bekannter Kategorien in dieser
            // Reihenfolge. Merch (Kategorie `merch`) steht seit Oktober 2026
            // dazu; der Knopf erscheint, sobald die Kategorie Produkte hat
            // (hide_empty im Katalog).
            const order = [
              "vorverkauf",
              "brandneu",
              MERCH_SLUG,
              "sale",
              "jetzt-erhaeltlich",
              "underground-collection",
              "outofprint",
            ];
            const matchKey = (cat: WooCategory) => {
              const slug = cat.slug.toLowerCase();
              const name = cat.name.toLowerCase();
              if (slug === "vorverkauf" || name === "vorverkauf") return "vorverkauf";
              if (slug === "brandneu" || name === "brandneu") return "brandneu";
              if (slug === MERCH_SLUG || name === "merch") return MERCH_SLUG;
              if (slug === "sale" || name === "im angebot und bundles") return "sale";
              if (slug === "jetzt-erhaeltlich" || slug === "instock" || name.startsWith("jetzt erh")) return "jetzt-erhaeltlich";
              if (slug === "underground-collection" || name === "underground collection") return "underground-collection";
              if (slug === "outofprint" || slug === "out-of-print" || name === "out of print") return "outofprint";
              return null;
            };
            return categories
              .map((cat) => ({ cat, key: matchKey(cat) }))
              .filter((entry): entry is { cat: WooCategory; key: string } => entry.key !== null)
              .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
              .map(({ cat }) => (
                <FilterPill
                  key={cat.id}
                  active={activeCategory === cat.id}
                  onClick={() => handleFilterSelect(cat.id)}
                >
                  {translateCategoryName(cat.name, language).toUpperCase()}
                </FilterPill>
              ));
          })()}
        </div>
      </div>

      <main
        ref={productAreaRef}
        className="mx-auto max-w-7xl px-4 sm:px-6"
      >
        {showFlat ? (
          <>
            <div className="mt-10 grid grid-cols-2 gap-4 px-3 sm:gap-6 sm:px-5 lg:grid-cols-4 lg:px-6">
              {flatProducts.slice(0, flatVisible).map((product, index) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  wholesaleSession={wholesaleSession}
                  eager={index < GRID_COLS_MAX}
                />
              ))}
            </div>
            {flatProducts.length > flatVisible && (
              <div className="flex flex-col items-center gap-2 py-8">
                <p className="text-[11px] text-white/30">
                  {flatVisible} von {flatProducts.length} Produkten
                </p>
                <button
                  type="button"
                  onClick={() => setFlatVisible((v) => v + 8)}
                  className="cursor-pointer border border-[#c0392b] bg-transparent px-8 py-3 text-xs font-bold tracking-wider text-[#c0392b] transition-colors duration-200 hover:bg-[#c0392b] hover:text-white"
                >
                  MEHR LADEN
                </button>
              </div>
            )}
            {flatProducts.length === 0 && (
              <p className="py-20 text-center text-sm text-white/30">
                {search ? t("KEINE_ERGEBNISSE") : t("KEINE_PRODUKTE")}
              </p>
            )}
          </>
        ) : (
          <div className="space-y-16 py-10 pb-16">
            <ExpandableSection
              title={t("JETZT_VORBESTELLEN")}
              products={vorverkauf}
              defaultRows={1}
              id="vorbestellen"
              wholesaleSession={wholesaleSession}
              eagerFirstRow={firstSection === "vorverkauf"}
            />
            <ExpandableSection
              title={t("NEU")}
              products={brandneu}
              defaultRows={1}
              wholesaleSession={wholesaleSession}
              eagerFirstRow={firstSection === "brandneu"}
            />
            <ExpandableSection
              title={t("JETZT_ERHAELTLICH")}
              products={inStock}
              defaultRows={3}
              wholesaleSession={wholesaleSession}
              eagerFirstRow={firstSection === "inStock"}
            />
          </div>
        )}
      </main>
    </>
  );
}
