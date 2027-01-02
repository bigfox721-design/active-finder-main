-- Phase 2 additions for the generated MySQL/MariaDB schema.
CREATE TABLE purchase_sequences (
  prefix VARCHAR(32) CHARACTER SET ascii PRIMARY KEY,
  last_number BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB;

CREATE TABLE purchase_proformas (
  id VARCHAR(36) CHARACTER SET ascii PRIMARY KEY,
  branch_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  purchase_order_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  version INT NOT NULL,
  invoice_number VARCHAR(120) NOT NULL,
  invoice_date DATE NOT NULL,
  total_amount DECIMAL(14,2) NOT NULL,
  document_path VARCHAR(500) NOT NULL,
  uploaded_by VARCHAR(36) CHARACTER SET ascii NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (purchase_order_id,version),
  UNIQUE (document_path),
  CHECK (version > 0 AND total_amount > 0),
  FOREIGN KEY (purchase_order_id,branch_id) REFERENCES purchase_orders(id,branch_id) ON DELETE RESTRICT,
  FOREIGN KEY (uploaded_by) REFERENCES app_accounts(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE purchase_payments (
  id VARCHAR(36) CHARACTER SET ascii PRIMARY KEY,
  branch_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  purchase_order_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  payment_date DATE NOT NULL,
  payment_method VARCHAR(32) NOT NULL,
  payment_reference VARCHAR(120),
  operation_key VARCHAR(128) CHARACTER SET ascii NOT NULL,
  notes LONGTEXT,
  recorded_by VARCHAR(36) CHARACTER SET ascii NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (purchase_order_id,operation_key),
  UNIQUE (purchase_order_id,payment_reference),
  CHECK (amount > 0),
  FOREIGN KEY (purchase_order_id,branch_id) REFERENCES purchase_orders(id,branch_id) ON DELETE RESTRICT,
  FOREIGN KEY (recorded_by) REFERENCES app_accounts(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE purchase_events (
  id VARCHAR(36) CHARACTER SET ascii PRIMARY KEY,
  branch_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  actor_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  action VARCHAR(60) NOT NULL,
  entity_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  request_id VARCHAR(36) CHARACTER SET ascii,
  order_id VARCHAR(36) CHARACTER SET ascii,
  details JSON NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY request_history (branch_id,request_id,created_at),
  KEY order_history (branch_id,order_id,created_at),
  FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT,
  FOREIGN KEY (actor_id) REFERENCES app_accounts(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE purchase_operations (
  branch_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  actor_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  operation VARCHAR(60) NOT NULL,
  operation_key VARCHAR(128) CHARACTER SET ascii NOT NULL,
  payload_hash BINARY(32) NOT NULL,
  result JSON,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (branch_id,actor_id,operation,operation_key)
) ENGINE=InnoDB;

ALTER TABLE raw_material_receipts ADD FOREIGN KEY (purchase_bill_id) REFERENCES purchase_bills(id) ON DELETE RESTRICT;
ALTER TABLE raw_material_receipts ADD FOREIGN KEY (purchase_order_item_id) REFERENCES purchase_order_items(id) ON DELETE RESTRICT;
ALTER TABLE raw_material_receipts ADD FOREIGN KEY (stock_posted_by) REFERENCES app_accounts(id) ON DELETE RESTRICT;
ALTER TABLE inventory_logs ADD FOREIGN KEY (purchase_receipt_id) REFERENCES raw_material_receipts(id) ON DELETE RESTRICT;
ALTER TABLE purchase_requests ADD FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT;
