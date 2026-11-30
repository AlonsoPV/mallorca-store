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
    setCartSession(session.id, activeBranchId);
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
        <div className="relative aspect-[4/5] overflow-hidden bg-[var(--mallorca-sand)] p-[25px]">
          <ImageWithFallback
            src={product.imageUrl}
            alt={product.name}
            className="mallorca-image h-full w-full object-cover object-center transition-transform duration-700 ease-out group-hover:scale-[1.025]"
            loading="lazy"
            fallback={<div role="img" aria-label={`${product.name}: imagen no disponible`} className="flex h-full w-full items-center justify-center bg-secondary/50 text-muted-foreground"><span className="font-serif italic text-sm">Imagen no disponible</span></div>}
          />
          
          <div className="absolute left-4 top-4 flex flex-col gap-2">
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

        <div className="mt-auto flex items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2">
            {!branchId && !showBranchAvailability ? (
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground sm:text-xs">Desde {formatMxn(product.salePrice ?? product.price)}</span>
            ) : currentSalePrice != null && currentSalePrice < currentPrice ? (
              <>
                <span className="text-xs font-medium text-primary sm:text-base">{formatMxn(currentSalePrice)}</span>
                <span className="hidden text-sm text-muted-foreground line-through sm:inline">{formatMxn(currentPrice)}</span>
              </>
            ) : (
               <span className="text-xs font-medium text-foreground sm:text-base">{formatMxn(currentPrice)}</span>
            )}
          </div>
          {canQuickAdd ? (
             <Button type="button" variant="ghost" size="sm" onClick={handleQuickAdd} disabled={isAdding} className="h-8 gap-1 px-1 text-primary hover:bg-primary/10 hover:text-primary sm:h-9 sm:px-2">
              <Plus className="h-4 w-4" />
               <span className="hidden text-xs font-bold tracking-wide sm:inline">{isAdding ? "Añadiendo" : "Añadir"}</span>
            </Button>
          ) : (
             <Link href={`/producto/${product.slug}`} className="editorial-link whitespace-nowrap text-[10px] font-bold tracking-wide text-primary sm:text-xs">
              Ver opciones
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
