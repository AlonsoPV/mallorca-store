-- Read-only view of orders that qualify as confirmed sales (live evidence).
-- Does not mutate historical payment_status. Apply manually on managed Postgres.

CREATE OR REPLACE VIEW v_confirmed_sales AS
SELECT
  o.id AS order_id,
  o.order_number,
  o.branch_id,
  o.payment_status,
  o.payment_method,
  o.status AS order_status,
  CASE
    WHEN coalesce(o.amount_paid, 0) > 0 THEN o.amount_paid
    ELSE o.total
  END AS gross_amount,
  sale_pay.net_amount,
  sale_pay.paypal_fee,
  sale_pay.environment AS payment_environment,
  coalesce(sale_pay.paid_at, o.paid_at) AS accounting_paid_at,
  o.created_at AS order_created_at
FROM orders o
LEFT JOIN LATERAL (
  SELECT
    p.environment,
    p.paid_at,
    p.provider_payment_id,
    p.provider_checkout_id,
    p.net_amount,
    p.paypal_fee
  FROM order_payments p
  WHERE p.order_id = o.id
  ORDER BY p.id DESC
  LIMIT 1
) sale_pay ON true
WHERE o.payment_status IN ('paid', 'refunded', 'partially_refunded')
  AND (
    (
      o.payment_method IN ('PAYPAL', 'MERCADO_PAGO', 'PAYMENT_LINK', 'ONLINE')
      AND sale_pay.environment = 'live'
      AND sale_pay.paid_at IS NOT NULL
      AND coalesce(
        nullif(trim(sale_pay.provider_payment_id), ''),
        nullif(trim(sale_pay.provider_checkout_id), '')
      ) IS NOT NULL
      AND NOT coalesce(o.payment_link_url, '') ILIKE '%sandbox%'
    )
    OR (
      (
        o.payment_method IN ('CASH', 'CASH_ON_PICKUP', 'TERMINAL', 'TRANSFER', 'COURTESY')
        OR o.payment_method IS NULL
      )
      AND coalesce(sale_pay.environment, 'live') <> 'sandbox'
      AND coalesce(o.paid_at, sale_pay.paid_at) IS NOT NULL
      AND NOT coalesce(o.payment_link_url, '') ILIKE '%sandbox%'
    )
  );
