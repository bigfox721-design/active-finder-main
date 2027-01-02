ALTER TABLE zoho_webhook_log ADD COLUMN branch_id VARCHAR(36) CHARACTER SET ascii,
 ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT;

ALTER TABLE finished_goods DROP CONSTRAINT CONSTRAINT_2,
 ADD CONSTRAINT ck_batch_balance CHECK (quantity > 0 OR (quantity=0 AND billable AND qa_status='passed'));

ALTER TABLE edit_overrides ADD COLUMN sub_product_id VARCHAR(36) CHARACTER SET ascii,
 ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE CASCADE;

ALTER TABLE sales_entries
 ADD COLUMN batch_number TEXT,
 ADD COLUMN finished_goods_id VARCHAR(36) CHARACTER SET ascii,
 ADD COLUMN customer_id VARCHAR(36) CHARACTER SET ascii,
 ADD COLUMN unit_price DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN tax_rate DECIMAL(5,2) NOT NULL DEFAULT 0,
 ADD COLUMN subtotal DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN total_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN customer_name TEXT,
 ADD COLUMN confirmed_at DATETIME(6),
 ADD COLUMN confirmed_by VARCHAR(36) CHARACTER SET ascii,
 ADD COLUMN cancelled_at DATETIME(6),
 ADD COLUMN cancelled_by VARCHAR(36) CHARACTER SET ascii,
 ADD COLUMN cancel_reason TEXT,
 ADD INDEX ix_sale_status (branch_id,status(20)),
 ADD FOREIGN KEY (finished_goods_id) REFERENCES finished_goods(id) ON DELETE RESTRICT,
 ADD FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
 ADD FOREIGN KEY (confirmed_by) REFERENCES app_accounts(id) ON DELETE SET NULL,
 ADD FOREIGN KEY (cancelled_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

CREATE OR REPLACE VIEW billing_queue_view AS
 SELECT f.id finished_goods_id,f.branch_id,f.product_id,p.name product_name,p.unit product_unit,
 p.code product_code,f.batch_number,f.quantity produced_qty,a.quantity approved_qty,
 (SELECT COALESCE(SUM(s.quantity),0) FROM sales_entries s WHERE s.finished_goods_id=f.id
 AND s.branch_id=f.branch_id AND s.status='confirmed') billed_qty,
 a.quantity available_qty,f.produced_at,a.approved_at qa_approved_at
 FROM finished_goods f JOIN products p ON p.id=f.product_id AND p.branch_id=f.branch_id
 JOIN approved_stock a ON a.finished_goods_id=f.id AND a.branch_id=f.branch_id AND a.product_id=f.product_id
 WHERE f.billable AND f.qa_status='passed' AND a.quantity>0;

CREATE OR REPLACE VIEW billing_blocked_view AS
 SELECT f.id finished_goods_id,f.branch_id,f.product_id,p.name product_name,p.unit product_unit,
 f.batch_number,f.quantity,f.qa_status,f.billable,f.produced_at,
 CASE f.qa_status WHEN 'pending' THEN 'QA inspection pending'
 WHEN 'pending_reinspection' THEN 'Quantity in rework — awaiting re-inspection'
 WHEN 'rejected' THEN 'Quantity rejected by QA' ELSE 'Approved but not marked billable' END block_reason
 FROM finished_goods f JOIN products p ON p.id=f.product_id AND p.branch_id=f.branch_id
 WHERE f.qa_status IN ('pending','pending_reinspection','rejected') OR (f.qa_status='passed' AND NOT f.billable);
