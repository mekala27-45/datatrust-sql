SELECT COALESCE(SUM(DISTINCT s.amount), 0) - COALESCE(SUM(r.amount), 0) AS net_sales
FROM sales s
LEFT JOIN refunds r
  ON r.sale_id = s.id AND r.refunded_on < DATE '2026-02-01'
WHERE s.status = 'paid'
  AND s.sold_on >= DATE '2026-01-01'
  AND s.sold_on < DATE '2026-02-01';
