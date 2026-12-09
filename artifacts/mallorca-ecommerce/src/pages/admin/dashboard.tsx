import { useMemo, type ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { AlertTriangle, CalendarDays, Package, ShoppingCart } from "lucide-react";
import {
  useGetAdminSummary,
  useListAdminInventory,
  useListAdminOrders,
  useListInventoryAlerts,
} from "@workspace/api-client-react";
import {
  AdminEmptyState,
  AdminError,
  AdminFilterBar,
  AdminLoading,
  AdminPageHeader,
  AdminPageShell,
  AdminTable,
  AdminTableBody,
  AdminTableCell,
  AdminTableHead,
  AdminTableHeader,
  AdminTableRow,
} from "@/components/admin";
import { AdminLayout } from "@/components/layout/admin-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readSearchParam, withSearchParams } from "@/lib/admin-search-params";
import {
  dayRange,
  formatOrderTime,
  formatPriceMx,
  ORDER_STATUS_LABELS,
} from "@/lib/order-status";
import { addMexicoCalendarDays, mexicoToday } from "@/lib/slot-time";
import { cn } from "@/lib/utils";

const TYPE_LABEL: Record<string, string> = {
  LOW_STOCK: "Stock bajo",
  CRITICAL_STOCK: "Crítico",
  OUT_OF_STOCK: "Agotado",
  INVENTORY_REVIEW: "Revisión",
  RESTOCK_REQUEST: "Reposición",
  INVENTORY_MISMATCH: "Descuadre",
  CUSTOM: "Personalizada",
};

type PeriodPreset = "today" | "7d" | "30d" | "month" | "custom";

function startOfMonthIso() {
  const today = mexicoToday();
  return `${today.slice(0, 8)}01`;
}

function resolvePresetRange(preset: PeriodPreset): { from: string; to: string } {
  const today = mexicoToday();
  if (preset === "today") return { from: today, to: today };
  if (preset === "7d") return { from: addMexicoCalendarDays(today, -6), to: today };
  if (preset === "30d") return { from: addMexicoCalendarDays(today, -29), to: today };
  if (preset === "month") return { from: startOfMonthIso(), to: today };
  return { from: addMexicoCalendarDays(today, -29), to: today };
}

function parsePeriod(search: string): PeriodPreset {
  const value = readSearchParam(search, "period");
  if (value === "today" || value === "7d" || value === "30d" || value === "month" || value === "custom") {
    return value;
  }
  return "today";
}

export default function AdminDashboard() {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const period = parsePeriod(search);

  const presetRange = resolvePresetRange(period === "custom" ? "30d" : period);
  const from =
    period === "custom"
      ? readSearchParam(search, "from") || presetRange.from
      : presetRange.from;
  const to =
    period === "custom"
      ? readSearchParam(search, "to") || presetRange.to
      : presetRange.to;

  const summaryParams = useMemo(() => ({ from, to }), [from, to]);
  const { data: summary, isLoading, isError, refetch } = useGetAdminSummary(summaryParams);

  const patch = (next: Record<string, string | null | undefined>) => {
    setLocation(withSearchParams("/admin", search, next), { replace: true });
  };

  const setPeriod = (next: PeriodPreset) => {
    if (next === "custom") {
      patch({ period: "custom", from, to });
      return;
    }
    patch({ period: next, from: null, to: null });
  };

  const periodLabel =
    period === "today"
      ? "Hoy"
      : period === "7d"
        ? "Últimos 7 días"
        : period === "30d"
          ? "Últimos 30 días"
          : period === "month"
            ? "Este mes"
            : `${from} → ${to}`;

  const upcomingRange = dayRange("today");
  const { data: upcomingOrders } = useListAdminOrders({
    from: upcomingRange.from,
    to: upcomingRange.to,
  });
  const { data: openAlerts } = useListInventoryAlerts({ status: "OPEN" });
  const { data: lowStockRows } = useListAdminInventory({ state: "LOW_STOCK" });

  const greetingHour = new Date().getHours();
  const greeting =
    greetingHour < 12 ? "Buenos días" : greetingHour < 19 ? "Buenas tardes" : "Buenas noches";

  const nextOrders = (upcomingOrders ?? [])
    .filter((o) => !["cancelled", "completed"].includes(o.status))
    .sort(
      (a, b) =>
        new Date(a.scheduledStart).getTime() - new Date(b.scheduledStart).getTime(),
    )
    .slice(0, 6);

  const alertQueue = (openAlerts ?? []).slice(0, 5);
  const stockQueue = (lowStockRows ?? []).slice(0, 5);

  return (
    <AdminLayout>
      <AdminPageShell>
        <AdminPageHeader
          title={`${greeting}. Esto requiere tu atención.`}
          description="Centro de acción del día."
        />

        <div className="sticky top-0 z-10 -mx-6 space-y-3 border-b border-border bg-background/95 px-6 py-3 backdrop-blur md:-mx-10 md:px-10">
          <AdminFilterBar>
            {(
              [
                { id: "today", label: "Hoy" },
                { id: "7d", label: "7 días" },
                { id: "30d", label: "30 días" },
                { id: "month", label: "Este mes" },
                { id: "custom", label: "Personalizado" },
              ] as { id: PeriodPreset; label: string }[]
            ).map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setPeriod(chip.id)}
                className={cn(
                  "border px-3 py-1.5 text-sm transition-colors",
                  period === chip.id
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background hover:bg-muted",
                )}
              >
                {chip.label}
              </button>
            ))}
          </AdminFilterBar>

          {period === "custom" ? (
            <AdminFilterBar className="items-end">
              <label className="text-xs text-muted-foreground">
                Desde
                <Input
                  type="date"
                  className="mt-1 h-9 w-40 rounded-none"
                  value={from}
                  onChange={(e) => patch({ period: "custom", from: e.target.value, to })}
                />
              </label>
              <label className="text-xs text-muted-foreground">
                Hasta
                <Input
                  type="date"
                  className="mt-1 h-9 w-40 rounded-none"
                  value={to}
                  onChange={(e) => patch({ period: "custom", from, to: e.target.value })}
                />
              </label>
            </AdminFilterBar>
          ) : (
            <p className="text-xs text-muted-foreground">Periodo: {periodLabel}</p>
          )}
        </div>

        {isLoading ? <AdminLoading label="Cargando resumen…" /> : null}
        {isError || (!isLoading && !summary) ? (
          <AdminError
            title="Error al cargar datos"
            description="No pudimos conectar con el servidor para obtener el resumen."
            onRetry={() => refetch()}
          />
        ) : null}

        {!isLoading && !isError && summary ? (
        <>
        <div className="@container">
          <div className="grid grid-cols-2 gap-2 @min-[34rem]:grid-cols-4 @min-[34rem]:gap-3">
            <ActionCard
              href="/admin/pedidos?day=today"
              title={period === "today" ? "Pedidos hoy" : "Pedidos"}
              primary={`${summary.ordersToday}`}
              secondary={
                <>
                  <p>{summary.ordersPending} pendientes</p>
                  <p>{summary.ordersNextHour} en 60 min</p>
                </>
              }
              icon={<ShoppingCart className="h-4 w-4" />}
            />
            <ActionCard
              href="/admin/inventario?state=LOW_STOCK"
              title="Inventario"
              primary={`${summary.lowStockProducts + (summary.criticalStockProducts ?? 0) + summary.outOfStockProducts}`}
              secondary={
                <>
                  <p>{summary.lowStockProducts} bajo · {summary.criticalStockProducts ?? 0} crítico</p>
                  <p>{summary.outOfStockProducts} agotado</p>
                </>
              }
              icon={<Package className="h-4 w-4" />}
              alert={
                summary.lowStockProducts +
                  (summary.criticalStockProducts ?? 0) +
                  summary.outOfStockProducts >
                0
              }
            />
            <ActionCard
              href="/admin/alertas"
              title="Alertas"
              primary={`${summary.alertsCount}`}
              secondary={<p>requieren atención</p>}
              icon={<AlertTriangle className="h-4 w-4" />}
              alert={summary.alertsCount > 0}
            />
            <ActionCard
              href={`/admin/reportes?period=${period === "custom" ? "custom" : period}${period === "custom" ? `&from=${from}&to=${to}` : ""}`}
              title="Ventas confirmadas"
              primary={formatPriceMx(summary.confirmedSalesToday ?? summary.salesToday)}
              secondary={
                <>
                  <p>
                    {(summary.confirmedOrdersToday ?? 0)} pedidos · ticket{" "}
                    {formatPriceMx(summary.avgTicketToday ?? 0)}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {periodLabel} · CDMX · por fecha de pago
                  </p>
                </>
              }
              icon={<CalendarDays className="h-4 w-4" />}
            />
          </div>
        </div>

        {summary.opportunities ? (
          <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
            <h2 className="text-sm font-semibold tracking-tight">Pedidos y oportunidades</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              No suman a ingresos. Potencial pendiente:{" "}
              {formatPriceMx(summary.opportunities.potentialAmount)}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <OpportunityStat label="Pendiente de pago" value={summary.opportunities.pendingPaymentOrders} />
              <OpportunityStat label="En verificación" value={summary.opportunities.processingOrders} />
              <OpportunityStat label="Conciliación" value={summary.opportunities.reconcileOrders} />
              <OpportunityStat label="Cancelados sin cobro" value={summary.opportunities.cancelledUnpaidOrders} />
              <OpportunityStat label="Sandbox" value={summary.opportunities.sandboxOrders} />
            </div>
            {(summary.netPendingCount ?? 0) > 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">
                {summary.netPendingCount} ventas confirmadas con comisión neta pendiente (no inventada).
              </p>
            ) : null}
          </section>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Button asChild className="rounded-none">
            <Link href="/admin/pedidos/nuevo">+ Nuevo pedido</Link>
          </Button>
          <Button asChild variant="outline" className="rounded-none">
            <Link href="/admin/pedidos?view=agenda">Ver agenda</Link>
          </Button>
          <Button asChild variant="outline" className="rounded-none">
            <Link href="/admin/pedidos?day=today">Ver pedidos</Link>
          </Button>
          <Button asChild variant="outline" className="rounded-none">
            <Link href="/admin/inventario?state=LOW_STOCK">Revisar inventario</Link>
          </Button>
        </div>

        <QueueSection
          title="Próximos pedidos"
          href="/admin/pedidos?view=agenda"
          linkLabel="Abrir agenda"
          emptyIcon={ShoppingCart}
          emptyTitle="No hay pedidos activos para hoy"
          emptyDescription="Los próximos pedidos del día aparecerán aquí."
          isEmpty={nextOrders.length === 0}
        >
          <AdminTable containerClassName="border-0">
            <AdminTableHeader>
              <AdminTableRow>
                {["Hora", "Pedido", "Sucursal", "Tipo", "Estado"].map((heading) => (
                  <AdminTableHead key={heading}>{heading}</AdminTableHead>
                ))}
              </AdminTableRow>
            </AdminTableHeader>
            <AdminTableBody>
              {nextOrders.map((order) => (
                <AdminTableRow key={order.id}>
                  <AdminTableCell>{formatOrderTime(order.scheduledStart)}</AdminTableCell>
                  <AdminTableCell>
                    <Link
                      href={`/admin/pedidos/${order.id}`}
                      className="text-primary hover:underline"
                    >
                      #{order.orderNumber}
                    </Link>
                  </AdminTableCell>
                  <AdminTableCell>
                    {order.branchName ?? `Sucursal ${order.branchId}`}
                  </AdminTableCell>
                  <AdminTableCell className="capitalize">{order.fulfillmentMethod}</AdminTableCell>
                  <AdminTableCell>
                    {ORDER_STATUS_LABELS[order.status as keyof typeof ORDER_STATUS_LABELS] ??
                      order.status}
                  </AdminTableCell>
                </AdminTableRow>
              ))}
            </AdminTableBody>
          </AdminTable>
        </QueueSection>

        <QueueSection
          title="Alertas abiertas"
          href="/admin/alertas"
          linkLabel="Ver alertas"
          emptyIcon={AlertTriangle}
          emptyTitle="Sin alertas abiertas"
          emptyDescription="Las alertas de inventario aparecerán aquí."
          isEmpty={alertQueue.length === 0}
        >
          <AdminTable containerClassName="border-0">
            <AdminTableHeader>
              <AdminTableRow>
                {["Producto", "Sucursal", "Tipo", "Prioridad"].map((heading) => (
                  <AdminTableHead key={heading}>{heading}</AdminTableHead>
                ))}
              </AdminTableRow>
            </AdminTableHeader>
            <AdminTableBody>
              {alertQueue.map((row) => {
                const alert = row.alert as any;
                const branchId = row.branch?.id ?? alert?.branchId;
                const stockHref = branchId
                  ? `/admin/inventario?branchId=${branchId}`
                  : "/admin/inventario";
                return (
                  <AdminTableRow key={alert.id}>
                    <AdminTableCell>
                      <Link
                        href={
                          row.product?.id
                            ? `/admin/productos/${row.product.id}`
                            : stockHref
                        }
                        className="font-medium text-primary hover:underline"
                      >
                        {row.product?.name ?? "Producto"}
                      </Link>
                    </AdminTableCell>
                    <AdminTableCell>
                      <Link href={stockHref} className="hover:underline">
                        {row.branch?.name ?? "—"}
                      </Link>
                    </AdminTableCell>
                    <AdminTableCell>
                      {TYPE_LABEL[alert.type] ?? alert.type ?? "—"}
                    </AdminTableCell>
                    <AdminTableCell>{alert.priority ?? "—"}</AdminTableCell>
                  </AdminTableRow>
                );
              })}
            </AdminTableBody>
          </AdminTable>
        </QueueSection>

        <QueueSection
          title="Stock a revisar"
          href="/admin/inventario?state=LOW_STOCK"
          linkLabel="Abrir inventario"
          emptyIcon={Package}
          emptyTitle="Sin stock bajo"
          emptyDescription="Los productos con stock bajo aparecerán aquí."
          isEmpty={stockQueue.length === 0}
        >
          <AdminTable containerClassName="border-0">
            <AdminTableHeader>
              <AdminTableRow>
                {["Producto", "Sucursal", "Disponible", "Mínimo"].map((heading) => (
                  <AdminTableHead key={heading}>{heading}</AdminTableHead>
                ))}
              </AdminTableRow>
            </AdminTableHeader>
            <AdminTableBody>
              {stockQueue.map((row) => {
                const stock = (row as any).branchProduct?.inventory ?? 0;
                const reserved = (row as any).reservedStock ?? 0;
                const available = (row as any).availableStock ?? Math.max(0, stock - reserved);
                const minStock = (row as any).branchProduct?.minStock ?? 0;
                return (
                  <AdminTableRow key={`${row.product.id}-${row.branch.id}`}>
                    <AdminTableCell>
                      <Link
                        href={`/admin/inventario?branchId=${row.branch.id}&state=LOW_STOCK`}
                        className="font-medium text-primary hover:underline"
                      >
                        {row.product.name}
                      </Link>
                    </AdminTableCell>
                    <AdminTableCell>{row.branch.name}</AdminTableCell>
                    <AdminTableCell>{available}</AdminTableCell>
                    <AdminTableCell>{minStock}</AdminTableCell>
                  </AdminTableRow>
                );
              })}
            </AdminTableBody>
          </AdminTable>
        </QueueSection>

        <section className="border border-border bg-background">
          <div className="border-b border-border px-4 py-3">
            <h2 className="font-medium">Estado por sucursal</h2>
          </div>
          <div className="divide-y divide-border">
            {summary.branchSummaries.map((branch) => (
              <Link
                key={branch.branchId}
                href={`/admin/sucursales/${branch.branchId}`}
                className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
              >
                <span className="font-medium">{branch.branchName}</span>
                <span className="text-sm text-muted-foreground">
                  {branch.activeProducts} activos · {branch.lowStockProducts} stock bajo
                </span>
              </Link>
            ))}
          </div>
        </section>
        </>
        ) : null}
      </AdminPageShell>
    </AdminLayout>
  );
}

function QueueSection({
  title,
  href,
  linkLabel,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  isEmpty,
  children,
}: {
  title: string;
  href: string;
  linkLabel: string;
  emptyIcon: typeof ShoppingCart;
  emptyTitle: string;
  emptyDescription: string;
  isEmpty: boolean;
  children: ReactNode;
}) {
  return (
    <section className="border border-border bg-background">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 className="font-medium">{title}</h2>
        <Link href={href} className="text-sm text-primary hover:underline">
          {linkLabel}
        </Link>
      </div>
      {isEmpty ? (
        <AdminEmptyState
          icon={emptyIcon}
          title={emptyTitle}
          description={emptyDescription}
          className="border-0 py-8 md:p-8"
        />
      ) : (
        children
      )}
    </section>
  );
}

function ActionCard({
  href,
  title,
  primary,
  secondary,
  icon,
  alert,
}: {
  href: string;
  title: string;
  primary: string;
  secondary: ReactNode;
  icon: ReactNode;
  alert?: boolean;
}) {
  return (
    <Link
      href={href}
      className={cn(
        "flex h-full min-w-0 flex-col justify-between gap-3 border bg-background px-3 py-3 transition-colors hover:border-foreground/30",
        alert ? "border-amber-300/80 bg-amber-50/40" : "border-border",
      )}
    >
      <div className="flex items-start justify-between gap-2 text-muted-foreground">
        <span className="text-[10px] font-semibold uppercase leading-tight tracking-[0.06em] @min-[34rem]:min-h-8 @min-[34rem]:text-[11px]">
          {title}
        </span>
        <span className={cn("shrink-0", alert && "text-amber-700")}>{icon}</span>
      </div>
      <div>
        <p className="text-xl font-semibold leading-none tracking-tight tabular-nums">{primary}</p>
        <div className="mt-2 min-h-8 space-y-0.5 text-[11px] leading-tight text-muted-foreground">
          {secondary}
        </div>
      </div>
    </Link>
  );
}

function OpportunityStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}
