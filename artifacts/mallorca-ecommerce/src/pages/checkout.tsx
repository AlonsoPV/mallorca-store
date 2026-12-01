import { StoreLayout } from "@/components/layout/store-layout";
import { useCart } from "@/lib/cart-context";
import {
  useGetCart,
  useValidateDelivery,
  useListFulfillmentSlots,
  useCreateOrder,
  startOrderPayment,
  usePreviewOrder,
  useListCheckoutPaymentMethods,
  OrderInputFulfillmentMethod,
  getGetCartQueryKey,
  getListFulfillmentSlotsQueryKey,
  getListCheckoutPaymentMethodsQueryKey,
  type AdminOrderPreview,
  type PaymentMethod,
} from "@workspace/api-client-react";
import { useAppUser } from "@/lib/app-auth";
import { Link, useLocation, Redirect } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { PaymentProviderLogo, paymentProviderTitle } from "@/components/payment-provider-logo";
import { PageSeo } from "@/components/seo/page-seo";
import { MapPin, ArrowLeft, Loader2, Clock, AlertCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { addDays, format } from "date-fns";
import { es } from "date-fns/locale";
import { cartLeadNotice, formatMxn, resolveFulfillmentMethod } from "@/lib/availability-copy";
import { isCartNotFoundError, isLikelyCreatedOrderError } from "@/lib/cart-recovery";
import {
  clearLegacyGuestOrderUrl,
  readLastGuestOrderUrl,
  rememberGuestOrderUrl,
} from "@/lib/guest-order-storage";
import { toastStorefrontMessage, toastStorefrontNotice } from "@/components/storefront-notice";
import {
  assertDeliveryPaymentAllowed,
  checkoutCtaLabel,
  checkoutPayCopy,
  isOnlineCheckoutPayment,
  selectCheckoutPaymentMethod,
} from "@/lib/checkout-payment";
import { track } from "@/lib/analytics";
import {
  formatSlotTime,
  mexicoToday,
  mexicoTodayLocalDate,
  sameSlot,
  slotToIso,
} from "@/lib/slot-time";

export default function CheckoutPage() {
  const {
    cartId,
    branchId,
    selectedDate,
    selectedTime,
    fulfillmentMethod,
    setFulfillmentMethod,
    setFulfillmentContext,
    clearCartSession,
  } = useCart();
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const { data: cart, isLoading: isLoadingCart } = useGetCart(cartId!, {
    query: { enabled: !!cartId, queryKey: getGetCartQueryKey(cartId!) }
  });

  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [street, setStreet] = useState("");
  const [number, setNumber] = useState("");
  const [colonia, setColonia] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [checkoutDate, setCheckoutDate] = useState(() => {
    const today = mexicoToday();
    return selectedDate && selectedDate >= today ? selectedDate : today;
  });
  const [selectedSlot, setSelectedSlot] = useState(() => {
    const today = mexicoToday();
    if (!selectedTime) return "";
    if (selectedDate && selectedDate < today) return "";
    return selectedTime;
  });
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("CASH_ON_PICKUP");
  const { user, isSignedIn } = useAppUser();

  const CHECKOUT_DRAFT_KEY = "mallorca_checkout_draft";

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(CHECKOUT_DRAFT_KEY);
      if (!raw) return;
      const draft = JSON.parse(raw) as {
        customerName?: string;
        customerEmail?: string;
        customerPhone?: string;
        notes?: string;
        street?: string;
        number?: string;
        colonia?: string;
        postalCode?: string;
      };
      if (draft.customerName) setCustomerName(draft.customerName);
      if (draft.customerEmail) setCustomerEmail(draft.customerEmail);
      if (draft.customerPhone) setCustomerPhone(draft.customerPhone);
      if (draft.notes) setNotes(draft.notes);
      if (draft.street) setStreet(draft.street);
      if (draft.number) setNumber(draft.number);
      if (draft.colonia) setColonia(draft.colonia);
      if (draft.postalCode) setPostalCode(draft.postalCode);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    sessionStorage.setItem(CHECKOUT_DRAFT_KEY, JSON.stringify({
      customerName, customerEmail, customerPhone, notes, street, number, colonia, postalCode,
    }));
  }, [customerName, customerEmail, customerPhone, notes, street, number, colonia, postalCode]);

  useEffect(() => {
    track("begin_checkout", { cartId, branchId });
  }, [cartId, branchId]);

  useEffect(() => {
    if (isSignedIn && user) {
      if (!customerName) setCustomerName(`${user.firstName || ""} ${user.lastName || ""}`.trim());
      if (!customerEmail) setCustomerEmail(user.primaryEmailAddress?.emailAddress || "");
    }
  }, [isSignedIn, user, customerName, customerEmail]);

  const [lat, setLat] = useState<number | null>(null);
  const [lng, setLng] = useState<number | null>(null);
  const [isGettingLocation, setIsGettingLocation] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    clearLegacyGuestOrderUrl();
  }, []);
  const [redirectingTo, setRedirectingTo] = useState<string | null>(null);
  const [skipPreview, setSkipPreview] = useState(false);

  const validateDelivery = useValidateDelivery();
  const [deliveryInfo, setDeliveryInfo] = useState<{ eligible: boolean; fee: number; reason: string | null } | null>(null);

  const cartRevision = useMemo(() => {
    if (!cart) return "";
    return [
      cart.quantity,
      cart.subtotal,
      cart.maxLeadTimeMinutes,
      ...cart.items.map((item) => `${item.id}:${item.quantity}:${item.unitPrice}:${item.lineTotal}`),
    ].join("|");
  }, [cart]);

  const { data: slots, isLoading: isLoadingSlots, isError: isSlotsError, refetch: refetchSlots } = useListFulfillmentSlots({
    branchId: branchId!,
    date: checkoutDate,
    method: fulfillmentMethod,
    cartId: cartId!,
  }, {
    query: {
      enabled: !!cartId && !!branchId && !!checkoutDate && !!fulfillmentMethod,
      queryKey: [
        ...getListFulfillmentSlotsQueryKey({
          branchId: branchId!,
          date: checkoutDate,
          method: fulfillmentMethod,
          cartId: cartId!,
        }),
        cart?.maxLeadTimeMinutes ?? 0,
        cart?.quantity ?? 0,
      ],
    },
  });

  useEffect(() => {
    const today = mexicoToday();
    if (selectedDate && selectedDate < today) {
      setCheckoutDate(today);
      setSelectedSlot("");
      setFulfillmentContext(today, "");
    }
  }, [selectedDate, setFulfillmentContext]);

  useEffect(() => {
    if (selectedTime) setSelectedSlot(selectedTime);
  }, [selectedTime]);

  const { data: paymentMethods = [] } = useListCheckoutPaymentMethods(
    { branchId: branchId!, fulfillmentMethod },
    {
      query: {
        enabled: !!branchId,
        queryKey: getListCheckoutPaymentMethodsQueryKey({ branchId: branchId!, fulfillmentMethod }),
      },
    },
  );

  useEffect(() => {
    if (!cart?.branch) return;
    const next = resolveFulfillmentMethod(fulfillmentMethod, cart.branch);
    if (next && next !== fulfillmentMethod) {
      setFulfillmentMethod(next);
      setSelectedSlot("");
      setFulfillmentContext(checkoutDate, "");
    }
  }, [cart?.branch?.id, cart?.branch?.pickupAvailable, cart?.branch?.deliveryAvailable, checkoutDate, fulfillmentMethod, setFulfillmentContext, setFulfillmentMethod]);

  useEffect(() => {
    const next = selectCheckoutPaymentMethod(fulfillmentMethod, paymentMethods, paymentMethod);
    if (next !== paymentMethod) setPaymentMethod(next as PaymentMethod);
  }, [fulfillmentMethod, paymentMethods, paymentMethod]);
  const createOrder = useCreateOrder();
  const previewOrder = usePreviewOrder();
  const [preview, setPreview] = useState<AdminOrderPreview | null>(null);
  const [previewRevision, setPreviewRevision] = useState("");

  const upcomingDays = useMemo(
    () => Array.from({ length: 14 }, (_, index) => addDays(mexicoTodayLocalDate(), index)),
    [],
  );

  const deliverySnapshot = fulfillmentMethod === "delivery"
    ? {
        street,
        externalNumber: number,
        neighborhood: colonia,
        postalCode,
      }
    : undefined;

  const deliveryAddress = [street, number, colonia, postalCode ? `C.P. ${postalCode}` : ""]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");

  const previewBody = cartId && selectedSlot ? {
    cartId,
    fulfillmentMethod,
    scheduledStart: selectedSlot,
    customerEmail: customerEmail || "preview@pasteleriamallorca.mx",
    customerName: customerName || "Preview",
    customerPhone: customerPhone || "0000000000",
    notes,
    deliveryAddress: fulfillmentMethod === "delivery" ? deliveryAddress : undefined,
    deliveryAddressSnapshot: deliverySnapshot,
    deliveryLatitude: fulfillmentMethod === "delivery" ? lat : undefined,
    deliveryLongitude: fulfillmentMethod === "delivery" ? lng : undefined,
  } : null;

  useEffect(() => {
    if (!previewBody || isSubmitting || redirectingTo || skipPreview) return;
    if (fulfillmentMethod === "delivery" && (!lat || !lng || !deliveryInfo?.eligible)) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    const revision = cartRevision;
    const handle = window.setTimeout(async () => {
      try {
        const result = await previewOrder.mutateAsync({ data: previewBody });
        if (!cancelled) {
          setPreview(result);
          setPreviewRevision(revision);
        }
      } catch (error) {
        if (!cancelled) {
          setPreview(null);
          setPreviewRevision("");
        }
        if (isCartNotFoundError(error) || isLikelyCreatedOrderError(error)) {
          setSkipPreview(true);
        }
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [
    cartId,
    cartRevision,
    selectedSlot,
    fulfillmentMethod,
    customerEmail,
    customerName,
    customerPhone,
    deliveryAddress,
    lat,
    lng,
    deliveryInfo?.eligible,
    isSubmitting,
    redirectingTo,
    skipPreview,
  ]);

  const handleGetLocation = () => {
    if (!navigator.geolocation) {
      toastStorefrontMessage("Geolocalización no soportada", "Tu navegador no permite compartir ubicación.");
      return;
    }
    setIsGettingLocation(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        setIsGettingLocation(false);
        setLat(position.coords.latitude);
        setLng(position.coords.longitude);
        if (cart) {
          try {
            const result = await validateDelivery.mutateAsync({
              data: {
                branchId: cart.branch.id,
                latitude: position.coords.latitude,
                longitude: position.coords.longitude,
                subtotal: cart.subtotal
              }
            });
            setDeliveryInfo({ eligible: result.eligible, fee: result.deliveryFee, reason: result.reason });
            if (!result.eligible) {
              toastStorefrontMessage(
                "Envío no disponible",
                result.reason || "Tu ubicación está fuera del área de cobertura.",
              );
            } else {
              toast({ title: "Ubicación confirmada", description: "Estás dentro de nuestra área de entrega." });
            }
          } catch {
            toastStorefrontMessage("No pudimos validar la entrega", "Inténtalo de nuevo en un momento.");
          }
        }
      },
      () => {
        setIsGettingLocation(false);
        toastStorefrontMessage("No pudimos leer tu ubicación", "Concede permiso al navegador e inténtalo de nuevo.");
      }
    );
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cartId || !cart) return;

    if (fulfillmentMethod === "delivery" && (!deliveryInfo?.eligible || !lat || !lng || !deliveryAddress)) {
      toastStorefrontMessage("Revisa tu entrega", "Completa la dirección y comparte tu ubicación para validar cobertura.");
      return;
    }

    if (!checkoutDate || !selectedSlot || !selectedSlotAvailable) {
      toastStorefrontMessage("Falta el horario", "Selecciona fecha y un horario disponible aquí mismo.", "cart");
      return;
    }

    const selectedPayment = selectCheckoutPaymentMethod(fulfillmentMethod, paymentMethods, paymentMethod) as PaymentMethod;
    if (
      fulfillmentMethod === "delivery" &&
      (!assertDeliveryPaymentAllowed(fulfillmentMethod, selectedPayment) ||
        !paymentMethods.some((method) => method.code === selectedPayment))
    ) {
      toastStorefrontMessage(
        "Elige un pago en línea",
        "El envío a domicilio no admite efectivo contra entrega. Activa PayPal o Mercado Pago.",
      );
      return;
    }

    if (isSubmitting || createOrder.isPending) return;
    setIsSubmitting(true);
    try {
      const order = await createOrder.mutateAsync({
        data: {
          cartId,
          fulfillmentMethod,
          scheduledStart: selectedSlot,
          customerEmail,
          customerName,
          customerPhone,
          notes,
          paymentMethod: selectedPayment,
          deliveryAddress: fulfillmentMethod === "delivery" ? deliveryAddress : undefined,
          deliveryAddressSnapshot: deliverySnapshot,
          deliveryLatitude: fulfillmentMethod === "delivery" ? lat ?? undefined : undefined,
          deliveryLongitude: fulfillmentMethod === "delivery" ? lng ?? undefined : undefined,
        }
      });

      try { track("purchase", {
        orderId: order.id,
        value: order.total,
        payment_type: selectedPayment,
        fulfillmentMethod,
      }); } catch { /* Analytics must not interrupt an already-created order. */ }

      const orderUrl = `/pedido/${order.id}/${order.guestAccessToken}`;
      try {
        rememberGuestOrderUrl(orderUrl);
        sessionStorage.removeItem("mallorca_checkout_draft");
      } catch { /* Receipt remains accessible when browser storage is unavailable. */ }
      try { clearCartSession(); } catch { /* Converted carts cannot be reused; retry payment from the receipt. */ }
      const isOnline = isOnlineCheckoutPayment(selectedPayment);
      if (isOnline) {
        try {
          const session = await startOrderPayment(order.id, { guestAccessToken: order.guestAccessToken });
          if (session.redirectUrl) {
            setRedirectingTo(selectedPayment);
            window.location.assign(session.redirectUrl);
            return;
          }
        } catch {
          toastStorefrontMessage(
            "No se pudo abrir el pago",
            "El pedido quedó creado. Puedes reintentar el pago desde el recibo.",
          );
        }
        setLocation(orderUrl);
        return;
      }
      setLocation(orderUrl);
    } catch (err: any) {
      setIsSubmitting(false);
      if (isCartNotFoundError(err) || isLikelyCreatedOrderError(err)) {
        setSkipPreview(true);
        try {
          const last = readLastGuestOrderUrl();
          if (last) {
            setLocation(last);
            return;
          }
        } catch { /* Fall through if storage is unavailable. */ }
        if (isCartNotFoundError(err)) {
          try { clearCartSession(); } catch { /* */ }
          toastStorefrontMessage(
            "Este carrito ya se convirtió en pedido",
            "Si ya confirmaste, entra desde el recibo o reintenta el pago ahí. Si no, arma un carrito nuevo.",
            "cart",
          );
          return;
        }
        toastStorefrontMessage(
          "No se confirmó el pedido en pantalla",
          "Si el pedido aparece en tu correo o en Pedidos, no vuelvas a confirmar. Reintenta el pago desde el recibo.",
          "cart",
        );
        return;
      }
      toastStorefrontNotice(err, {
        title: "No se pudo crear el pedido",
        description: "Revisa tu bolsa e inténtalo de nuevo.",
      });
    }
  };

  const freshPreview = previewRevision === cartRevision ? preview : null;
  const fallbackTotal = (cart?.subtotal || 0) + (fulfillmentMethod === "delivery" && deliveryInfo?.eligible ? deliveryInfo.fee : 0);
  const subtotal = freshPreview?.subtotal ?? cart?.subtotal ?? 0;
  const deliveryFee = freshPreview?.deliveryFee ?? (fulfillmentMethod === "delivery" && deliveryInfo?.eligible ? deliveryInfo.fee : 0);
  const discount = (freshPreview?.promotionDiscountTotal ?? 0) + (freshPreview?.discountAmount ?? 0) + (freshPreview?.couponDiscount ?? 0);
  const total = freshPreview?.total ?? fallbackTotal;
  const minimumOrder = cart?.branch.minimumOrder ?? 0;
  const minimumRemaining = Math.max(0, minimumOrder - (freshPreview?.subtotal ?? cart?.subtotal ?? 0));
  const selectedSlotAvailable = !isSlotsError && Boolean(
    slots?.some((slot) => sameSlot(slot.start, selectedSlot) && slot.available),
  );

  useEffect(() => {
    if (isLoadingSlots || isSlotsError || !slots || !selectedSlot) return;
    const match = slots.find((slot) => sameSlot(slot.start, selectedSlot));
    if (!match?.available) {
      setSelectedSlot("");
      setFulfillmentContext(checkoutDate, "");
      return;
    }
    const iso = slotToIso(match.start);
    if (iso !== selectedSlot) {
      setSelectedSlot(iso);
      setFulfillmentContext(checkoutDate, iso);
    }
  }, [checkoutDate, isLoadingSlots, isSlotsError, selectedSlot, setFulfillmentContext, slots]);
  const priceChanges = (freshPreview?.lines ?? []).flatMap((line) => {
    const cartLine = cart?.items.find((item) => item.productId === line.productId && item.quantity === line.quantity)
      ?? cart?.items.find((item) => item.productId === line.productId);
    if (!cartLine || Math.abs(cartLine.unitPrice - line.unitPrice) < 0.01) return [];
    return [`El precio de ${line.name} cambió de ${formatMxn(cartLine.unitPrice)} a ${formatMxn(line.unitPrice)}.`];
  });
  const availabilityChanges = (freshPreview?.lines ?? [])
    .filter((line) => !line.available)
    .map((line) => line.reason || `${line.name} ya no está disponible.`);

  if (isLoadingCart) {
    return (
      <StoreLayout>
        <div className="container mx-auto px-4 py-8 animate-pulse text-center">
          <Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" />
        </div>
      </StoreLayout>
    );
  }

  if (!isLoadingCart && !isSubmitting && !redirectingTo && (!cart || cart.items.length === 0)) {
    return <Redirect to="/carrito" />;
  }

  if (!cart) {
    if (redirectingTo) {
      return (
        <StoreLayout>
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--mallorca-cacao)]/70 px-6 text-center text-white">
            <div>
              <PaymentProviderLogo provider={redirectingTo} className="mx-auto mb-4 h-8 w-auto max-w-[10rem] brightness-0 invert" />
              <p className="mallorca-kicker text-white/70">Pago seguro</p>
              <p className="mt-2 font-serif text-2xl">
                Redirigiendo a {paymentProviderTitle(redirectingTo) ?? "el pago"}…
              </p>
              <p className="mt-2 text-sm text-white/75">No cierres esta ventana ni pulses atrás.</p>
            </div>
          </div>
        </StoreLayout>
      );
    }
    return null;
  }

  const payCopy = checkoutPayCopy(fulfillmentMethod, paymentMethod, paymentMethods.length);
  const ctaLabel = checkoutCtaLabel(fulfillmentMethod, paymentMethod, paymentMethods.length);
  const deliveryNeedsOnlinePay = fulfillmentMethod === "delivery" && paymentMethods.length === 0;

  return (
    <StoreLayout>
      <PageSeo title="Checkout" path="/checkout" noindex />
      <div className="container mx-auto px-4 py-5 md:py-8 pb-32 lg:pb-12">
        <Link href="/carrito" className="inline-flex items-center text-sm font-medium text-muted-foreground hover:text-foreground mb-4 transition-colors">
          <ArrowLeft className="w-4 h-4 mr-2" />
          Volver a la bolsa
        </Link>

        <div className="mb-5">
          <span className="mallorca-kicker text-primary">Confirmar pedido</span>
          <h1 className="mallorca-display mt-2 text-3xl md:text-4xl">Contacto, entrega y horario</h1>
          <p className="mt-2 text-sm text-muted-foreground">Una sola página. {payCopy}.</p>
        </div>

        <form id="checkout-form" onSubmit={handleCheckout} className="flex min-w-0 flex-col lg:flex-row gap-8">
          <div className="w-full min-w-0 lg:w-2/3 space-y-8">
            <section>
              <h2 className="font-serif text-xl mb-4">1. Contacto</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <Label htmlFor="name">¿A nombre de quién lo preparamos?</Label>
                  <Input id="name" value={customerName} onChange={e => setCustomerName(e.target.value)} required className="mt-1" />
                </div>
                <div>
                  <Label htmlFor="email">Tu correo</Label>
                  <Input id="email" type="email" value={customerEmail} onChange={e => setCustomerEmail(e.target.value)} required className="mt-1" />
                </div>
                <div>
                  <Label htmlFor="phone">Tu teléfono</Label>
                  <Input id="phone" type="tel" value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} required className="mt-1" />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="notes">Notas (opcional)</Label>
                  <Textarea id="notes" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Instrucciones especiales" className="mt-1" />
                </div>
              </div>
            </section>

            <section>
              <h2 className="font-serif text-xl mb-4 flex items-center gap-2">
                <MapPin className="w-5 h-5 text-primary" />
                2. Entrega
              </h2>
              <p className="mb-3 text-sm text-muted-foreground">Sucursal: <span className="font-medium text-foreground">{cart.branch.name}</span></p>
              <RadioGroup
                value={fulfillmentMethod}
                onValueChange={(val: OrderInputFulfillmentMethod) => {
                  setFulfillmentMethod(val);
                  setSelectedSlot("");
                  setFulfillmentContext(checkoutDate, "");
                  track("fulfillment_selected", { method: val });
                }}
                className="grid grid-cols-1 sm:grid-cols-2 gap-3"
              >
                <div className={`border p-4 cursor-pointer ${fulfillmentMethod === "pickup" ? "border-primary bg-primary/5" : "border-border"} ${!cart.branch.pickupAvailable ? "opacity-50 pointer-events-none" : ""}`} onClick={() => {
                  if (!cart.branch.pickupAvailable) return;
                  setFulfillmentMethod("pickup");
                  setSelectedSlot("");
                  setFulfillmentContext(checkoutDate, "");
                  track("fulfillment_selected", { method: "pickup" });
                }}>
                  <RadioGroupItem value="pickup" id="pickup" className="sr-only" disabled={!cart.branch.pickupAvailable} />
                  <Label htmlFor="pickup" className="font-semibold cursor-pointer">Recoger en sucursal</Label>
                  {cart.branch.pickupAvailable ? (
                    <p className="text-sm text-muted-foreground mt-1">Sin costo extra. Pagas al recoger.</p>
                  ) : (
                    <p className="text-sm text-destructive mt-1">Esta sucursal no ofrece recolección.</p>
                  )}
                </div>
                <div className={`border p-4 cursor-pointer ${fulfillmentMethod === "delivery" ? "border-primary bg-primary/5" : "border-border"} ${!cart.branch.deliveryAvailable ? "opacity-50 pointer-events-none" : ""}`} onClick={() => {
                  if (!cart.branch.deliveryAvailable) return;
                  setFulfillmentMethod("delivery");
                  setSelectedSlot("");
                  setFulfillmentContext(checkoutDate, "");
                  track("fulfillment_selected", { method: "delivery" });
                }}>
                  <RadioGroupItem value="delivery" id="delivery" className="sr-only" disabled={!cart.branch.deliveryAvailable} />
                  <Label htmlFor="delivery" className="font-semibold cursor-pointer">Envío a domicilio</Label>
                  {cart.branch.deliveryAvailable ? (
                    <p className="text-sm text-muted-foreground mt-1">Pagas en línea. Cobertura por GPS.</p>
                  ) : (
                    <p className="text-sm text-destructive mt-1">Esta sucursal no ofrece domicilio.</p>
                  )}
                </div>
              </RadioGroup>

              {fulfillmentMethod === "delivery" && (
                <div className="mt-4 p-4 border border-border bg-secondary/10 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                      <Label htmlFor="street">Calle</Label>
                      <Input id="street" value={street} onChange={(e) => setStreet(e.target.value)} required className="mt-1" />
                    </div>
                    <div>
                      <Label htmlFor="number">Número</Label>
                      <Input id="number" value={number} onChange={(e) => setNumber(e.target.value)} required className="mt-1" />
                    </div>
                    <div>
                      <Label htmlFor="colonia">Colonia</Label>
                      <Input id="colonia" value={colonia} onChange={(e) => setColonia(e.target.value)} required className="mt-1" />
                    </div>
                    <div>
                      <Label htmlFor="cp">C.P.</Label>
                      <Input id="cp" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} required className="mt-1" />
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    La dirección es para el repartidor. El GPS confirma si estás dentro del radio de {cart.branch.name}; no geocodificamos la calle.
                  </p>
                  <div className="flex flex-col sm:flex-row items-center gap-3">
                    <Button type="button" variant="outline" onClick={handleGetLocation} disabled={isGettingLocation} className="w-full sm:w-auto">
                      {isGettingLocation ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <MapPin className="w-4 h-4 mr-2" />}
                      Compartir ubicación
                    </Button>
                    <div className="text-sm text-muted-foreground">
                      {lat && lng ? <span className="text-primary font-medium">Cobertura validada</span> : "Requerido para validar cobertura"}
                    </div>
                  </div>
                  {deliveryInfo && !deliveryInfo.eligible && (
                    <div className="bg-destructive/10 p-3 border border-destructive/20 text-destructive text-sm flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 mt-0.5" />
                      <span>{deliveryInfo.reason}</span>
                    </div>
                  )}
                </div>
              )}
            </section>

            {deliveryNeedsOnlinePay ? (
              <section>
                <h2 className="font-serif text-xl mb-4">3. Forma de pago</h2>
                <div className="border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
                  El envío a domicilio se paga en línea. No hay PayPal ni Mercado Pago activos para esta sucursal.
                </div>
              </section>
            ) : paymentMethods.length > 0 ? (
              <section>
                <h2 className="font-serif text-xl mb-4">3. Forma de pago</h2>
                <RadioGroup
                  value={paymentMethod}
                  onValueChange={(value) => setPaymentMethod(value as PaymentMethod)}
                  className="space-y-3"
                >
                  {paymentMethods.map((method) => (
                    <div
                      key={method.code}
                      className={`border p-4 cursor-pointer ${paymentMethod === method.code ? "border-primary bg-primary/5" : "border-border"}`}
                      onClick={() => setPaymentMethod(method.code as PaymentMethod)}
                    >
                      <RadioGroupItem value={method.code} id={`pay-${method.code}`} className="sr-only" />
                      <Label htmlFor={`pay-${method.code}`} className="flex cursor-pointer items-center gap-3 font-semibold">
                        <PaymentProviderLogo provider={method.code} className="h-7 w-auto max-w-[9rem]" />
                        {method.customerLabel}
                      </Label>
                      <p className="text-sm text-muted-foreground mt-1">
                        {method.code === "PAYPAL"
                          ? "Te redirigimos a PayPal para pagar en MXN. El cobro se confirma al volver a la tienda."
                          : method.code === "MERCADO_PAGO" || method.code === "ONLINE"
                            ? "Te redirigimos a Mercado Pago para pagar en MXN."
                            : method.customerDescription}
                      </p>
                    </div>
                  ))}
                </RadioGroup>
              </section>
            ) : null}

            <section>
              <h2 className="font-serif text-xl mb-4 flex items-center gap-2">
                <Clock className="w-5 h-5 text-primary" />
                {paymentMethods.length > 0 || deliveryNeedsOnlinePay ? "4. Fecha y horario" : "3. Fecha y horario"}
              </h2>
              <div className="flex min-w-0 gap-2 overflow-x-auto pb-2">
                {upcomingDays.map((day) => {
                  const value = format(day, "yyyy-MM-dd");
                  const selected = checkoutDate === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => {
                        setCheckoutDate(value);
                        setSelectedSlot("");
                        setFulfillmentContext(value, "");
                        track("date_selected", { date: value, source: "checkout" });
                      }}
                      className={`min-w-[4.5rem] border px-3 py-2 text-center text-sm ${selected ? "border-primary bg-primary text-white" : "border-border"}`}
                    >
                      <span className="block text-[10px] uppercase">{format(day, "EEE", { locale: es })}</span>
                      <span className="font-serif text-lg">{format(day, "d")}</span>
                    </button>
                  );
                })}
              </div>
              {isLoadingSlots ? (
                <div className="mt-4 flex items-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Consultando horarios {fulfillmentMethod}</div>
              ) : isSlotsError ? (
                <div role="alert" className="mt-4 space-y-2 text-sm text-destructive">
                  <p>No pudimos consultar los horarios de la sucursal. Inténtalo de nuevo.</p>
                  <Button type="button" variant="outline" size="sm" onClick={() => void refetchSlots()}>Reintentar</Button>
                </div>
              ) : slots?.length ? (
                <>
                  {cartLeadNotice(cart.maxLeadTimeMinutes) ? (
                    <p className="mt-3 text-xs text-muted-foreground">{cartLeadNotice(cart.maxLeadTimeMinutes)}</p>
                  ) : null}
                <div className="mt-4 grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {slots.map((slot) => {
                    const iso = slotToIso(slot.start);
                    const selected = sameSlot(selectedSlot, slot.start);
                    return (
                      <button
                        key={iso}
                        type="button"
                        disabled={!slot.available}
                        aria-pressed={selected}
                        onClick={() => {
                          setSelectedSlot(iso);
                          setFulfillmentContext(checkoutDate, iso);
                          track("time_selected", { time: iso, method: fulfillmentMethod, source: "checkout" });
                        }}
                        className={`border px-3 py-3 text-sm ${selected ? "border-primary bg-primary text-white" : slot.available ? "border-border hover:border-primary" : "cursor-not-allowed text-muted-foreground/50"}`}
                      >
                        {formatSlotTime(slot.start)}
                      </button>
                    );
                  })}
                </div>
                </>
              ) : (
                <p className="mt-4 text-sm text-muted-foreground">
                  {checkoutDate === mexicoToday()
                    ? "Ya no hay horarios disponibles para hoy. Elige otro día."
                    : `Esta fecha no tiene horarios disponibles para ${fulfillmentMethod === "delivery" ? "envío" : "recolección"}. Prueba con otro día.`}
                  {cartLeadNotice(cart.maxLeadTimeMinutes) ? (
                    <span className="mt-1 block">{cartLeadNotice(cart.maxLeadTimeMinutes)}</span>
                  ) : null}
                </p>
              )}
              {selectedSlot && !selectedSlotAvailable && !isLoadingSlots && (
                <p className="mt-3 text-sm text-destructive">Ese horario no está disponible para {fulfillmentMethod === "delivery" ? "envío" : "recolección"}. Elige otro de la lista.</p>
              )}
            </section>
          </div>

          <div className="hidden w-full lg:block lg:w-1/3">
            <div className="bg-secondary/30 border border-border p-6 sticky top-24">
              <h2 className="font-serif text-xl mb-4 border-b border-border pb-3">Resumen</h2>
              <div className="space-y-3 mb-5 text-sm max-h-[240px] overflow-y-auto">
                {cart.items.map(item => (
                  <div key={item.id} className="flex justify-between gap-3">
                    <span><span className="font-medium">{item.quantity}x</span> {item.name}</span>
                    <span>{formatMxn(item.lineTotal)}</span>
                  </div>
                ))}
              </div>
              <div className="border-t border-border pt-4 space-y-2 mb-4 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span>{formatMxn(subtotal)}</span>
                </div>
                {discount > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Descuento</span>
                    <span>-{formatMxn(discount)}</span>
                  </div>
                )}
                {fulfillmentMethod === "delivery" && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Envío</span>
                    <span>{formatMxn(deliveryFee)}</span>
                  </div>
                )}
              </div>
              <div className="border-t border-border pt-4 mb-5 flex justify-between items-center">
                <span className="font-serif text-lg">Total</span>
                <span className="font-serif text-2xl">{formatMxn(total)}</span>
              </div>
              {minimumRemaining > 0 && (
                <div className="mb-4 border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                  Agrega {formatMxn(minimumRemaining)} para el pedido mínimo de {formatMxn(minimumOrder)}.
                </div>
              )}
              {freshPreview?.errors?.length ? (
                <p className="mb-4 text-sm text-destructive">{freshPreview.errors[0]}</p>
              ) : null}
              {priceChanges.map((message) => (
                <p key={message} className="mb-2 text-sm text-amber-950">{message}</p>
              ))}
              {availabilityChanges.map((message) => (
                <p key={message} className="mb-2 text-sm text-destructive">{message}</p>
              ))}
              <Button
                type="submit"
                size="lg"
                disabled={
                  isSubmitting ||
                  createOrder.isPending ||
                  minimumRemaining > 0 ||
                  isLoadingSlots ||
                  !selectedSlotAvailable ||
                  availabilityChanges.length > 0 ||
                  (fulfillmentMethod === "delivery" && !deliveryInfo?.eligible) ||
                  deliveryNeedsOnlinePay
                }
                className="w-full h-12 rounded-none bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isSubmitting || createOrder.isPending ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : ctaLabel}
              </Button>
            </div>
          </div>
        </form>
      </div>

      {redirectingTo ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--mallorca-cacao)]/70 px-6 text-center text-white">
          <div>
            <PaymentProviderLogo provider={redirectingTo} className="mx-auto mb-4 h-8 w-auto max-w-[10rem] brightness-0 invert" />
            <p className="mallorca-kicker text-white/70">Pago seguro</p>
            <p className="mt-2 font-serif text-2xl">
              Redirigiendo a {paymentProviderTitle(redirectingTo) ?? "el pago"}…
            </p>
            <p className="mt-2 text-sm text-white/75">No cierres esta ventana ni pulses atrás.</p>
          </div>
        </div>
      ) : null}

      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 p-3 backdrop-blur lg:hidden">
        <div className="mb-2 flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Total · {payCopy}</span>
          <span className="font-serif text-lg">{formatMxn(total)}</span>
        </div>
        <Button
          type="submit"
          form="checkout-form"
          className="h-12 w-full rounded-md whitespace-normal text-sm"
          disabled={
            isSubmitting ||
            createOrder.isPending ||
            minimumRemaining > 0 ||
            isLoadingSlots ||
            !selectedSlotAvailable ||
            availabilityChanges.length > 0 ||
            (fulfillmentMethod === "delivery" && !deliveryInfo?.eligible) ||
            deliveryNeedsOnlinePay
          }
        >
          {isSubmitting || createOrder.isPending ? "Confirmando…" : ctaLabel}
        </Button>
      </div>
    </StoreLayout>
  );
}
