/**
 * Single source of truth for “venta confirmada” accounting.
 * Pure classifiers live in confirmed-sales-core.ts (no DB).
 */
import { pool } from "@workspace/db";
import {
  ACCOUNTING_PAID_AT,
  CONFIRMED_GROSS,
  CONFIRMED_SALE_PREDICATE,
  LATEST_PAYMENT_JOIN,
} from "./confirmed-sales-sql.ts";
import { classifySale, SALES_TIMEZONE } from "./confirmed-sales-core.ts";

export * from "./confirmed-sales-core.ts";

export type ConfirmedSalesQuery = {
  from: Date;
  to: Date;
  branchIds?: number[] | null;
};

function branchClause(
  branchIds: number[] | null | undefined,
  params: unknown[],
): string {
  if (branchIds == null) return "";
  if (!branchIds.length) return "and false";
  params.push(branchIds);
  return `and o.branch_id = any($${params.length}::int[])`;
}

export type ConfirmedSalesTotals = {
  orderCount: number;
  grossRevenue: number;
  netRevenue: number | null;
  netPendingCount: number;
  avgTicket: number;
  piecesSold: number;
  dateBasis: "paid_at";
  timezone: typeof SALES_TIMEZONE;
};

export async function queryConfirmedSalesTotals(
  input: ConfirmedSalesQuery,
): Promise<ConfirmedSalesTotals> {
  const params: unknown[] = [input.from, input.to];
  const branch = branchClause(input.branchIds, params);
  const { rows } = await pool.query<{
    order_count: string;
    gross_revenue: string;
    net_revenue: string | null;
    net_pending_count: string;
  }>(
    `
    select
      count(*)::int as order_count,
      coalesce(sum(${CONFIRMED_GROSS}), 0)::numeric as gross_revenue,
      sum(sale_pay.net_amount) filter (where sale_pay.net_amount is not null)::numeric as net_revenue,
      count(*) filter (where sale_pay.net_amount is null)::int as net_pending_count
    from orders o
    ${LATEST_PAYMENT_JOIN}
    where (${CONFIRMED_SALE_PREDICATE})
      and ${ACCOUNTING_PAID_AT} >= $1
      and ${ACCOUNTING_PAID_AT} < $2
      ${branch}
    `,
    params,
  );
  const row = rows[0];
  const orderCount = Number(row?.order_count ?? 0);
  const grossRevenue = Number(row?.gross_revenue ?? 0);
  const netPendingCount = Number(row?.net_pending_count ?? 0);
  const netRevenue =
    row?.net_revenue == null || netPendingCount === orderCount
      ? null
      : Number(row.net_revenue);

  const pieceParams: unknown[] = [input.from, input.to];
  const pieceBranch = branchClause(input.branchIds, pieceParams);
  const piecesRes = await pool.query<{ pieces: string }>(
    `
    select coalesce(sum(oi.quantity), 0)::int as pieces
    from order_items oi
    inner join orders o on o.id = oi.order_id
    ${LATEST_PAYMENT_JOIN}
    where (${CONFIRMED_SALE_PREDICATE})
      and ${ACCOUNTING_PAID_AT} >= $1
      and ${ACCOUNTING_PAID_AT} < $2
      ${pieceBranch}
    `,
    pieceParams,
  );

  return {
    orderCount,
    grossRevenue,
    netRevenue,
    netPendingCount,
    avgTicket: orderCount > 0 ? grossRevenue / orderCount : 0,
    piecesSold: Number(piecesRes.rows[0]?.pieces ?? 0),
    dateBasis: "paid_at",
    timezone: SALES_TIMEZONE,
  };
}

export type BranchConfirmedSalesRow = {
  branchId: number;
  orderCount: number;
  revenue: number;
  netRevenue: number | null;
  netPending: boolean;
  avgTicket: number;
};

export async function queryConfirmedSalesByBranch(
  input: ConfirmedSalesQuery,
): Promise<BranchConfirmedSalesRow[]> {
  const params: unknown[] = [input.from, input.to];
  const branch = branchClause(input.branchIds, params);
  const { rows } = await pool.query<{
    branch_id: number;
    order_count: string;
    revenue: string;
    net_revenue: string | null;
    net_pending_count: string;
  }>(
    `
    select
      o.branch_id,
      count(*)::int as order_count,
      coalesce(sum(${CONFIRMED_GROSS}), 0)::numeric as revenue,
      sum(sale_pay.net_amount) filter (where sale_pay.net_amount is not null)::numeric as net_revenue,
      count(*) filter (where sale_pay.net_amount is null)::int as net_pending_count
    from orders o
    ${LATEST_PAYMENT_JOIN}
    where (${CONFIRMED_SALE_PREDICATE})
      and ${ACCOUNTING_PAID_AT} >= $1
      and ${ACCOUNTING_PAID_AT} < $2
      ${branch}
    group by o.branch_id
    `,
    params,
  );

  return rows.map((r) => {
    const orderCount = Number(r.order_count);
    const revenue = Number(r.revenue);
    const netPendingCount = Number(r.net_pending_count);
    return {
      branchId: Number(r.branch_id),
      orderCount,
      revenue,
      netRevenue:
        r.net_revenue == null || netPendingCount === orderCount
          ? null
          : Number(r.net_revenue),
      netPending: netPendingCount > 0,
      avgTicket: orderCount > 0 ? revenue / orderCount : 0,
    };
  });
}

export type OpportunityMetrics = {
  pendingPaymentOrders: number;
  processingOrders: number;
  reconcileOrders: number;
  cancelledUnpaidOrders: number;
  sandboxOrders: number;
  potentialAmount: number;
};

export async function queryOpportunityMetrics(
  input: ConfirmedSalesQuery & { useCreatedAt?: boolean },
): Promise<OpportunityMetrics> {
  const params: unknown[] = [input.from, input.to];
  const branch = branchClause(input.branchIds, params);
  const dateCol = input.useCreatedAt ? "o.created_at" : "o.scheduled_start";
  const { rows } = await pool.query<{
    pending_payment_orders: string;
    processing_orders: string;
    reconcile_orders: string;
    cancelled_unpaid_orders: string;
    sandbox_orders: string;
    potential_amount: string;
  }>(
    `
    select
      count(*) filter (where o.payment_status = 'unpaid' and o.status = 'pending_payment')::int as pending_payment_orders,
      count(*) filter (where o.payment_status = 'processing')::int as processing_orders,
      count(*) filter (
        where o.payment_status = 'partially_paid'
           or (o.payment_status = 'paid' and o.paid_at is null)
      )::int as reconcile_orders,
      count(*) filter (
        where o.status = 'cancelled'
          and o.payment_status in ('unpaid', 'cancelled', 'failed')
      )::int as cancelled_unpaid_orders,
      count(*) filter (where coalesce(o.payment_link_url, '') ilike '%sandbox%')::int as sandbox_orders,
      coalesce(
        sum(o.total) filter (
          where o.payment_status in ('unpaid', 'processing', 'partially_paid')
            and o.status <> 'cancelled'
        ),
        0
      )::numeric as potential_amount
    from orders o
    where ${dateCol} >= $1
      and ${dateCol} < $2
      ${branch}
    `,
    params,
  );
  const row = rows[0];
  return {
    pendingPaymentOrders: Number(row?.pending_payment_orders ?? 0),
    processingOrders: Number(row?.processing_orders ?? 0),
    reconcileOrders: Number(row?.reconcile_orders ?? 0),
    cancelledUnpaidOrders: Number(row?.cancelled_unpaid_orders ?? 0),
    sandboxOrders: Number(row?.sandbox_orders ?? 0),
    potentialAmount: Number(row?.potential_amount ?? 0),
  };
}

export type ReconciliationIssue = {
  orderId: string;
  orderNumber: string;
  issue: string;
  paymentStatus: string;
  status: string;
  paymentMethod: string | null;
  total: number;
  amountPaid: number;
  paymentEnvironment: string | null;
  paidAt: string | null;
  createdAt: string;
};

export async function querySalesReconciliationIssues(options?: {
  branchIds?: number[] | null;
  orderNumber?: string | null;
  limit?: number;
}): Promise<ReconciliationIssue[]> {
  const limit = options?.limit ?? 200;
  const params: unknown[] = [];
  const branch = branchClause(options?.branchIds, params);
  let orderNumberClause = "";
  if (options?.orderNumber?.trim()) {
    params.push(options.orderNumber.trim());
    orderNumberClause = `or o.order_number = $${params.length}`;
  }
  params.push(limit);
  const limitIdx = params.length;

  const { rows } = await pool.query<{
    id: string;
    order_number: string;
    payment_status: string;
    status: string;
    payment_method: string | null;
    total: string;
    amount_paid: string;
    paid_at: Date | null;
    created_at: Date;
    payment_link_url: string | null;
    environment: string | null;
    provider_payment_id: string | null;
    provider_checkout_id: string | null;
    payment_paid_at: Date | null;
  }>(
    `
    select
      o.id,
      o.order_number,
      o.payment_status,
      o.status,
      o.payment_method,
      o.total::text,
      o.amount_paid::text,
      o.paid_at,
      o.created_at,
      o.payment_link_url,
      sale_pay.environment,
      sale_pay.provider_payment_id,
      sale_pay.provider_checkout_id,
      sale_pay.paid_at as payment_paid_at
    from orders o
    ${LATEST_PAYMENT_JOIN}
    where (
      (o.payment_status = 'paid' and coalesce(o.payment_link_url, '') ilike '%sandbox%')
      or (o.payment_status = 'paid' and sale_pay.environment = 'sandbox')
      or (
        o.payment_status = 'paid'
        and o.payment_method in ('PAYPAL', 'MERCADO_PAGO', 'PAYMENT_LINK', 'ONLINE')
        and (
          sale_pay.environment is distinct from 'live'
          or sale_pay.paid_at is null
          or coalesce(
            nullif(trim(sale_pay.provider_payment_id), ''),
            nullif(trim(sale_pay.provider_checkout_id), '')
          ) is null
        )
      )
      or (o.status = 'completed' and o.payment_status not in ('paid', 'refunded', 'partially_refunded'))
      or (o.payment_status = 'processing' and o.created_at < now() - interval '24 hours')
      or (
        o.payment_status = 'paid'
        and abs(coalesce(o.amount_paid, 0) - o.total) > 0.02
        and coalesce(o.amount_paid, 0) > 0
      )
      or (o.status = 'cancelled' and o.payment_status in ('paid', 'refunded', 'partially_refunded'))
      ${orderNumberClause}
    )
    ${branch}
    order by o.created_at desc
    limit $${limitIdx}
    `,
    params,
  );

  return rows.map((r) => {
    const classified = classifySale({
      paymentStatus: r.payment_status,
      paymentMethod: r.payment_method,
      paymentLinkUrl: r.payment_link_url,
      amountPaid: Number(r.amount_paid),
      total: Number(r.total),
      paidAt: r.paid_at,
      status: r.status,
      paymentEnvironment:
        r.environment === "sandbox" || r.environment === "live" ? r.environment : null,
      providerPaymentId: r.provider_payment_id,
      providerCheckoutId: r.provider_checkout_id,
      paymentPaidAt: r.payment_paid_at,
    });
    return {
      orderId: r.id,
      orderNumber: r.order_number,
      issue: classified.reason,
      paymentStatus: r.payment_status,
      status: r.status,
      paymentMethod: r.payment_method,
      total: Number(r.total),
      amountPaid: Number(r.amount_paid),
      paymentEnvironment: r.environment,
      paidAt: (r.payment_paid_at || r.paid_at)?.toISOString?.() ?? null,
      createdAt: r.created_at.toISOString(),
    };
  });
}
