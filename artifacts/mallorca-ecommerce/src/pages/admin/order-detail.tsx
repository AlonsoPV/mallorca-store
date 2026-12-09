import {
  AdminError,
  AdminLoading,
  AdminPageShell,
} from "@/components/admin";
import { AdminLayout } from "@/components/layout/admin-layout";
import {
  useGetAdminOrder,
  useUpdateAdminOrder,
  useRecordAdminOrderPayment,
  getListAdminOrdersQueryKey,
  getGetAdminOrderQueryKey,
  customFetch,
  type OrderStatusUpdateStatus,
  type PaymentMethod,
} from "@workspace/api-client-react";
import { Link, useParams, useSearch } from "wouter";
import {
  ArrowLeft,
  ChevronDown,
  Copy,
  Eye,
  Loader2,
  Mail,
  MoreHorizontal,
  Phone,
  Printer,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { pageTitle } from "@/lib/seo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useToast } from "@/hooks/use-toast";
import { sanitizeErrorCopy } from "@/lib/cart-recovery";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { normalizeSearch } from "@/lib/admin-search-params";
import {
  formatOrderDate,
  formatOrderDateTime,
  formatOrderTime,
  formatPriceMx,
  getPrimaryNextStatus,
  ORDER_STATUS_ACTION_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUS_PIPELINE,
  type OrderStatus,
} from "@/lib/order-status";
import { orderHasSandboxPayment, sanitizeCustomerPaymentLink } from "@/lib/checkout-payment";
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  buildWhatsAppOrderMessage,
  formatAuditAction,
  fulfillmentLabel,
  pendingPaymentAmount,
  shouldCollectOnComplete,
  whatsappComposeUrl,
} from "@/lib/order-source";
import { cn } from "@/lib/utils";

type PaymentLinkPreview = {
  allowSend: boolean;
  allowCopy: boolean;
  code: string;
  message: string;
  productionLiveReady: boolean;
  productionBlockReason: string | null;
  provider: "PAYPAL";
  orderNumber: string;
  total: number;
  pendingAmount: number;
  paymentMethod: string | null;
  paymentStatus: string;
  lastUpdatedAt: string | null;
  reconciliation: string | null;
  sandboxHistorical: boolean;
  activeLinkExpiresAt: string | null;
  customerEmail: string;
  branchName: string | null;
  lastNotification: {
    at: string;
    status: string;
    recipient: string | null;
    type: string;
  } | null;
  preview: { subject: string; html: string; text: string };
  history: Array<{
    tokenId: number;
    createdAt: string;
    recipientEmail: string | null;
    result: "sent" | "failed";
    type?: string;
  }>;
};

type OrderNotificationEntry = {
  id: string;
  source: "order_email" | "payment_link";
  type: string;
  typeLabel: string;
  event: string;
  createdAt: string;
  recipient: string | null;
  subject: string | null;
  status: string;
  statusLabel: string;
  provider: string | null;
  providerMessageId: string | null;
  attempts: number | null;
  error: string | null;
  canPreview: boolean;
  canResend: boolean;
  resendBlockedReason: string | null;
};

function paymentSectionTitle(order: {
  paymentStatus: string;
  status: string;
  total: number;
  amountPaid?: number | null;
}, preview?: PaymentLinkPreview | null): string {
  if (preview?.sandboxHistorical) return "Prueba histórica — No cobrable";
  if (order.paymentStatus === "paid") return "Pagado";
  if (order.status === "cancelled" || order.paymentStatus === "cancelled") return "Cancelado";
  if (order.paymentStatus === "processing") {
    return "Procesando";
  }
  const pending = pendingPaymentAmount(order.total, order.amountPaid);
  if (pending > 0) return `Pago pendiente — ${formatPriceMx(pending)}`;
  return "Pago del pedido";
}

function pipelineHighlight(status: string): OrderStatus {
  if (status === "paid" || status === "pending_payment") return "confirmed";
  if ((ORDER_STATUS_PIPELINE as string[]).includes(status)) return status as OrderStatus;
  return "confirmed";
}

function Section({
  title,
  children,
  className,
  action,
}: {
  title: string;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}) {
  return (
    <section className={cn("border-b border-border py-5", className)}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function MetaItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-0.5 truncate text-sm text-foreground">{children}</dd>
    </div>
  );
}

export default function AdminOrderDetail() {
  const { id } = useParams<{ id: string }>();
  const search = useSearch();
  const backHref = useMemo(() => {
    const qs = normalizeSearch(search);
    return qs ? `/admin/pedidos?${qs}` : "/admin/pedidos";
  }, [search]);

  const { data: order, isLoading, isError, refetch } = useGetAdminOrder(id);
  const updateOrder = useUpdateAdminOrder();
  const recordPayment = useRecordAdminOrderPayment();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [payOpen, setPayOpen] = useState(false);
  const [unpaidOpen, setUnpaidOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [customerNotes, setCustomerNotes] = useState("");
  const [productionNotes, setProductionNotes] = useState("");
  const [internalNotes, setInternalNotes] = useState("");
  const [payAmount, setPayAmount] = useState("");
  const [payNote, setPayNote] = useState("");
  const [payMethod, setPayMethod] = useState<PaymentMethod>("CASH");
  const [overrideReason, setOverrideReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sendLinkOpen, setSendLinkOpen] = useState(false);
  const [sendLinkRecipient, setSendLinkRecipient] = useState("");
  const [sendLinkConfirm, setSendLinkConfirm] = useState(false);
  const [sendLinkPending, setSendLinkPending] = useState(false);
  const [copyLinkPending, setCopyLinkPending] = useState(false);
  const [financeSyncPending, setFinanceSyncPending] = useState(false);
  const [financeDetailsOpen, setFinanceDetailsOpen] = useState(false);
  const [notifPreviewOpen, setNotifPreviewOpen] = useState(false);
  const [notifResendOpen, setNotifResendOpen] = useState(false);
  const [notifPending, setNotifPending] = useState(false);
  const [selectedNotif, setSelectedNotif] = useState<OrderNotificationEntry | null>(null);
  const [notifPreviewHtml, setNotifPreviewHtml] = useState<{
    subject: string;
    html: string;
    recipient: string | null;
  } | null>(null);

  const paymentLinkPreview = useQuery({
    queryKey: ["admin-payment-link", id],
    queryFn: () => customFetch<PaymentLinkPreview>(`/api/admin/orders/${id}/payment-link`),
    enabled: Boolean(id) && Boolean(order),
  });

  const notificationsQuery = useQuery({
    queryKey: ["admin-order-notifications", id],
    queryFn: () =>
      customFetch<{ orderId: string; entries: OrderNotificationEntry[] }>(
        `/api/admin/orders/${id}/notifications`,
      ),
    enabled: Boolean(id) && Boolean(order),
  });

  const primary = order ? getPrimaryNextStatus(order.status) : null;
  const pendingAmount = order ? pendingPaymentAmount(order.total, order.amountPaid) : 0;
  const unpaid =
    order != null &&
    order.paymentStatus !== "paid" &&
    order.paymentStatus !== "cancelled" &&
    order.paymentStatus !== "refunded";
  const isCashOnPickup =
    order?.paymentMethod === "CASH_ON_PICKUP" || order?.paymentMethod === "CASH";
  const isOnlineGateway =
    order?.paymentMethod === "PAYPAL" || order?.paymentMethod === "MERCADO_PAGO";
  const inventoryReconciliationRequired = Boolean(
    (order as { inventoryReconciliationRequired?: boolean } | undefined)
      ?.inventoryReconciliationRequired ||
      (order?.paymentStatus === "paid" &&
        !(order as { inventoryCommittedAt?: string | null } | undefined)?.inventoryCommittedAt),
  );
  const highlightCollect =
    unpaid && isCashOnPickup && (order?.status === "ready" || order?.status === "confirmed");
  const showRegisterPayment =
    unpaid && !isOnlineGateway && !inventoryReconciliationRequired;
  const editable = order != null && !["completed", "cancelled"].includes(order.status);
  const pipelineCurrent = order ? pipelineHighlight(order.status) : "confirmed";

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: getGetAdminOrderQueryKey(id) });
    queryClient.invalidateQueries({ queryKey: getListAdminOrdersQueryKey() });
    queryClient.invalidateQueries({ queryKey: ["admin-payment-link", id] });
    queryClient.invalidateQueries({ queryKey: ["admin-order-notifications", id] });
  };

  const openPayDialog = () => {
    if (!order) return;
    setPayAmount(String(pendingAmount));
    setPayMethod(
      (order.paymentMethod === "CASH_ON_PICKUP" ||
      order.paymentMethod === "CASH" ||
      order.paymentMethod === "TERMINAL" ||
      order.paymentMethod === "TRANSFER"
        ? order.paymentMethod
        : "CASH") as PaymentMethod,
    );
    setPayNote("");
    setPayOpen(true);
  };

  const advance = async (
    status: OrderStatusUpdateStatus,
    extra?: { confirmUnpaidComplete?: boolean; cancelReason?: string },
  ) => {
    if (status === "completed" && unpaid && !extra?.confirmUnpaidComplete && !shouldCollectOnComplete(order ?? {})) {
      setUnpaidOpen(true);
      return;
    }
    try {
      if (status === "completed" && order && shouldCollectOnComplete(order) && order.paymentMethod) {
        try {
          await recordPayment.mutateAsync({
            id: order.id,
            data: {
              paymentMethod: order.paymentMethod as PaymentMethod,
              markPaid: true,
              paymentNote: "Cobrado al entregar",
            },
          });
        } catch (error) {
          const coded = error as { code?: string; data?: { code?: string } };
          if ((coded.code || coded.data?.code) !== "PAYMENT_ALREADY_RECORDED") throw error;
        }
      }
      await updateOrder.mutateAsync({
        id,
        data: {
          status,
          confirmUnpaidComplete: extra?.confirmUnpaidComplete,
          cancelReason: extra?.cancelReason,
        },
      });
      toast({ title: "Estado actualizado" });
      refresh();
    } catch (error) {
      const coded = error as { code?: string; error?: string; message?: string; data?: { code?: string; error?: string } };
      const code = coded.code || coded.data?.code;
      toast({
        title: code === "UNPAID_ON_COMPLETE" ? "Pago pendiente" : "No se pudo actualizar el estado",
        description:
          code === "UNPAID_ON_COMPLETE"
            ? "Registra el cobro antes de entregar, o ábrelo y entrega con override."
            : sanitizeErrorCopy(error, "Inténtalo de nuevo."),
        variant: "notice",
      });
    }
  };

  const openNotes = () => {
    if (!order) return;
    setCustomerNotes(order.customerNotes ?? "");
    setProductionNotes(order.productionNotes ?? "");
    setInternalNotes(order.internalNotes ?? "");
    setNotesOpen(true);
  };

  const saveNotes = async () => {
    try {
      await updateOrder.mutateAsync({
        id,
        data: {
          customerNotes: customerNotes.trim() || null,
          productionNotes: productionNotes.trim() || null,
          internalNotes: internalNotes.trim() || null,
        },
      });
      toast({ title: "Notas guardadas" });
      setNotesOpen(false);
      refresh();
    } catch (error) {
      toast({
        title: "No se pudieron guardar las notas",
        description: sanitizeErrorCopy(error, "Inténtalo de nuevo."),
        variant: "notice",
      });
    }
  };

  const primaryCtaLabel = primary
    ? ORDER_STATUS_ACTION_LABELS[primary] ?? ORDER_STATUS_LABELS[primary]
    : null;

  useEffect(() => {
    if (!order?.orderNumber) return;
    document.title = pageTitle(`Pedido ${order.orderNumber}`);
  }, [order?.orderNumber]);

  const moreMenu = order ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" className="rounded-none shrink-0">
          <MoreHorizontal className="h-4 w-4" />
          <span className="sr-only">Más acciones</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 rounded-none">
        <DropdownMenuItem onClick={() => window.print()}>
          <Printer className="mr-2 h-4 w-4" /> Imprimir
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={`/admin/pedidos/nuevo?duplicateFrom=${order.id}`}>Duplicar pedido</Link>
        </DropdownMenuItem>
        {order.customerPhone ? (
          <DropdownMenuItem asChild>
            <a
              href={whatsappComposeUrl(
                order.customerPhone,
                buildWhatsAppOrderMessage({
                  customerName: order.customerName,
                  orderNumber: order.orderNumber,
                  branchName: order.branchName,
                  scheduledStart: order.scheduledStart,
                  total: order.total,
                  paymentStatus: order.paymentStatus,
                  link: sanitizeCustomerPaymentLink(order),
                }),
              )}
              target="_blank"
              rel="noreferrer"
            >
              Contactar cliente
            </a>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          onClick={() => {
            setSendLinkRecipient(paymentLinkPreview.data?.customerEmail || order.customerEmail || "");
            setSendLinkConfirm(false);
            setSendLinkOpen(true);
            void paymentLinkPreview.refetch();
          }}
        >
          Enviar enlace de pago
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {order.status !== "cancelled" ? (
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onClick={() => setCancelOpen(true)}
          >
            Cancelar pedido
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  return (
    <AdminLayout>
      <AdminPageShell className="mx-auto w-full max-w-6xl space-y-0 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-8">
        {isLoading ? <AdminLoading label="Cargando pedido…" /> : null}
        {isError || (!isLoading && !order) ? (
          <AdminError title="No se pudo cargar el pedido" onRetry={() => refetch()} />
        ) : null}

        {order ? (
          <>
            <header className="border-b border-border pb-4">
              <Link
                href={backHref}
                className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Pedidos
              </Link>

              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-serif text-[1.65rem] leading-none tracking-tight text-foreground sm:text-3xl">
                      #{order.orderNumber}
                    </h1>
                    <span className="border border-border px-2 py-0.5 text-xs font-medium">
                      {ORDER_STATUS_LABELS[order.status as keyof typeof ORDER_STATUS_LABELS] ??
                        order.status}
                    </span>
                    {highlightCollect ? (
                      <span className="border border-amber-600/40 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">
                        Por cobrar {formatPriceMx(pendingAmount)}
                      </span>
                    ) : null}
                    {inventoryReconciliationRequired ? (
                      <span className="border border-red-600/40 bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-800">
                        Conciliación inventario
                      </span>
                    ) : null}
                    {isOnlineGateway && unpaid ? (
                      <span className="border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        Pasarela · {formatPriceMx(pendingAmount)}
                      </span>
                    ) : null}
                  </div>

                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-4">
                    <MetaItem label="Fecha">
                      {formatOrderDate(order.scheduledStart)}
                    </MetaItem>
                    <MetaItem label="Hora">
                      {formatOrderTime(order.scheduledStart)}
                      {order.scheduledEnd && order.fulfillmentMethod === "delivery"
                        ? ` – ${formatOrderTime(order.scheduledEnd)}`
                        : ""}
                    </MetaItem>
                    <MetaItem label="Tipo">{fulfillmentLabel(order.fulfillmentMethod)}</MetaItem>
                    <MetaItem label="Sucursal">
                      {order.branchName
                        ? order.branchName.replace(/^Mallorca\s+/i, "")
                        : `Sucursal ${order.branchId}`}
                    </MetaItem>
                  </dl>
                </div>

                <div className="hidden shrink-0 items-center gap-2 md:flex">
                  {showRegisterPayment ? (
                    <Button variant="outline" className="rounded-none" onClick={openPayDialog}>
                      Registrar pago
                    </Button>
                  ) : null}
                  {primary && primaryCtaLabel ? (
                    <Button
                      className="rounded-none"
                      disabled={updateOrder.isPending || inventoryReconciliationRequired}
                      title={
                        inventoryReconciliationRequired
                          ? "Conciliar inventario antes de avanzar el pedido"
                          : undefined
                      }
                      onClick={() => advance(primary)}
                    >
                      {primaryCtaLabel}
                    </Button>
                  ) : null}
                  {moreMenu}
                </div>
                <div className="md:hidden">{moreMenu}</div>
              </div>

              <div className="mt-4">
                <StatusPipeline
                  compact
                  current={pipelineCurrent}
                  status={order.status}
                  paymentStatus={order.paymentStatus}
                  pending={updateOrder.isPending}
                  onSelect={(next) => advance(next)}
                />
              </div>
            </header>

            <div className="grid gap-0 lg:grid-cols-[minmax(0,1fr)_minmax(280px,22rem)] lg:gap-10 lg:items-start">
              <div className="min-w-0">
                <section className="grid gap-6 border-b border-border py-5 sm:grid-cols-2 sm:gap-8">
                  <div className="min-w-0">
                    <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                      Entrega
                    </h2>
                    <p className="text-base font-medium leading-snug">
                      {order.fulfillmentMethod === "pickup"
                        ? "Recoge en sucursal"
                        : "Entrega a domicilio"}
                    </p>
                    {order.branchName ? (
                      <p className="mt-1 text-sm text-muted-foreground">{order.branchName}</p>
                    ) : null}
                    <p className="mt-2 text-sm tabular-nums">
                      {formatOrderDate(order.scheduledStart)}
                      {" · "}
                      {formatOrderTime(order.scheduledStart)}
                      {order.scheduledEnd && order.fulfillmentMethod === "delivery"
                        ? ` – ${formatOrderTime(order.scheduledEnd)}`
                        : ""}
                    </p>
                    {order.fulfillmentMethod === "delivery" ? (
                      <div className="mt-2 space-y-1 text-sm text-muted-foreground">
                        {order.deliveryAddressSnapshot?.street ? (
                          <>
                            <p>
                              {[
                                order.deliveryAddressSnapshot.street,
                                order.deliveryAddressSnapshot.externalNumber,
                              ]
                                .filter(Boolean)
                                .join(" ")}
                              {order.deliveryAddressSnapshot.internalNumber
                                ? ` Int. ${order.deliveryAddressSnapshot.internalNumber}`
                                : ""}
                            </p>
                            <p>
                              {[
                                order.deliveryAddressSnapshot.neighborhood,
                                order.deliveryAddressSnapshot.postalCode
                                  ? `CP ${order.deliveryAddressSnapshot.postalCode}`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </p>
                            {order.deliveryAddressSnapshot.references ? (
                              <p>Referencias: {order.deliveryAddressSnapshot.references}</p>
                            ) : null}
                          </>
                        ) : (
                          <p>{order.deliveryAddress}</p>
                        )}
                      </div>
                    ) : null}
                  </div>

                  <div className="min-w-0">
                    <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                      Cliente
                    </h2>
                    <p className="text-base font-medium leading-snug">{order.customerName}</p>
                    {order.customerPhone ? (
                      <p className="mt-1 text-sm text-muted-foreground">{order.customerPhone}</p>
                    ) : null}
                    {order.customerEmail ? (
                      <p className="truncate text-sm text-muted-foreground">{order.customerEmail}</p>
                    ) : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {order.customerPhone ? (
                        <>
                          <Button variant="outline" size="sm" className="h-8 rounded-none" asChild>
                            <a href={`tel:${order.customerPhone}`}>
                              <Phone className="mr-1.5 h-3.5 w-3.5" /> Llamar
                            </a>
                          </Button>
                          <Button variant="outline" size="sm" className="h-8 rounded-none" asChild>
                            <a
                              href={whatsappComposeUrl(
                                order.customerPhone,
                                buildWhatsAppOrderMessage({
                                  customerName: order.customerName,
                                  orderNumber: order.orderNumber,
                                  branchName: order.branchName,
                                  scheduledStart: order.scheduledStart,
                                  total: order.total,
                                  paymentStatus: order.paymentStatus,
                                  link: sanitizeCustomerPaymentLink(order),
                                }),
                              )}
                              target="_blank"
                              rel="noreferrer"
                            >
                              WhatsApp
                            </a>
                          </Button>
                        </>
                      ) : null}
                      {order.customerEmail ? (
                        <Button variant="outline" size="sm" className="h-8 rounded-none" asChild>
                          <a href={`mailto:${order.customerEmail}`}>
                            <Mail className="mr-1.5 h-3.5 w-3.5" /> Email
                          </a>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </section>

                <Section title="Productos">
                  <ul className="divide-y divide-border">
                    {order.items.map((item) => {
                      const hasPromo =
                        item.listUnitPrice != null && item.listUnitPrice > item.unitPrice;
                      return (
                        <li key={item.id} className="flex gap-3 py-3 text-sm first:pt-0 last:pb-0">
                          <div className="h-12 w-12 shrink-0 overflow-hidden border border-border bg-muted sm:h-14 sm:w-14">
                            {item.imageUrl ? (
                              <img
                                src={item.imageUrl}
                                alt=""
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-[10px] text-muted-foreground">
                                —
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="font-medium leading-snug">{item.name}</div>
                            <div className="text-xs text-muted-foreground">
                              {[item.sku, item.variantLabel].filter(Boolean).join(" · ")}
                              {item.manualLineItem ? " · Manual" : ""}
                            </div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {item.quantity} × {formatPriceMx(item.unitPrice)}
                              {hasPromo ? (
                                <span className="ml-2 text-amber-700">
                                  Promo {formatPriceMx(item.listUnitPrice!)} →{" "}
                                  {formatPriceMx(item.unitPrice)}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <div className="shrink-0 text-right font-medium tabular-nums">
                            {hasPromo ? (
                              <div className="text-xs text-muted-foreground line-through">
                                {formatPriceMx(item.listUnitPrice! * item.quantity)}
                              </div>
                            ) : null}
                            {formatPriceMx(item.lineTotal)}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </Section>

                <Section
                  title="Notas"
                  action={
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 rounded-none px-2 text-xs"
                      onClick={openNotes}
                    >
                      {order.customerNotes || order.productionNotes || order.internalNotes
                        ? "Editar"
                        : "Añadir"}
                    </Button>
                  }
                >
                  {order.customerNotes || order.productionNotes || order.internalNotes ? (
                    <div className="space-y-3 text-sm">
                      {order.customerNotes ? (
                        <div>
                          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                            Nota del cliente
                          </p>
                          <p className="mt-0.5 whitespace-pre-wrap">{order.customerNotes}</p>
                        </div>
                      ) : null}
                      {order.productionNotes ? (
                        <div>
                          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                            Nota para producción
                          </p>
                          <p className="mt-0.5 whitespace-pre-wrap">{order.productionNotes}</p>
                        </div>
                      ) : null}
                      {order.internalNotes ? (
                        <div>
                          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                            Nota interna
                          </p>
                          <p className="mt-0.5 whitespace-pre-wrap">{order.internalNotes}</p>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">Sin notas en este pedido.</p>
                  )}
                </Section>

                <Collapsible open={historyOpen} onOpenChange={setHistoryOpen} className="py-5">
                  <CollapsibleTrigger className="flex w-full items-center justify-between text-left">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                      Historial del pedido
                    </span>
                    <ChevronDown
                      className={cn(
                        "h-4 w-4 text-muted-foreground transition-transform",
                        historyOpen && "rotate-180",
                      )}
                    />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-3">
                    {(order.audit?.length ?? 0) === 0 ? (
                      <p className="text-sm text-muted-foreground">Sin eventos registrados.</p>
                    ) : (
                      <ul className="space-y-3 border-l border-border pl-4">
                        {[...(order.audit ?? [])]
                          .sort(
                            (a, b) =>
                              new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
                          )
                          .map((event) => (
                            <li key={event.id} className="relative text-sm">
                              <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-foreground" />
                              <div className="text-xs text-muted-foreground tabular-nums">
                                {formatOrderTime(event.createdAt)}
                              </div>
                              <div className="font-medium">{formatAuditAction(event.action)}</div>
                              <div className="text-xs text-muted-foreground">
                                {[event.actorName, event.reason].filter(Boolean).join(" · ")}
                              </div>
                            </li>
                          ))}
                      </ul>
                    )}
                  </CollapsibleContent>
                </Collapsible>
              </div>

              <aside className="min-w-0 space-y-4 border-t border-border pt-5 lg:sticky lg:top-4 lg:self-start lg:border-t-0 lg:pt-5">
                <Section title="Resumen" className="border border-border bg-background px-4 py-4">
                  <dl className="space-y-1.5 text-sm">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Subtotal</dt>
                      <dd className="tabular-nums">{formatPriceMx(order.subtotal)}</dd>
                    </div>
                    {(order.promotionDiscountTotal ?? 0) > 0 ? (
                      <div className="flex justify-between gap-3 text-muted-foreground">
                        <dt>Promoción</dt>
                        <dd className="tabular-nums">−{formatPriceMx(order.promotionDiscountTotal!)}</dd>
                      </div>
                    ) : null}
                    {(order.discountAmount ?? 0) > 0 ? (
                      <div className="space-y-0.5">
                        <div className="flex justify-between gap-3 text-muted-foreground">
                          <dt>Descuento manual</dt>
                          <dd className="tabular-nums">−{formatPriceMx(order.discountAmount!)}</dd>
                        </div>
                        {order.discountReason ? (
                          <p className="text-xs text-muted-foreground">Motivo: {order.discountReason}</p>
                        ) : null}
                      </div>
                    ) : null}
                    {(order.couponDiscount ?? 0) > 0 ? (
                      <div className="flex justify-between gap-3 text-muted-foreground">
                        <dt>Cupón{order.couponCode ? ` (${order.couponCode})` : ""}</dt>
                        <dd className="tabular-nums">−{formatPriceMx(order.couponDiscount!)}</dd>
                      </div>
                    ) : null}
                    <div className="flex justify-between gap-3 text-muted-foreground">
                      <dt>Delivery</dt>
                      <dd className="tabular-nums">{formatPriceMx(order.deliveryFee)}</dd>
                    </div>
                    <div className="flex justify-between gap-3 border-t border-border pt-2 text-base font-semibold">
                      <dt>Total</dt>
                      <dd className="tabular-nums">{formatPriceMx(order.total)}</dd>
                    </div>
                  </dl>
                </Section>

                <Section
                  title={paymentSectionTitle(order, paymentLinkPreview.data)}
                  className={cn(
                    "border border-border bg-background px-4 py-4",
                    highlightCollect && "border-amber-600/30 bg-amber-50/80",
                    inventoryReconciliationRequired && "border-red-600/40 bg-red-50/70",
                    paymentLinkPreview.data?.sandboxHistorical && "border-amber-600/40 bg-amber-50/80",
                  )}
                >
                  {inventoryReconciliationRequired ? (
                    <p className="mb-3 text-xs font-medium text-red-800">
                      Pago capturado sin inventario comprometido. No avances a preparación hasta
                      reconciliar.
                    </p>
                  ) : null}
                  <dl className="space-y-2 text-sm">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Método</dt>
                      <dd className="text-right font-medium">
                        {PAYMENT_METHOD_LABELS[
                          paymentLinkPreview.data?.paymentMethod ?? order.paymentMethod ?? ""
                        ] ??
                          paymentLinkPreview.data?.paymentMethod ??
                          order.paymentMethod ??
                          "—"}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Estado</dt>
                      <dd
                        className={cn(
                          "text-right font-semibold uppercase tracking-wide",
                          unpaid ? "text-amber-800" : "text-emerald-800",
                        )}
                      >
                        {PAYMENT_STATUS_LABELS[
                          paymentLinkPreview.data?.paymentStatus ?? order.paymentStatus
                        ] ??
                          paymentLinkPreview.data?.paymentStatus ??
                          order.paymentStatus}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Total</dt>
                      <dd className="tabular-nums">{formatPriceMx(order.total)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Pagado</dt>
                      <dd className="tabular-nums">{formatPriceMx(order.amountPaid ?? 0)}</dd>
                    </div>
                    {unpaid ? (
                      <div className="flex justify-between gap-3 border-t border-amber-600/20 pt-2">
                        <dt className="font-semibold text-amber-900">Pendiente</dt>
                        <dd className="font-semibold tabular-nums text-amber-900">
                          {formatPriceMx(paymentLinkPreview.data?.pendingAmount ?? pendingAmount)}
                        </dd>
                      </div>
                    ) : order.paidAt ? (
                      <p className="pt-1 text-xs text-muted-foreground">
                        Cobrado {formatOrderDateTime(order.paidAt)}
                      </p>
                    ) : null}
                    {paymentLinkPreview.data?.lastUpdatedAt ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">Última actualización</dt>
                        <dd className="text-right text-xs tabular-nums text-muted-foreground">
                          {formatOrderDateTime(paymentLinkPreview.data.lastUpdatedAt)}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  {paymentLinkPreview.data?.reconciliation ? (
                    <p className="mt-2 border border-amber-600/30 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                      {paymentLinkPreview.data.reconciliation}
                    </p>
                  ) : null}
                  {order.paymentReference ? (
                    <p className="mt-2 text-xs text-muted-foreground">Ref: {order.paymentReference}</p>
                  ) : null}
                  {order.providerCheckoutId ? (
                    <p className="mt-1 break-all text-xs text-muted-foreground">Checkout: {order.providerCheckoutId}</p>
                  ) : null}
                  {order.providerPaymentId && order.providerPaymentId !== order.paymentReference ? (
                    <p className="mt-1 break-all text-xs text-muted-foreground">Transacción: {order.providerPaymentId}</p>
                  ) : null}
                  {order.paymentEnvironment || paymentLinkPreview.data?.sandboxHistorical ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Ambiente pasarela:{" "}
                      <span
                        className={cn(
                          "inline-block border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                          order.paymentEnvironment === "sandbox" || paymentLinkPreview.data?.sandboxHistorical
                            ? "border-amber-600/40 bg-amber-50 text-amber-900"
                            : "border-emerald-600/30 bg-emerald-50 text-emerald-900",
                        )}
                      >
                        {order.paymentEnvironment === "sandbox" || paymentLinkPreview.data?.sandboxHistorical
                          ? "Sandbox"
                          : "Live"}
                      </span>
                    </p>
                  ) : null}
                  {paymentLinkPreview.data?.sandboxHistorical || orderHasSandboxPayment(order) ? (
                    <div className="mt-2 border border-amber-600/40 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                      <p className="font-semibold">
                        Link histórico de PayPal Sandbox (no válido para cobro productivo)
                      </p>
                      <p className="mt-1 text-amber-900/80">
                        Este enlace pertenece al ambiente de pruebas y no se adjunta en WhatsApp.
                        Puedes generar un enlace de recuperación Live si el pedido es elegible.
                      </p>
                    </div>
                  ) : null}
                  {paymentLinkPreview.data?.lastNotification ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Último correo enviado:{" "}
                      {formatOrderDateTime(paymentLinkPreview.data.lastNotification.at)} /{" "}
                      {paymentLinkPreview.data.lastNotification.status === "accepted"
                        ? "enviado"
                        : "falló"}
                    </p>
                  ) : null}
                  {paymentLinkPreview.data?.activeLinkExpiresAt ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Enlace vigente hasta{" "}
                      {formatOrderDateTime(paymentLinkPreview.data.activeLinkExpiresAt)}
                    </p>
                  ) : null}
                  <div className="mt-3 grid gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full rounded-none"
                      disabled={
                        copyLinkPending ||
                        !paymentLinkPreview.data?.allowCopy
                      }
                      onClick={async () => {
                        try {
                          setCopyLinkPending(true);
                          const result = await customFetch<{ url: string }>(
                            `/api/admin/orders/${order.id}/payment-link/copy`,
                            { method: "POST" },
                          );
                          await navigator.clipboard.writeText(result.url);
                          toast({ title: "Enlace copiado" });
                          refresh();
                        } catch (error) {
                          const data = (error as { data?: { code?: string } }).data;
                          toast({
                            title:
                              data?.code === "LIVE_NOT_READY"
                                ? "PayPal Live no está listo"
                                : data?.code === "REQUIRES_RECONCILIATION"
                                  ? "Requiere conciliación"
                                  : "No se pudo copiar el enlace",
                            description: sanitizeErrorCopy(error, "Inténtalo de nuevo."),
                            variant: "destructive",
                          });
                        } finally {
                          setCopyLinkPending(false);
                        }
                      }}
                    >
                      {copyLinkPending ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Copy className="mr-2 h-4 w-4" />
                      )}
                      Copiar enlace
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full rounded-none"
                      disabled={!paymentLinkPreview.data?.allowSend}
                      onClick={() => {
                        setSendLinkRecipient(
                          paymentLinkPreview.data?.customerEmail || order.customerEmail || "",
                        );
                        setSendLinkConfirm(false);
                        setSendLinkOpen(true);
                        void paymentLinkPreview.refetch();
                      }}
                    >
                      <Mail className="mr-2 h-4 w-4" />
                      Enviar por correo
                    </Button>
                    {showRegisterPayment ? (
                      <Button className="hidden w-full rounded-none md:inline-flex" onClick={openPayDialog}>
                        Registrar pago
                      </Button>
                    ) : null}
                  </div>
                </Section>

                <Section
                  title="Resumen del pago"
                  className="border border-border bg-background px-4 py-4"
                >
                  <dl className="space-y-2 text-sm">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Total del pedido</dt>
                      <dd className="tabular-nums font-medium">{formatPriceMx(order.total)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Importe capturado</dt>
                      <dd className="tabular-nums">{formatPriceMx(order.amountPaid ?? 0)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Comisión PayPal</dt>
                      <dd className="tabular-nums text-right">
                        {order.paymentStatus !== "paid"
                          ? "—"
                          : order.paymentFeePending || order.paymentPaypalFee == null
                            ? "Pendiente de consultar"
                            : `−${formatPriceMx(order.paymentPaypalFee)}`}
                      </dd>
                    </div>
                    {(order.paymentPlatformFees?.length ?? 0) > 0 ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">Otros cargos</dt>
                        <dd className="tabular-nums text-right">
                          {order.paymentPlatformFees!
                            .map((fee) => formatPriceMx(fee.amount))
                            .join(" · ")}
                        </dd>
                      </div>
                    ) : null}
                    <div className="flex justify-between gap-3 border-t border-border pt-2">
                      <dt className="font-semibold">Ingreso neto</dt>
                      <dd className="text-right font-semibold tabular-nums">
                        {order.paymentNetAvailable && order.paymentNetAmount != null
                          ? `${formatPriceMx(order.paymentNetAmount)} ${order.paymentFeeCurrency ?? "MXN"}`
                          : order.paymentStatus === "paid"
                            ? "No disponible"
                            : "—"}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Moneda</dt>
                      <dd>{order.paymentFeeCurrency ?? "MXN"}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Método</dt>
                      <dd>
                        {PAYMENT_METHOD_LABELS[order.paymentMethod ?? ""] ??
                          order.paymentMethod ??
                          "—"}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Estado</dt>
                      <dd>
                        {PAYMENT_STATUS_LABELS[order.paymentStatus] ?? order.paymentStatus}
                      </dd>
                    </div>
                    {(order as { saleClassificationLabel?: string; isConfirmedSale?: boolean })
                      .saleClassificationLabel ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">Contabilización</dt>
                        <dd className="text-right">
                          <span
                            className={cn(
                              "inline-block border px-2 py-0.5 text-[11px] font-medium",
                              (order as { isConfirmedSale?: boolean }).isConfirmedSale
                                ? "border-emerald-700/40 bg-emerald-50 text-emerald-950"
                                : "border-border bg-muted/40 text-foreground",
                            )}
                          >
                            {
                              (order as { saleClassificationLabel?: string })
                                .saleClassificationLabel
                            }
                          </span>
                        </dd>
                      </div>
                    ) : null}
                    {order.paidAt ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">Fecha captura</dt>
                        <dd className="text-right text-xs tabular-nums">
                          {formatOrderDateTime(order.paidAt)}
                        </dd>
                      </div>
                    ) : null}
                    {order.providerPaymentId ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">ID transacción</dt>
                        <dd className="max-w-[12rem] break-all text-right text-xs">
                          {order.providerPaymentId}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  {order.paymentEnvironment === "sandbox" ? (
                    <p className="mt-2 border border-amber-600/30 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                      Ambiente Sandbox — no suma a ingresos productivos.
                    </p>
                  ) : null}
                  {order.paymentStatus === "refunded" ||
                  order.paymentStatus === "partially_refunded" ? (
                    <p className="mt-2 border border-border px-3 py-2 text-xs text-muted-foreground">
                      Reembolso registrado como estado separado. Neto ajustado no disponible sin
                      detalle de refund en PayPal.
                    </p>
                  ) : null}
                  <Collapsible open={financeDetailsOpen} onOpenChange={setFinanceDetailsOpen}>
                    <CollapsibleTrigger className="mt-3 flex w-full items-center justify-between text-xs font-medium text-muted-foreground">
                      Detalle de conciliación
                      <ChevronDown
                        className={cn(
                          "h-3.5 w-3.5 transition-transform",
                          financeDetailsOpen && "rotate-180",
                        )}
                      />
                    </CollapsibleTrigger>
                    <CollapsibleContent className="mt-2 space-y-1 text-xs text-muted-foreground">
                      <p>Checkout: {order.providerCheckoutId ?? "—"}</p>
                      <p>
                        Última sync:{" "}
                        {order.paymentReceivableSyncedAt
                          ? formatOrderDateTime(order.paymentReceivableSyncedAt)
                          : "—"}
                      </p>
                      <p>Origen: {order.paymentReceivableSource ?? "—"}</p>
                      <p>
                        Gross:{" "}
                        {order.paymentGrossAmount == null
                          ? "—"
                          : formatPriceMx(order.paymentGrossAmount)}
                      </p>
                    </CollapsibleContent>
                  </Collapsible>
                  {order.paymentMethod === "PAYPAL" || order.providerCheckoutId ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="mt-3 w-full rounded-none"
                      disabled={financeSyncPending}
                      onClick={async () => {
                        try {
                          setFinanceSyncPending(true);
                          const result = await customFetch<{
                            feePending?: boolean;
                            code?: string;
                            error?: string;
                          }>(`/api/admin/orders/${order.id}/paypal-finance-sync`, {
                            method: "POST",
                          });
                          toast({
                            title: result.feePending
                              ? "PayPal consultado — comisión pendiente"
                              : "Datos de PayPal actualizados",
                          });
                          refresh();
                          void refetch();
                        } catch (error) {
                          const data = (error as { data?: { code?: string; error?: string; details?: unknown } })
                            .data;
                          toast({
                            title:
                              data?.code === "AMOUNT_MISMATCH" ||
                              data?.code === "CAPTURE_ID_MISMATCH" ||
                              data?.code === "ENVIRONMENT_MISMATCH" ||
                              data?.code === "CURRENCY_MISMATCH"
                                ? "Alerta de conciliación"
                                : "No se pudieron actualizar datos PayPal",
                            description: sanitizeErrorCopy(
                              error,
                              data?.error || "Consulta de solo lectura fallida.",
                            ),
                            variant: "destructive",
                          });
                        } finally {
                          setFinanceSyncPending(false);
                        }
                      }}
                    >
                      {financeSyncPending ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <RefreshCw className="mr-2 h-4 w-4" />
                      )}
                      Actualizar datos de PayPal
                    </Button>
                  ) : null}
                </Section>

                <Section
                  title="Correos y notificaciones"
                  className="border border-border bg-background px-4 py-4"
                >
                  {notificationsQuery.isLoading ? (
                    <p className="text-xs text-muted-foreground">Cargando historial…</p>
                  ) : (notificationsQuery.data?.entries.length ?? 0) === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Sin correos registrados para este pedido.
                    </p>
                  ) : (
                    <ul className="space-y-3">
                      {notificationsQuery.data!.entries.map((entry) => (
                        <li
                          key={entry.id}
                          className="border-b border-border/70 pb-3 last:border-b-0 last:pb-0"
                        >
                          <div className="flex items-start gap-2">
                            <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium leading-tight">{entry.typeLabel}</p>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                {formatOrderDateTime(entry.createdAt)} · {entry.statusLabel}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">
                                {entry.recipient || "Sin destinatario"}
                              </p>
                              {entry.error ? (
                                <p className="mt-1 text-xs text-red-800">{entry.error}</p>
                              ) : null}
                              <div className="mt-2 flex flex-wrap gap-2">
                                {entry.canPreview ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-8 rounded-none px-2 text-xs"
                                    onClick={async () => {
                                      try {
                                        setSelectedNotif(entry);
                                        setNotifPending(true);
                                        const preview = await customFetch<{
                                          subject: string;
                                          html: string;
                                          recipient: string | null;
                                        }>(
                                          `/api/admin/orders/${order.id}/notifications/${encodeURIComponent(entry.id)}/preview`,
                                        );
                                        setNotifPreviewHtml({
                                          subject: preview.subject,
                                          html: preview.html,
                                          recipient: preview.recipient,
                                        });
                                        setNotifPreviewOpen(true);
                                      } catch (error) {
                                        toast({
                                          title: "No se pudo abrir el correo",
                                          description: sanitizeErrorCopy(error, "Inténtalo de nuevo."),
                                          variant: "destructive",
                                        });
                                      } finally {
                                        setNotifPending(false);
                                      }
                                    }}
                                  >
                                    <Eye className="mr-1 h-3.5 w-3.5" />
                                    Ver
                                  </Button>
                                ) : null}
                                {entry.canResend ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-8 rounded-none px-2 text-xs"
                                    onClick={() => {
                                      setSelectedNotif(entry);
                                      setNotifResendOpen(true);
                                    }}
                                  >
                                    <RotateCcw className="mr-1 h-3.5 w-3.5" />
                                    Reenviar
                                  </Button>
                                ) : entry.resendBlockedReason ? (
                                  <p className="text-[11px] text-muted-foreground">
                                    {entry.resendBlockedReason}
                                  </p>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>

              </aside>
            </div>

            {(primary || showRegisterPayment) && editable ? (
              <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden">
                <div className="mx-auto flex w-full max-w-6xl gap-2">
                  {showRegisterPayment ? (
                    <Button variant="outline" className="min-w-0 flex-1 rounded-none" onClick={openPayDialog}>
                      Registrar pago
                    </Button>
                  ) : null}
                  {primary && primaryCtaLabel ? (
                    <Button
                      className="min-w-0 flex-1 rounded-none"
                      disabled={updateOrder.isPending || inventoryReconciliationRequired}
                      onClick={() => advance(primary)}
                    >
                      {primaryCtaLabel}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <Dialog open={notesOpen} onOpenChange={setNotesOpen}>
              <DialogContent className="rounded-none sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Notas del pedido</DialogTitle>
                  <DialogDescription>
                    Visibles para el equipo. La nota del cliente también queda en el pedido.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                  <div>
                    <Label htmlFor="production-notes">Producción</Label>
                    <Textarea
                      id="production-notes"
                      className="mt-1 rounded-none"
                      value={productionNotes}
                      onChange={(e) => setProductionNotes(e.target.value)}
                      placeholder="Mensaje en el pastel, decoración, alérgenos…"
                    />
                  </div>
                  <div>
                    <Label htmlFor="internal-notes">Interna</Label>
                    <Textarea
                      id="internal-notes"
                      className="mt-1 rounded-none"
                      value={internalNotes}
                      onChange={(e) => setInternalNotes(e.target.value)}
                      placeholder="Solo para el equipo"
                    />
                  </div>
                  <div>
                    <Label htmlFor="customer-notes">Cliente</Label>
                    <Textarea
                      id="customer-notes"
                      className="mt-1 rounded-none"
                      value={customerNotes}
                      onChange={(e) => setCustomerNotes(e.target.value)}
                      placeholder="Instrucciones que dejó el cliente"
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" className="rounded-none" onClick={() => setNotesOpen(false)}>
                    Cancelar
                  </Button>
                  <Button className="rounded-none" disabled={updateOrder.isPending} onClick={() => void saveNotes()}>
                    {updateOrder.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    Guardar notas
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog
              open={notifPreviewOpen}
              onOpenChange={(open) => {
                setNotifPreviewOpen(open);
                if (!open) setNotifPreviewHtml(null);
              }}
            >
              <DialogContent className="rounded-none sm:max-w-lg">
                <DialogHeader>
                  <DialogTitle>Ver correo</DialogTitle>
                  <DialogDescription>
                    {notifPreviewHtml?.subject || selectedNotif?.typeLabel || "Vista previa"}
                    {notifPreviewHtml?.recipient
                      ? ` · ${notifPreviewHtml.recipient}`
                      : ""}
                  </DialogDescription>
                </DialogHeader>
                {notifPending ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
                  </div>
                ) : (
                  <iframe
                    title="Vista previa del correo"
                    className="h-[24rem] w-full border border-border bg-white"
                    sandbox=""
                    srcDoc={notifPreviewHtml?.html || "<p>Sin contenido</p>"}
                  />
                )}
                <DialogFooter>
                  <Button
                    variant="outline"
                    className="rounded-none"
                    onClick={() => setNotifPreviewOpen(false)}
                  >
                    Cerrar
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={notifResendOpen} onOpenChange={setNotifResendOpen}>
              <DialogContent className="rounded-none sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Reenviar correo</DialogTitle>
                  <DialogDescription>
                    {selectedNotif?.typeLabel}. Destinatario:{" "}
                    {selectedNotif?.recipient || "—"}. Se registrará un nuevo intento sin borrar
                    el historial.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button
                    variant="outline"
                    className="rounded-none"
                    onClick={() => setNotifResendOpen(false)}
                  >
                    Cancelar
                  </Button>
                  <Button
                    className="rounded-none"
                    disabled={notifPending || !selectedNotif}
                    onClick={async () => {
                      if (!selectedNotif || !order) return;
                      try {
                        setNotifPending(true);
                        await customFetch(
                          `/api/admin/orders/${order.id}/notifications/${encodeURIComponent(selectedNotif.id)}/resend`,
                          {
                            method: "POST",
                            body: JSON.stringify({ confirmed: true }),
                            headers: { "Content-Type": "application/json" },
                          },
                        );
                        toast({ title: "Correo reenviado" });
                        setNotifResendOpen(false);
                        refresh();
                      } catch (error) {
                        toast({
                          title: "No se pudo reenviar",
                          description: sanitizeErrorCopy(error, "Revisa el estado del pedido."),
                          variant: "destructive",
                        });
                      } finally {
                        setNotifPending(false);
                      }
                    }}
                  >
                    {notifPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    Confirmar reenvío
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={sendLinkOpen} onOpenChange={setSendLinkOpen}>
              <DialogContent className="rounded-none sm:max-w-lg">
                <DialogHeader>
                  <DialogTitle>Enviar enlace de pago</DialogTitle>
                  <DialogDescription>
                    Pedido #{paymentLinkPreview.data?.orderNumber || order.orderNumber} ·{" "}
                    {formatPriceMx(paymentLinkPreview.data?.total ?? order.total)} · PayPal Live
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                  {paymentLinkPreview.data && !paymentLinkPreview.data.allowSend ? (
                    <p className="border border-border bg-secondary/40 px-3 py-2 text-sm">
                      {paymentLinkPreview.data.code === "requires_reconciliation"
                        ? "Requiere conciliación."
                        : paymentLinkPreview.data.code === "live_not_ready"
                          ? paymentLinkPreview.data.productionBlockReason ||
                            "PayPal Live no está listo."
                          : paymentLinkPreview.data.message}
                    </p>
                  ) : null}
                  <div>
                    <Label htmlFor="payment-link-recipient">Destinatario</Label>
                    <Input
                      id="payment-link-recipient"
                      type="email"
                      className="mt-1 rounded-none"
                      value={sendLinkRecipient}
                      onChange={(e) => setSendLinkRecipient(e.target.value)}
                    />
                  </div>
                  {paymentLinkPreview.data?.preview ? (
                    <div>
                      <Label>Vista previa</Label>
                      <iframe
                        title="Vista previa del correo"
                        className="mt-1 h-56 w-full border border-border bg-background"
                        sandbox=""
                        srcDoc={paymentLinkPreview.data.preview.html}
                      />
                    </div>
                  ) : null}
                  {paymentLinkPreview.data?.history?.length ? (
                    <div className="text-xs text-muted-foreground">
                      <p className="mb-1 font-medium text-foreground">Envíos anteriores</p>
                      {paymentLinkPreview.data.history.slice(0, 5).map((item) => (
                        <p key={item.tokenId}>
                          {formatOrderDateTime(item.createdAt)} · {item.recipientEmail || "—"} ·{" "}
                          {item.result === "sent" ? "enviado" : "falló"}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={sendLinkConfirm}
                      onChange={(e) => setSendLinkConfirm(e.target.checked)}
                    />
                    Confirmo el envío de este correo al destinatario.
                  </label>
                </div>
                <DialogFooter>
                  <Button variant="outline" className="rounded-none" onClick={() => setSendLinkOpen(false)}>
                    Cancelar
                  </Button>
                  <Button
                    className="rounded-none"
                    disabled={
                      sendLinkPending ||
                      !sendLinkConfirm ||
                      !paymentLinkPreview.data?.allowSend
                    }
                    onClick={async () => {
                      try {
                        setSendLinkPending(true);
                        await customFetch(`/api/admin/orders/${order.id}/payment-link/send`, {
                          method: "POST",
                          body: JSON.stringify({ recipient: sendLinkRecipient }),
                        });
                        toast({ title: "Enlace de pago enviado" });
                        setSendLinkOpen(false);
                        refresh();
                      } catch (error) {
                        const data = (error as { data?: { code?: string; error?: string } }).data;
                        toast({
                          title:
                            data?.code === "REQUIRES_RECONCILIATION"
                              ? "Requiere conciliación"
                              : data?.code === "LIVE_NOT_READY"
                                ? "PayPal Live no está listo"
                                : data?.code === "PAID"
                                  ? "Este pedido ya está pagado"
                                  : "No se pudo enviar el enlace",
                          description: sanitizeErrorCopy(error, "Inténtalo de nuevo."),
                          variant: "destructive",
                        });
                      } finally {
                        setSendLinkPending(false);
                      }
                    }}
                  >
                    {sendLinkPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />}
                    Enviar correo
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={payOpen} onOpenChange={setPayOpen}>
              <DialogContent className="rounded-none sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Registrar pago</DialogTitle>
                  <DialogDescription>
                    Pedido #{order.orderNumber} · Pendiente {formatPriceMx(pendingAmount)}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                  <div>
                    <Label>Método</Label>
                    <select
                      className="mt-1 flex h-10 w-full border border-border bg-background px-3 text-sm"
                      value={payMethod}
                      onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                    >
                      {(["CASH", "CASH_ON_PICKUP", "TERMINAL", "TRANSFER"] as PaymentMethod[]).map(
                        (m) => (
                          <option key={m} value={m}>
                            {PAYMENT_METHOD_LABELS[m]}
                          </option>
                        ),
                      )}
                    </select>
                  </div>
                  <div>
                    <Label>Monto</Label>
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      className="mt-1 rounded-none"
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label>Nota (opcional)</Label>
                    <Textarea
                      className="mt-1 rounded-none"
                      value={payNote}
                      onChange={(e) => setPayNote(e.target.value)}
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" className="rounded-none" onClick={() => setPayOpen(false)}>
                    Cancelar
                  </Button>
                  <Button
                    className="rounded-none"
                    disabled={recordPayment.isPending}
                    onClick={async () => {
                      try {
                        await recordPayment.mutateAsync({
                          id: order.id,
                          data: {
                            paymentMethod: payMethod,
                            amountPaid: Number(payAmount),
                            paymentNote: payNote || null,
                            markPaid: true,
                          },
                        });
                        toast({ title: "Pago registrado" });
                        setPayOpen(false);
                        refresh();
                      } catch (error) {
                        const data = (error as { data?: { code?: string; error?: string } }).data;
                        toast({
                          title:
                            data?.code === "PAYMENT_ALREADY_RECORDED"
                              ? "Este pedido ya está cobrado"
                              : "No se pudo registrar el pago",
                          description: sanitizeErrorCopy(error, "Inténtalo de nuevo."),
                          variant: "notice",
                        });
                      }
                    }}
                  >
                    Confirmar pago
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={unpaidOpen} onOpenChange={setUnpaidOpen}>
              <DialogContent className="rounded-none sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Pago pendiente</DialogTitle>
                  <DialogDescription>
                    Este pedido tiene {formatPriceMx(pendingAmount)} por cobrar.
                  </DialogDescription>
                </DialogHeader>
                <div>
                  <Label>Motivo del override (solo roles autorizados)</Label>
                  <Textarea
                    className="mt-1 rounded-none"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Explica por qué entregas sin cobrar"
                  />
                </div>
                <DialogFooter className="flex-col gap-2 sm:flex-row">
                  <Button variant="outline" className="rounded-none" onClick={() => setUnpaidOpen(false)}>
                    Cancelar
                  </Button>
                  <Button
                    className="rounded-none"
                    onClick={() => {
                      setUnpaidOpen(false);
                      openPayDialog();
                    }}
                  >
                    Registrar pago
                  </Button>
                  <Button
                    variant="outline"
                    className="rounded-none"
                    disabled={!overrideReason.trim() || updateOrder.isPending}
                    onClick={async () => {
                      await advance("completed", {
                        confirmUnpaidComplete: true,
                        cancelReason: overrideReason.trim(),
                      });
                      setUnpaidOpen(false);
                      setOverrideReason("");
                    }}
                  >
                    Entregar sin cobro
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
              <DialogContent className="rounded-none sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Cancelar pedido</DialogTitle>
                  <DialogDescription>
                    Se liberará inventario reservado y se ajustará el estado de pago si aplica.
                  </DialogDescription>
                </DialogHeader>
                <div>
                  <Label>Motivo *</Label>
                  <Textarea
                    className="mt-1 rounded-none"
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                  />
                </div>
                <DialogFooter>
                  <Button variant="outline" className="rounded-none" onClick={() => setCancelOpen(false)}>
                    Volver
                  </Button>
                  <Button
                    variant="destructive"
                    className="rounded-none"
                    disabled={!cancelReason.trim() || updateOrder.isPending}
                    onClick={async () => {
                      await advance("cancelled", { cancelReason: cancelReason.trim() });
                      setCancelOpen(false);
                      setCancelReason("");
                    }}
                  >
                    Confirmar cancelación
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </>
        ) : null}
      </AdminPageShell>
    </AdminLayout>
  );
}

function statusForPipelineStep(step: OrderStatus, paymentStatus?: string | null): OrderStatus {
  if (
    step === "confirmed" &&
    (paymentStatus === "paid" || paymentStatus === "partially_paid")
  ) {
    return "paid";
  }
  return step;
}

function StatusPipeline({
  current,
  status,
  paymentStatus,
  pending,
  onSelect,
  compact,
}: {
  current: OrderStatus;
  status: string;
  paymentStatus?: string | null;
  pending?: boolean;
  onSelect: (status: OrderStatus) => void;
  compact?: boolean;
}) {
  return (
    <div className="space-y-2">
      {status === "cancelled" ? (
        <p className="text-sm font-medium text-destructive">
          Cancelado. Elige un estado para reabrirlo.
        </p>
      ) : compact ? null : (
        <p className="text-xs text-muted-foreground">Selecciona un estado para cambiarlo.</p>
      )}
      <ol
        className={
          compact
            ? "-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            : "flex flex-col gap-1"
        }
      >
        {ORDER_STATUS_PIPELINE.map((step, idx) => {
          const active = status !== "cancelled" && step === current;
          const past =
            status !== "cancelled" &&
            (ORDER_STATUS_PIPELINE.indexOf(current) > idx ||
              (status === "completed" && step !== "completed"));
          const target = statusForPipelineStep(step, paymentStatus);
          return (
            <li key={step} className={compact ? "shrink-0 snap-start" : undefined}>
              <button
                type="button"
                disabled={active || pending}
                onClick={() => onSelect(target)}
                className={cn(
                  compact
                    ? "h-8 whitespace-nowrap border px-2.5 text-xs sm:px-3"
                    : "flex w-full items-center gap-2 px-1 py-1 text-left text-sm",
                  compact && active && "border-primary bg-primary text-primary-foreground",
                  compact && past && !active && "border-border bg-muted text-muted-foreground",
                  compact && !past && !active && "border-border text-muted-foreground hover:bg-muted",
                  !compact && !active && "hover:bg-muted",
                  !compact && active && "cursor-default",
                )}
              >
                {compact ? (
                  ORDER_STATUS_LABELS[step]
                ) : (
                  <>
                    <span
                      className={cn(
                        "flex h-5 w-5 items-center justify-center border text-[10px]",
                        active && "border-foreground bg-foreground text-background",
                        past && !active && "border-muted-foreground/40 text-muted-foreground",
                        !past && !active && "border-border text-muted-foreground",
                      )}
                    >
                      {idx + 1}
                    </span>
                    <span className={cn(active ? "font-semibold" : "text-muted-foreground")}>
                      {ORDER_STATUS_LABELS[step]}
                    </span>
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
