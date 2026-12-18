WITH refund_totals AS (
  SELECT sale_id, SUM(amount) AS refunded_amount
  FROM refunds
  WHERE refunded_on < DATE '2026-02-01'
  GROUP BY sale_id
)
SELECT COALESCE(SUM(s.amount - COALESCE(rt.refunded_amount, 0)), 0) AS net_sales
FROM sales s
LEFT JOIN refund_totals rt ON rt.sale_id = s.id
WHERE s.status = 'paid'
  AND s.sold_on >= DATE '2026-01-01'
  AND s.sold_on < DATE '2026-02-01';
