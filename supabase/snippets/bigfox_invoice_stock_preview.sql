-- Read only, before or after migration 20261229000003.
-- Net includes cancellation and edit credits. Never infer stock from receipt quantity.
WITH checks AS (
  SELECT i.id,i.invoice_number,i.status,i.branch_id,i.product_id,i.invoiced_qty,i.created_at,
    s.rows_found,s.available,m.movements,m.posted,r.confirmed,
    EXISTS (
      SELECT 1 FROM public.inventory_logs l
      LEFT JOIN public.processed_invoices z ON l.reference_id='zoho-'||z.invoice_id
      WHERE l.product_id=i.product_id AND l.quantity_change<0
        AND (position(lower(i.invoice_number) in lower(l.reference_id))>0
          OR lower(btrim(z.invoice_number))=lower(btrim(i.invoice_number)))
    ) AS possible_prior_sale
  FROM public.bigfox_sales_order_invoices i
  CROSS JOIN LATERAL (
    SELECT count(*) rows_found,min(quantity) available FROM public.inventory
    WHERE branch_id=i.branch_id AND product_id=i.product_id
  ) s
  CROSS JOIN LATERAL (
    SELECT count(*) movements,coalesce(sum(previous_stock-new_stock),0) posted
    FROM public.bigfox_sales_order_stock_movements WHERE invoice_id=i.id
  ) m
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(confirmed_qty),0) confirmed
    FROM public.bigfox_sales_order_invoice_receipts WHERE invoice_id=i.id
  ) r
), classified AS (
  SELECT *,CASE
    WHEN status='cancelled' THEN 'Skip cancelled'
    WHEN posted=invoiced_qty AND movements>0 THEN 'Already posted'
    WHEN movements>0 OR confirmed>0 OR possible_prior_sale THEN 'Review prior activity'
    WHEN rows_found<>1 OR available IS NULL THEN 'Review inventory mapping'
    ELSE 'Candidate' END AS review
  FROM checks
), balances AS (
  SELECT *, available-coalesce(sum(invoiced_qty) FILTER (WHERE review='Candidate')
    OVER (PARTITION BY branch_id,product_id ORDER BY created_at,id),0) AS projected
  FROM classified
)
SELECT id,invoice_number,branch_id,product_id,invoiced_qty,posted,confirmed,available,
  CASE WHEN review='Candidate' THEN projected END AS projected_balance,
  CASE WHEN review='Candidate' AND projected<0 THEN 'Insufficient stock' ELSE review END AS decision
FROM balances ORDER BY branch_id,product_id,created_at,id;
