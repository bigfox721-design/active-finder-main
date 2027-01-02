-- One release, rejection and rework task per source batch. Reinspection
-- creates a new batch ID. Existing duplicate rows must be reconciled first.
CREATE UNIQUE INDEX IF NOT EXISTS uq_approved_stock_batch ON approved_stock (finished_goods_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rejected_stock_batch ON rejected_stock (finished_goods_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rework_source_batch ON rework_orders (finished_goods_id);
CREATE INDEX IF NOT EXISTS ix_qc_entry_history ON quality_checks (production_entry_id, created_at);
CREATE INDEX IF NOT EXISTS ix_production_batch_order ON finished_goods (production_order_id, branch_id);
CREATE INDEX IF NOT EXISTS ix_production_material_issue ON material_consumption (production_order_id, branch_id, cancelled_at);
CREATE INDEX IF NOT EXISTS ix_production_inventory_history ON inventory_logs (branch_id, product_id, created_at);
