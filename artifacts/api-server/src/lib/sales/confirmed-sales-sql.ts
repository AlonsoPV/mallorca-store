/** Raw SQL fragments shared by confirmed-sales aggregations (Postgres). */

export const CONFIRMED_SALE_PREDICATE = `
  o.payment_status in ('paid', 'refunded', 'partially_refunded')
  and (
    (
      o.payment_method in ('PAYPAL', 'MERCADO_PAGO', 'PAYMENT_LINK', 'ONLINE')
      and sale_pay.environment = 'live'
      and sale_pay.paid_at is not null
      and coalesce(
        nullif(trim(sale_pay.provider_payment_id), ''),
        nullif(trim(sale_pay.provider_checkout_id), '')
      ) is not null
      and not coalesce(o.payment_link_url, '') ilike '%sandbox%'
    )
    or (
      (
        o.payment_method in ('CASH', 'CASH_ON_PICKUP', 'TERMINAL', 'TRANSFER', 'COURTESY')
        or o.payment_method is null
      )
      and coalesce(sale_pay.environment, 'live') <> 'sandbox'
      and coalesce(o.paid_at, sale_pay.paid_at) is not null
      and not coalesce(o.payment_link_url, '') ilike '%sandbox%'
    )
  )
`;

export const LATEST_PAYMENT_JOIN = `
  left join lateral (
    select
      p.environment,
      p.paid_at,
      p.provider_payment_id,
      p.provider_checkout_id,
      p.net_amount,
      p.paypal_fee,
      p.gross_amount
    from order_payments p
    where p.order_id = o.id
    order by p.id desc
    limit 1
  ) sale_pay on true
`;

export const ACCOUNTING_PAID_AT = `coalesce(sale_pay.paid_at, o.paid_at)`;

export const CONFIRMED_GROSS = `
  case
    when coalesce(o.amount_paid, 0) > 0 then o.amount_paid
    else o.total
  end
`;
