import type { ProductCard as ProductCardType } from "@workspace/api-client-react";
import { Link } from "wouter";
import { cn } from "@/lib/utils";
import { ArrowUpRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCart } from "@/lib/cart-context";
import { useAddCartItem, useCreateCartSession } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { writeCartCache } from "@/lib/cart-cache";
import { useState } from "react";
import { ImageWithFallback } from "@/components/image-with-fallback";
import { formatMxn, productAvailabilityCopy } from "@/lib/availability-copy";
import { track } from "@/lib/analytics";
import { isStaleCartMutationError } from "@/lib/cart-recovery";
import { toastStorefrontNotice } from "@/components/storefront-notice";

interface ProductCardProps {
  product: ProductCardType;
  className?: string;
  showBranchAvailability?: boolean;
}

export function ProductCard({ product, className, showBranchAvailability = false }: ProductCardProps) {
  const { cartId, branchId, selectedTime, setCartSession, clearCartSession, openBranchPicker, openMiniCart } = useCart();
  const addCartItem = useAddCartItem();
  const createSession = useCreateCartSession();
  const queryClient = useQueryClient();
  const [isAdding, setIsAdding] = useState(false);

  const pageAvailability = showBranchAvailability ? product.availability?.[0] : undefined;
  const activeAvailability = pageAvailability
    ?? (branchId
      ? product.availability?.find((availability) => availability.branchId === branchId)
      : undefined);
  const leadMinutes = Math.max(
    (product.minimumLeadTimeHours ?? 0) * 60,
    activeAvailability?.preparationTimeMinutes ?? 0,
  );
  const scheduleOk = !selectedTime
    || new Date(selectedTime).getTime() >= Date.now() + leadMinutes * 60_000;
  const availabilityLabel = pageAvailability || branchId
    ? productAvailabilityCopy({
        branchName: activeAvailability?.branchName,
        available: activeAvailability?.available,
        inventory: activeAvailability?.inventory,
        leadMinutes,
        hasSchedule: Boolean(selectedTime),
        scheduleOk,
      })
    : null;
  const canQuickAdd = (
    Boolean(activeAvailability?.available && (activeAvailability.inventory ?? 0) > 0)
    || (!pageAvailability && !branchId)
  ) && scheduleOk;
  const currentPrice = activeAvailability?.price ?? product.price;
  const currentSalePrice = activeAvailability
    ? activeAvailability.salePrice
    : product.salePrice;

  const createFreshCart = async (activeBranchId: number) => {
    const session = await createSession.mutateAsync({ data: { branchId: activeBranchId } });
    setCartSession(
      session.id,
      activeBranchId,
      (session as { accessToken?: string }).accessToken ?? null,
    );
    return session.id;
  };

  const handleQuickAdd = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (branchId && !canQuickAdd) return;
    setIsAdding(true);
    try {
      let activeBranchId = branchId;
      if (!activeBranchId) {
        activeBranchId = await openBranchPicker();
        if (!activeBranchId) return;
      }
      let activeCartId = cartId;
      if (!activeCartId) {
        activeCartId = await createFreshCart(activeBranchId);
      }
      let updated;
      try {
        updated = await addCartItem.mutateAsync({
          id: activeCartId,
          data: { productId: product.id, quantity: 1, variantId: null },
        });
      } catch (error) {
        if (!isStaleCartMutationError(error)) throw error;
        clearCartSession();
        activeCartId = await createFreshCart(activeBranchId);
        updated = await addCartItem.mutateAsync({
          id: activeCartId,
          data: { productId: product.id, quantity: 1, variantId: null },
        });
      }
      writeCartCache(queryClient, updated);
      track("add_to_cart", { productId: product.id, name: product.name, quantity: 1, value: currentSalePrice ?? currentPrice });
      openMiniCart();
    } catch (error: unknown) {
      toastStorefrontNotice(error, {
        title: "No pudimos añadirlo a tu bolsa",
        description: "Inténtalo de nuevo en un momento.",
      });
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <article className={cn("group flex flex-col", className)}>
      <Link href={`/producto/${product.slug}`} className="block">
        <div className="relative aspect-[3/4] overflow-hidden bg-[var(--mallorca-sand)] p-3 sm:aspect-[4/5] sm:p-5 md:p-[25px]">
          <ImageWithFallback
            src={product.imageUrl}
            alt={product.name}
            className="mallorca-image h-full w-full object-contain object-center transition-transform duration-700 ease-out group-hover:scale-[1.025]"
            loading="lazy"
            fallback={<div role="img" aria-label={`${product.name}: imagen no disponible`} className="flex h-full w-full items-center justify-center bg-secondary/50 text-muted-foreground"><span className="font-serif italic text-sm">Imagen no disponible</span></div>}
          />
          
          <div className="absolute left-2.5 top-2.5 flex flex-col gap-1.5 sm:left-4 sm:top-4 sm:gap-2">
            {product.featured && (
                <span className="bg-[var(--mallorca-cacao)] px-2 py-1 text-[10px] uppercase tracking-widest text-white">
                Destacado
              </span>
            )}
            {product.seasonal && (
                <span className="bg-[var(--mallorca-cherry)] px-2 py-1 text-[10px] uppercase tracking-widest text-white">
                Temporada
              </span>
            )}
            {availabilityLabel && (
              <span className="bg-background/90 text-foreground text-[10px] uppercase tracking-widest px-2 py-1 backdrop-blur-sm">
                {availabilityLabel}
              </span>
            )}
          </div>
          <span className="absolute bottom-4 right-4 flex h-10 w-10 translate-y-2 items-center justify-center rounded-full bg-[var(--mallorca-ivory)] text-primary opacity-0 shadow-sm transition-all duration-300 group-hover:translate-y-0 group-hover:opacity-100">
            <ArrowUpRight className="h-4 w-4" />
          </span>
        </div>
      </Link>

      <div className="flex flex-1 flex-col pt-4">
        <Link href={`/producto/${product.slug}`} className="block">
          <span className="mallorca-kicker text-primary">{product.categoryName}</span>
          <div className="mb-1 mt-2 flex items-start justify-between gap-2">
             <h3 className="line-clamp-2 font-serif text-base leading-tight text-foreground transition-colors group-hover:text-primary sm:text-xl">
              {product.name}
            </h3>
          </div>
           <p className="mb-3 line-clamp-2 text-[11px] leading-snug text-muted-foreground sm:line-clamp-1 sm:text-sm">
            {product.shortDescription}
          </p>
        </Link>

        <div className="mt-auto flex items-center justify-between gap-3 border-t border-[var(--mallorca-cacao)]/10 pt-3">
          <div className="flex items-baseline gap-2">
            {!branchId && !showBranchAvailability ? (
              <span className="text-base font-semibold tracking-tight text-[var(--mallorca-cacao)] tabular-nums sm:text-lg">
                {formatMxn(product.salePrice ?? product.price)}
              </span>
            ) : currentSalePrice != null && currentSalePrice < currentPrice ? (
              <>
                <span className="text-base font-semibold tracking-tight text-[var(--mallorca-red)] tabular-nums sm:text-lg">
                  {formatMxn(currentSalePrice)}
                </span>
                <span className="text-xs text-muted-foreground line-through tabular-nums sm:text-sm">
                  {formatMxn(currentPrice)}
                </span>
              </>
            ) : (
              <span className="text-base font-semibold tracking-tight text-[var(--mallorca-cacao)] tabular-nums sm:text-lg">
                {formatMxn(currentPrice)}
              </span>
            )}
          </div>
          {canQuickAdd ? (
            <Button
              type="button"
              size="sm"
              onClick={handleQuickAdd}
              disabled={isAdding}
              className="h-9 gap-1.5 rounded-full bg-[var(--mallorca-red)] px-3.5 text-xs font-semibold tracking-wide text-white shadow-sm transition-all hover:bg-[var(--mallorca-red-dark)] hover:shadow active:scale-[0.98] sm:px-4"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{isAdding ? "Añadiendo…" : "Añadir"}</span>
            </Button>
          ) : (
            <Link
              href={`/producto/${product.slug}`}
              className="inline-flex h-9 items-center rounded-full border border-[var(--mallorca-cacao)]/20 px-3.5 text-xs font-semibold tracking-wide text-[var(--mallorca-cacao)] transition-colors hover:border-[var(--mallorca-red)] hover:text-[var(--mallorca-red)]"
            >
              Ver opciones
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
