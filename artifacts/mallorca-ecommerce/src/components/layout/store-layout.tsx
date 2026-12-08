import { ReactNode, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { ShoppingBag, Menu, X, User, Search, MapPin, ArrowUpRight, Instagram, Mail, BriefcaseBusiness, FileText, Globe2, ChevronUp, MoreVertical, Pointer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCart } from "@/lib/cart-context";
import { BranchSelector } from "@/components/branch-selector";
import { FulfillmentSelector } from "@/components/fulfillment-selector";
import { MiniCart } from "@/components/mini-cart";
import { CareersModal } from "@/components/careers-modal";
import { useGetCart, useGetMe, useListBranches, getGetCartQueryKey, getGetMeQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAppAuth } from "@/lib/app-auth";
import { isRecoverableCartError } from "@/lib/cart-recovery";
import { cn } from "@/lib/utils";
import footerLogo from "@assets/MallorcaFooter_1789166205501.webp";
import mallorcaLogo from "@assets/mallorca_logo.webp";

const PUBLIC_CATALOG_FALLBACK_INTERVAL_MS = 60_000;

type CatalogChange = {
  productId: number;
  reason: "product" | "promotion" | "inventory";
  changedAt: string;
};

function parseCatalogChange(data: string): CatalogChange | null {
  try {
    const value = JSON.parse(data) as Partial<CatalogChange>;
    if (
      !Number.isInteger(value.productId) ||
      (value.productId ?? 0) < 1 ||
      !["product", "promotion", "inventory"].includes(value.reason ?? "") ||
      typeof value.changedAt !== "string"
    ) {
      return null;
    }
    return value as CatalogChange;
  } catch {
    return null;
  }
}

function cacheHasProduct(data: unknown, productIds: Set<number>): boolean {
  if (!data || typeof data !== "object") return false;
  if (Array.isArray(data)) return data.some((item) => cacheHasProduct(item, productIds));

  const value = data as Record<string, unknown>;
  const id = value.id;
  if (
    typeof id === "number" &&
    productIds.has(id) &&
    ("slug" in value || "sku" in value || "availability" in value || "variants" in value)
  ) {
    return true;
  }
  return Object.values(value).some((item) => cacheHasProduct(item, productIds));
}

function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M20.52 3.48A11.86 11.86 0 0 0 12.06 0C5.5 0 .16 5.34.16 11.9c0 2.1.55 4.15 1.6 5.96L0 24l6.32-1.66a11.86 11.86 0 0 0 5.74 1.46h.01c6.56 0 11.9-5.34 11.9-11.9 0-3.18-1.24-6.17-3.45-8.42Zm-8.46 18.3h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.75.98 1-3.66-.24-.38a9.84 9.84 0 0 1-1.51-5.23c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.82 9.82 0 0 1 2.9 7c0 5.45-4.44 9.87-9.9 9.87Zm5.43-7.4c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.8.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.22 3.08c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35Z" />
    </svg>
  );
}

const CUSTOMER_CARE_WHATSAPP = "525611102371";

function whatsappHref(phone: string) {
  let digits = phone.replace(/\D/g, "");
  if (!digits) return "https://api.whatsapp.com/send";
  if (digits.startsWith("521") && digits.length === 13) digits = `52${digits.slice(3)}`;
  if (digits.length === 10) digits = `52${digits}`;
  // api.whatsapp.com abre la app en móvil y WhatsApp Web en escritorio.
  return `https://api.whatsapp.com/send?phone=${digits}`;
}

export function StoreLayout({ children }: { children: ReactNode }) {
  const [location, setLocation] = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isQuickLinksOpen, setIsQuickLinksOpen] = useState(false);
  const [isCareersOpen, setIsCareersOpen] = useState(false);
  const [searchValue, setSearchValue] = useState("");
  const [isScrolled, setIsScrolled] = useState(false);
  const headerChromeRef = useRef<HTMLDivElement>(null);
  const { isSignedIn } = useAppAuth();
  const queryClient = useQueryClient();
  const { data: user } = useGetMe({ query: { enabled: !!isSignedIn, queryKey: getGetMeQueryKey() } });
  const { data: footerBranches } = useListBranches();
  
  const { cartId, openMiniCart, clearCartSession } = useCart();
  const cartIdRef = useRef(cartId);
  cartIdRef.current = cartId;
  const { data: cart, isError: cartError, error: cartErrorValue } = useGetCart(cartId!, {
    query: {
      enabled: !!cartId,
      queryKey: getGetCartQueryKey(cartId!),
      retry: false,
    },
  });

  useEffect(() => {
    if (!cartId || !cartError) return;
    if (!isRecoverableCartError(cartErrorValue)) return;
    clearCartSession();
    queryClient.removeQueries({ queryKey: getGetCartQueryKey(cartId) });
  }, [cartId, cartError, cartErrorValue, clearCartSession, queryClient]);
  const toggleMenu = () => setIsMobileMenuOpen(!isMobileMenuOpen);

  const isAdmin = !!user && ["staff", "branch_manager", "operations_manager", "operations", "manager", "admin"].includes(user.role);
  const isHeroHeader = location === "/" && !isScrolled;

  const [isLargeHeader, setIsLargeHeader] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1024px)").matches : true,
  );

  useEffect(() => {
    const onScroll = () => setIsScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const onChange = () => {
      setIsLargeHeader(media.matches);
      if (media.matches) setIsMobileMenuOpen(false);
    };
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const chrome = headerChromeRef.current;
    if (!chrome) return;

    const publishHeight = () => {
      document.documentElement.style.setProperty(
        "--store-header-height",
        `${chrome.offsetHeight}px`,
      );
    };

    publishHeight();
    const observer = new ResizeObserver(publishHeight);
    observer.observe(chrome);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty("--store-header-height");
    };
  }, [isHeroHeader, isLargeHeader, isScrolled]);

  useEffect(() => {
    let events: EventSource | null = null;
    let catalogFallbackTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectNeedsRefresh = false;
    let pendingChanges: CatalogChange[] = [];
    let invalidateTimer: ReturnType<typeof setTimeout> | null = null;

    const invalidateCatalog = (changes: CatalogChange[], refreshAll = false) => {
      const productIds = new Set(changes.map((change) => change.productId));
      const refreshProductLists =
        refreshAll ||
        changes.some((change) => change.reason === "product" || change.reason === "inventory");
      void queryClient.invalidateQueries({
        predicate: (query) => {
          const key = query.queryKey[0];
          if (typeof key !== "string") return false;
          const isPublicProductQuery = key.startsWith("/api/products");
          if (!isPublicProductQuery) return false;
          if (refreshAll) return true;

          const isProductCollection = key === "/api/products";
          if (isProductCollection && refreshProductLists) return true;
          return cacheHasProduct(query.state.data, productIds);
        },
      });

      const activeCartId = cartIdRef.current;
      if (activeCartId) {
        void queryClient.invalidateQueries({
          queryKey: getGetCartQueryKey(activeCartId),
          exact: true,
          predicate: (query) => {
            if (refreshAll) return true;
            const items = (query.state.data as { items?: Array<{ productId?: number }> } | undefined)?.items;
            return !!items?.some((item) => typeof item.productId === "number" && productIds.has(item.productId));
          },
        });
      }
    };

    const flushChanges = (refreshAll = false) => {
      if (invalidateTimer) clearTimeout(invalidateTimer);
      invalidateTimer = null;
      const changes = pendingChanges;
      pendingChanges = [];
      invalidateCatalog(changes, refreshAll);
    };

    const queueChange = (change: CatalogChange | null) => {
      if (!change) {
        pendingChanges = [];
        flushChanges(true);
        return;
      }
      pendingChanges.push(change);
      if (invalidateTimer) return;
      invalidateTimer = setTimeout(() => flushChanges(), 100);
    };

    const onChange = (event: Event) => {
      const change = parseCatalogChange((event as MessageEvent<string>).data);
      queueChange(change);
    };

    const onOpen = () => {
      if (!reconnectNeedsRefresh) return;
      reconnectNeedsRefresh = false;
      queueChange(null);
    };

    const onError = () => {
      reconnectNeedsRefresh = true;
    };

    const refreshActiveProductCollections = () => {
      if (document.visibilityState !== "visible") return;
      void queryClient.refetchQueries({
        type: "active",
        predicate: (query) => query.queryKey[0] === "/api/products",
      });
    };

    const syncConnection = () => {
      if (document.visibilityState === "hidden") {
        if (catalogFallbackTimer) clearInterval(catalogFallbackTimer);
        catalogFallbackTimer = null;
        if (invalidateTimer) clearTimeout(invalidateTimer);
        invalidateTimer = null;
        pendingChanges = [];
        events?.removeEventListener("catalog-change", onChange);
        events?.removeEventListener("open", onOpen);
        events?.removeEventListener("error", onError);
        events?.close();
        events = null;
      } else if (!events) {
        events = new EventSource("/api/catalog/events");
        events.addEventListener("catalog-change", onChange);
        events.addEventListener("open", onOpen);
        events.addEventListener("error", onError);
      }
      if (document.visibilityState === "visible" && !catalogFallbackTimer) {
        catalogFallbackTimer = setInterval(
          refreshActiveProductCollections,
          PUBLIC_CATALOG_FALLBACK_INTERVAL_MS,
        );
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        pendingChanges = [];
        flushChanges(true);
      }
      syncConnection();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    syncConnection();
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      events?.removeEventListener("catalog-change", onChange);
      events?.removeEventListener("open", onOpen);
      events?.removeEventListener("error", onError);
      events?.close();
      if (catalogFallbackTimer) clearInterval(catalogFallbackTimer);
      if (invalidateTimer) clearTimeout(invalidateTimer);
    };
  }, [queryClient]);

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    const query = searchValue.trim();
    setLocation(query ? `/tienda?search=${encodeURIComponent(query)}` : "/tienda");
    setIsSearchOpen(false);
  };

  return (
    <div className="min-h-[100dvh] flex flex-col overflow-x-hidden bg-background selection:bg-primary selection:text-white">
      <MiniCart />
      <CareersModal open={isCareersOpen} onOpenChange={setIsCareersOpen} />
      <header className={`${isHeroHeader ? "absolute text-white" : "sticky border-border/70 bg-background/90 text-foreground shadow-sm backdrop-blur-xl"} top-0 z-50 w-full border-b transition-all duration-300`}>
        <div ref={headerChromeRef}>
        <div className={`container mx-auto flex min-w-0 items-center gap-2 px-4 transition-all duration-300 md:gap-3 md:px-6 ${isScrolled ? "h-14" : "h-[4.5rem]"}`}>
          <div className="flex min-w-0 flex-1 items-center gap-3 lg:gap-6">
            <Link href="/" className={`group flex shrink-0 items-center ${isHeroHeader ? "text-white" : "text-foreground"}`} aria-label="Pastelería Mallorca">
              <img
                src={mallorcaLogo}
                alt="Mallorca"
                className={cn(
                  "h-9 w-auto object-contain transition-opacity sm:h-10",
                  isHeroHeader ? "drop-shadow-[0_2px_10px_rgba(0,0,0,0.35)]" : "brightness-0",
                )}
              />
            </Link>
            <nav className={`hidden items-center gap-4 text-[0.65rem] font-bold tracking-[0.16em] xl:gap-7 xl:text-[0.68rem] xl:tracking-[0.18em] lg:flex ${isHeroHeader ? "text-white drop-shadow-[0_1px_8px_rgba(0,0,0,0.45)]" : "text-foreground"}`}>
              <Link href="/tienda" className={`transition-colors hover:text-primary ${location === "/tienda" ? "text-primary" : isHeroHeader ? "text-white" : "text-foreground"}`}>
                COMPRA EN LÍNEA
              </Link>
              <Link href="/sucursales" className={`transition-colors hover:text-primary ${location === "/sucursales" ? "text-primary" : isHeroHeader ? "text-white" : "text-foreground"}`}>
                SUCURSALES
              </Link>
            </nav>
          </div>

          {isLargeHeader ? (
            <div className="ml-auto flex min-w-0 max-w-[42%] items-center justify-end gap-1 xl:max-w-none">
              <BranchSelector />
              <FulfillmentSelector />
            </div>
          ) : null}

          <div className="hidden shrink-0 items-center gap-0.5 md:flex">
            {isAdmin && (
              <Link href="/admin">
                <span className={`mr-2 cursor-pointer text-[0.65rem] font-bold tracking-widest transition-colors hover:text-primary ${isHeroHeader ? "text-white drop-shadow-[0_1px_8px_rgba(0,0,0,0.45)]" : "text-foreground"}`}>
                  ADMIN
                </span>
              </Link>
            )}
            <Button variant="ghost" size="icon" className={`hover:text-primary ${isHeroHeader ? "text-white hover:bg-white/10 hover:text-white" : "text-foreground"}`} onClick={() => setIsSearchOpen(true)}>
              <Search className="h-[1.05rem] w-[1.05rem]" />
              <span className="sr-only">Buscar</span>
            </Button>
            <Link href={isSignedIn ? "/cuenta" : "/sign-in"}>
              <Button variant="ghost" size="icon" className={`hover:text-primary ${isHeroHeader ? "text-white hover:bg-white/10 hover:text-white" : "text-foreground"}`}>
                <User className="h-[1.05rem] w-[1.05rem]" />
                <span className="sr-only">Cuenta</span>
              </Button>
            </Link>
            <Button variant="ghost" size="icon" className={`relative hover:text-primary ${isHeroHeader ? "text-white hover:bg-white/10 hover:text-white" : "text-foreground"}`} onClick={openMiniCart}>
              <ShoppingBag className="h-[1.05rem] w-[1.05rem]" />
              {cart && cart.quantity > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
                  {cart.quantity}
                </span>
              )}
              <span className="sr-only">Carrito</span>
            </Button>
          </div>

          <div className="flex shrink-0 items-center gap-0.5 md:hidden">
            <Button variant="ghost" size="icon" className={`hover:text-primary ${isHeroHeader ? "text-white hover:bg-white/10 hover:text-white" : "text-foreground"}`} onClick={() => setIsSearchOpen(true)}>
              <Search className="h-5 w-5" />
              <span className="sr-only">Buscar</span>
            </Button>
            <Button variant="ghost" size="icon" className={`relative hover:text-primary ${isHeroHeader ? "text-white hover:bg-white/10 hover:text-white" : "text-foreground"}`} onClick={openMiniCart}>
              <ShoppingBag className="h-5 w-5" />
              {cart && cart.quantity > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
                  {cart.quantity}
                </span>
              )}
              <span className="sr-only">Carrito</span>
            </Button>
          </div>

          <Button
            variant="ghost"
            size="icon"
            className={`shrink-0 lg:hidden ${isHeroHeader ? "text-white hover:bg-white/10 hover:text-white" : "text-foreground"}`}
            onClick={toggleMenu}
          >
            {isMobileMenuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            <span className="sr-only">Menú</span>
          </Button>
        </div>

        {!isLargeHeader ? (
          <div className={`border-t px-4 py-2 md:px-6 ${isHeroHeader ? "border-white/15 bg-black/20" : "border-border/60 bg-background/80"}`}>
            <div className="container mx-auto flex min-w-0 items-center gap-4 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <BranchSelector />
              <FulfillmentSelector />
            </div>
          </div>
        ) : null}
        </div>

        {isMobileMenuOpen && (
          <div className="flex flex-col gap-2 border-b border-border bg-background px-5 py-4 text-foreground animate-in slide-in-from-top-2 lg:hidden">
            <Link href="/sucursales" className="block border-b border-border py-2 text-lg font-serif text-foreground transition-colors hover:text-primary" onClick={toggleMenu}>
              Sucursales
            </Link>
            <Link href={isSignedIn ? "/cuenta" : "/sign-in"} className="block border-b border-border py-2 text-lg font-serif text-foreground transition-colors hover:text-primary" onClick={toggleMenu}>
              Mi Cuenta
            </Link>
            {isAdmin && (
              <Link href="/admin" className="block py-2 text-lg font-serif text-foreground transition-colors hover:text-primary" onClick={toggleMenu}>
                Administración
              </Link>
            )}
          </div>
        )}

        {isSearchOpen && (
          <div className="absolute inset-x-0 top-full border-b border-border bg-[var(--mallorca-ivory)] px-5 py-8 text-foreground shadow-lg animate-in slide-in-from-top-2">
            <form onSubmit={submitSearch} className="container mx-auto max-w-4xl">
              <div className="mb-5 flex items-center justify-between">
                <span className="mallorca-kicker text-primary">Buscar en Mallorca</span>
                <button type="button" onClick={() => setIsSearchOpen(false)} className="text-muted-foreground hover:text-foreground" aria-label="Cerrar búsqueda">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="flex items-center gap-4 border-b-2 border-foreground pb-3">
                <Search className="h-6 w-6 text-primary" />
                <input
                  autoFocus
                  value={searchValue}
                  onChange={(event) => setSearchValue(event.target.value)}
                  placeholder="¿Qué se te antoja?"
                  className="min-w-0 flex-1 bg-transparent font-serif text-3xl outline-none placeholder:text-muted-foreground/50 md:text-5xl"
                />
                <button type="submit" className="hidden items-center gap-2 text-xs font-bold tracking-widest md:flex">
                  BUSCAR <ArrowUpRight className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
                {["Pasteles", "Panettone", "Croissant", "Chocolate"].map((term) => (
                  <button key={term} type="button" onClick={() => { setSearchValue(term); }} className="hover:text-primary">
                    {term}
                  </button>
                ))}
              </div>
            </form>
          </div>
        )}
      </header>

      <main className="flex-1 flex flex-col">
        {children}
      </main>

      <footer className="mt-auto bg-black text-white">
        <div className="mx-auto max-w-[1180px] px-5 pb-6 pt-10 sm:px-8 md:px-10 md:pt-12">
          <div className="grid grid-cols-1 gap-10 sm:grid-cols-2 sm:gap-x-8 sm:gap-y-10 lg:grid-cols-12 lg:gap-x-8">
            <div className="flex min-w-0 flex-col items-start gap-6 lg:col-span-4">
              <div className="flex w-full items-center justify-between gap-4 sm:justify-start sm:gap-5">
                <Link href="/" aria-label="Pastelería Mallorca" className="inline-flex shrink-0 items-center">
                  <img
                    src={footerLogo}
                    alt="Mallorca Pastelería"
                    className="h-auto w-[124px] max-w-full object-contain"
                  />
                </Link>
                <div className="flex items-center gap-2">
                  {[
                    { href: "https://www.instagram.com/mallorcamx/?hl=es", icon: Instagram, label: "Instagram" },
                  ].map((item) => (
                    <a
                      key={item.label}
                      href={item.href}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={item.label}
                      title={item.label}
                      className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 text-white/70 transition-colors hover:border-[var(--mallorca-red)] hover:bg-[var(--mallorca-red)] hover:text-white"
                    >
                      <item.icon className="h-4 w-4" />
                    </a>
                  ))}
                </div>
              </div>

              <div className="w-full space-y-3 border-t border-white/10 pt-5">
                <h2 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-white/45">
                  Atención a clientes
                </h2>
                <ul className="space-y-2.5 text-[13px] text-white/80">
                  <li>
                    <a
                      href="mailto:atencionaclientes@pasteleria-mallorca.mx"
                      className="inline-flex items-start gap-2.5 transition-colors hover:text-[var(--mallorca-red)]"
                    >
                      <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white/45" />
                      <span className="min-w-0 break-words">
                        atencionaclientes@<wbr />
                        pasteleria&#8209;mallorca.mx
                      </span>
                    </a>
                  </li>
                  <li>
                    <a
                      href={whatsappHref(CUSTOMER_CARE_WHATSAPP)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Abrir WhatsApp 56 1110 2371"
                      className="inline-flex items-center gap-2.5 transition-colors hover:text-[var(--mallorca-red)]"
                    >
                      <WhatsAppIcon className="h-3.5 w-3.5 shrink-0 text-white/45" />
                      <span>56 1110 2371</span>
                    </a>
                  </li>
                </ul>
              </div>
            </div>

            <nav aria-label="Enlaces" className="min-w-0 lg:col-span-2">
              <h2 className="mb-4 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/45">
                Enlaces
              </h2>
              <ul className="space-y-2.5">
                {[
                  { href: "https://www.pasteleria-mallorca.com/", icon: Globe2, label: "Mallorca España" },
                  { href: "https://xetux-e.com/facturacion/webFact", icon: FileText, label: "Facturación" },
                ].map((item) => (
                  <li key={item.label}>
                    <a
                      href={item.href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2.5 text-[13px] text-white/80 transition-colors hover:text-[var(--mallorca-red)]"
                    >
                      <item.icon className="h-3.5 w-3.5 shrink-0 text-white/45" />
                      <span>{item.label}</span>
                    </a>
                  </li>
                ))}
                <li>
                  <button
                    type="button"
                    onClick={() => setIsCareersOpen(true)}
                    className="inline-flex items-center gap-2.5 text-[13px] text-white/80 transition-colors hover:text-[var(--mallorca-red)]"
                  >
                    <BriefcaseBusiness className="h-3.5 w-3.5 shrink-0 text-white/45" />
                    <span>Bolsa de trabajo</span>
                  </button>
                </li>
              </ul>
            </nav>

            <div className="min-w-0 sm:col-span-2 lg:col-span-6">
              <div className="mb-4 flex items-baseline justify-between gap-3">
                <h2 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-white/45">
                  Sucursales
                </h2>
                <Link
                  href="/sucursales"
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-white/60 transition-colors hover:text-[var(--mallorca-red)]"
                >
                  Ver todas <ArrowUpRight className="h-3 w-3" />
                </Link>
              </div>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:gap-8">
                {(footerBranches || []).slice(0, 4).map((branch) => (
                  <div
                    key={branch.id}
                    className="flex min-w-0 flex-col"
                  >
                    <h3 className="text-[14px] font-semibold tracking-tight">
                      <Link
                        href={`/sucursales/${branch.slug}`}
                        className="transition-colors hover:text-[var(--mallorca-red)]"
                      >
                        {branch.name.replace(/^Mallorca\s+/i, "")}
                      </Link>
                    </h3>
                    <div className="mt-2.5 space-y-2 text-[12px] leading-snug text-white/65">
                      <a
                        href={branch.mapsUrl || `/sucursales/${branch.slug}`}
                        target={branch.mapsUrl ? "_blank" : undefined}
                        rel={branch.mapsUrl ? "noreferrer" : undefined}
                        className="flex items-start gap-2 transition-colors hover:text-[var(--mallorca-red)]"
                      >
                        <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-60" />
                        <span className="line-clamp-2">{branch.address}</span>
                      </a>
                      {(branch.whatsapp || branch.phone) && (
                        <a
                          href={whatsappHref(branch.whatsapp || branch.phone)}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Abrir WhatsApp ${branch.phone || branch.whatsapp}`}
                          className="flex items-center gap-2 transition-colors hover:text-[var(--mallorca-red)]"
                        >
                          <WhatsAppIcon className="h-3.5 w-3.5 shrink-0 opacity-60" />
                          <span>{branch.phone || branch.whatsapp}</span>
                        </a>
                      )}
                      {branch.email && (
                        <a
                          href={`mailto:${branch.email}`}
                          className="flex min-w-0 items-start gap-2 transition-colors hover:text-[var(--mallorca-red)]"
                        >
                          <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-60" />
                          <span className="min-w-0 break-words">
                            {branch.email.split("@")[0]}@<wbr />
                            {branch.email.split("@").slice(1).join("@").replace(/-/g, "\u2011")}
                          </span>
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-10 flex items-center gap-4 border-t border-white/10 pr-16 pt-5 text-[11px] text-white/40 sm:pr-20 xl:pr-0">
            <div className="flex flex-1 flex-wrap gap-x-5 gap-y-1.5">
              <span>© {new Date().getFullYear()} Pastelería Mallorca</span>
              <Link href="/aviso-de-privacidad" className="transition-colors hover:text-white">
                Aviso de Privacidad
              </Link>
              <Link href="/terminos-y-condiciones" className="transition-colors hover:text-white">
                Términos y condiciones
              </Link>
            </div>
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
              aria-label="Volver arriba"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/20 text-white/60 transition-colors hover:border-[var(--mallorca-red)] hover:text-[var(--mallorca-red)]"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </footer>

      {isQuickLinksOpen ? (
        <button
          type="button"
          aria-label="Cerrar accesos rápidos"
          className="fixed inset-0 z-30 bg-[#1c1410]/35 backdrop-blur-[2px]"
          onClick={() => setIsQuickLinksOpen(false)}
        />
      ) : null}
      <nav aria-label="Accesos rápidos" className="pointer-events-none fixed bottom-24 right-4 z-40 flex flex-col items-end gap-3 sm:bottom-6 sm:right-6">
        {isQuickLinksOpen ? (
          <>
            <button
              type="button"
              onClick={() => {
                setIsQuickLinksOpen(false);
                setIsCareersOpen(true);
              }}
              aria-label="Bolsa de trabajo"
              className="pointer-events-auto flex items-center gap-3 rounded-full bg-white py-1.5 pl-4 pr-1.5 text-[#1c1c1c] shadow-[0_12px_28px_rgba(28,20,16,0.22)] animate-in fade-in slide-in-from-bottom-2 transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mallorca-red)]"
            >
              <span className="text-sm font-semibold leading-tight">Bolsa de trabajo</span>
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#e58c32] text-white">
                <BriefcaseBusiness className="h-5 w-5" />
              </span>
            </button>
            {[
              {
                href: whatsappHref(CUSTOMER_CARE_WHATSAPP),
                label: "Escríbenos",
                aria: "Escríbenos por WhatsApp al 56 1110 2371",
                icon: WhatsAppIcon,
                tone: "bg-[#25D366]",
              },
              {
                href: "https://xetux-e.com/facturacion/webFact",
                label: "Facturación",
                aria: "Facturación",
                icon: FileText,
                tone: "bg-[#e9a11a]",
              },
            ].map((item) => (
              <a
                key={item.href}
                href={item.href}
                target="_blank"
                rel="noreferrer"
                aria-label={item.aria}
                className="pointer-events-auto flex items-center gap-3 rounded-full bg-white py-1.5 pl-4 pr-1.5 text-[#1c1c1c] shadow-[0_12px_28px_rgba(28,20,16,0.22)] animate-in fade-in slide-in-from-bottom-2 transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mallorca-red)]"
              >
                <span className="text-sm font-semibold leading-tight">{item.label}</span>
                <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white", item.tone)}>
                  <item.icon className="h-5 w-5" />
                </span>
              </a>
            ))}
          </>
        ) : null}
        <div className="relative">
          {!isQuickLinksOpen ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-2 -right-1 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-white text-[var(--mallorca-cacao)] shadow-md ring-1 ring-black/10 animate-bounce"
            >
              <Pointer className="h-3.5 w-3.5 -rotate-12" />
            </span>
          ) : null}
          <button
            type="button"
            aria-label={isQuickLinksOpen ? "Ocultar accesos rápidos" : "Mostrar accesos rápidos"}
            aria-expanded={isQuickLinksOpen}
            onClick={() => setIsQuickLinksOpen((open) => !open)}
            className="pointer-events-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--mallorca-red)] text-white shadow-[0_10px_24px_rgba(212,59,43,0.45)] transition-transform hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--mallorca-red)]"
          >
            {isQuickLinksOpen ? <X className="h-6 w-6" /> : <MoreVertical className="h-6 w-6" />}
          </button>
        </div>
      </nav>
    </div>
  );
}
