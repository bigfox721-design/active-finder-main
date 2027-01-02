SET NAMES utf8mb4;
SET time_zone = '+00:00';
CREATE TABLE app_accounts (
  id VARCHAR(36) CHARACTER SET ascii PRIMARY KEY,
  email VARCHAR(255) NULL UNIQUE,
  password_hash VARCHAR(255) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  email_confirmed_at DATETIME(6),
  banned_until DATETIME(6),
  deleted_at DATETIME(6),
  is_sso_user BOOLEAN NOT NULL DEFAULT 0,
  is_anonymous BOOLEAN NOT NULL DEFAULT 0,
  mfa_required BOOLEAN NOT NULL DEFAULT 0,
  CHECK (email IS NULL OR email = LOWER(TRIM(email)))
) ENGINE=InnoDB;
CREATE TABLE app_auth_limits (
  scope_hash BINARY(32) PRIMARY KEY,
  window_start DATETIME(6) NOT NULL,
  attempts INT UNSIGNED NOT NULL,
  KEY app_auth_window (window_start)
) ENGINE=InnoDB;
CREATE TABLE app_sessions (
  token_hash BINARY(32) PRIMARY KEY,
  user_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE app_incoming_pdf_tickets (
  ticket_hash BINARY(32) PRIMARY KEY,
  session_hash BINARY(32) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  kind ENUM('upload','register','read') NOT NULL,
  metadata JSON NOT NULL,
  content LONGBLOB,
  INDEX (expires_at),
  FOREIGN KEY (session_hash) REFERENCES app_sessions(token_hash) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE app_password_resets (
  user_id VARCHAR(36) CHARACTER SET ascii PRIMARY KEY,
  token_hash BINARY(32) NOT NULL UNIQUE,
  expires_at DATETIME(6) NOT NULL,
  FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE app_files (
  bucket VARCHAR(80) NOT NULL,
  path VARCHAR(600) NOT NULL,
  mime VARCHAR(150) NOT NULL,
  content LONGBLOB NOT NULL,
  PRIMARY KEY(bucket,path)
) ENGINE=InnoDB;

CREATE TABLE `accessories` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `name` LONGTEXT NOT NULL,
  `code` LONGTEXT,
  `unit` LONGTEXT NOT NULL DEFAULT ('pcs'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `accessory_inventory` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `accessory_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `plan_qty` INT NOT NULL DEFAULT 0,
  `actual_complete_qty` INT NOT NULL DEFAULT 0,
  `stock_qty` INT NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (branch_id, accessory_id),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `activity_logs` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `action` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL,
  `user_id` VARCHAR(36) CHARACTER SET ascii,
  `user_name` LONGTEXT,
  `metadata` JSON DEFAULT ('{}'),
  `created_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
  `user_role` LONGTEXT,
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `approved_stock` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `finished_goods_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity` INT NOT NULL,
  `approved_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((quantity > 0))
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_order_audit_events` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `entity_type` LONGTEXT NOT NULL,
  `entity_id` VARCHAR(36) CHARACTER SET ascii,
  `action` LONGTEXT NOT NULL,
  `actor_id` VARCHAR(36) CHARACTER SET ascii,
  `before_json` JSON,
  `after_json` JSON,
  `reason` LONGTEXT,
  `metadata` JSON,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((action IN ('created', 'updated', 'confirmed', 'cancelled', 'cancellation_requested', 'revision_created', 'revision_superseded', 'invoice_recorded', 'invoice_cancelled', 'invoice_links_migrated', 'document_registered', 'invoice_created', 'invoice_updated', 'document_uploaded', 'document_replaced', 'eway_bill_uploaded', 'triplicate_uploaded', 'triplicate_receipt_confirmed', 'stock_deducted', 'stock_restored', 'sent', 'reopened', 'po_reference_set'))),
  CHECK ((entity_type IN ('order', 'line', 'document', 'invoice_link', 'invoice', 'stock_movement'))),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_order_documents` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `storage_bucket` VARCHAR(80) NOT NULL DEFAULT 'bigfox-sales-orders',
  `storage_path` VARCHAR(500) NOT NULL,
  `file_name` LONGTEXT NOT NULL,
  `mime_type` LONGTEXT NOT NULL DEFAULT ('application/pdf'),
  `size_bytes` BIGINT,
  `sha256` LONGTEXT,
  `is_primary` BOOLEAN NOT NULL DEFAULT 0,
  `uploaded_by` VARCHAR(36) CHARACTER SET ascii,
  `uploaded_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE (storage_bucket, storage_path),
  `_uq_bfso_docs_one_primary_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF(is_primary, RTRIM(`sales_order_id`), NULL)) VIRTUAL,
  UNIQUE KEY `uq_bfso_docs_one_primary` (`_uq_bfso_docs_one_primary_0`)
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_order_invoice_documents` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `invoice_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `document_type` VARCHAR(255) NOT NULL,
  `storage_bucket` VARCHAR(80) NOT NULL DEFAULT 'bigfox-sales-orders',
  `storage_path` VARCHAR(500) NOT NULL,
  `file_name` LONGTEXT NOT NULL,
  `mime_type` LONGTEXT NOT NULL DEFAULT ('application/pdf'),
  `size_bytes` BIGINT,
  `sha256` LONGTEXT,
  `version` INT NOT NULL DEFAULT 1,
  `is_current` BOOLEAN NOT NULL DEFAULT 1,
  `uploaded_by` VARCHAR(36) CHARACTER SET ascii,
  `uploaded_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (storage_bucket, storage_path),
  CHECK ((document_type IN ('original', 'duplicate', 'triplicate', 'triplicate_sealed', 'eway_bill'))),
  PRIMARY KEY (id),
  CHECK ((version > 0)),
  `_uq_bfso_invoice_docs_current_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF(is_current, RTRIM(`invoice_id`), NULL)) VIRTUAL,
  `_uq_bfso_invoice_docs_current_1` VARCHAR(255) GENERATED ALWAYS AS (IF(is_current, `document_type`, NULL)) VIRTUAL,
  UNIQUE KEY `uq_bfso_invoice_docs_current` (`_uq_bfso_invoice_docs_current_0`, `_uq_bfso_invoice_docs_current_1`)
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_order_invoice_links` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sales_order_line_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `order_root_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `line_no` INT NOT NULL,
  `invoice_number` LONGTEXT,
  `sales_entry_id` VARCHAR(36) CHARACTER SET ascii,
  `dispatch_id` VARCHAR(36) CHARACTER SET ascii,
  `invoiced_qty` INT NOT NULL,
  `idempotency_key` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `cancel_reason` LONGTEXT,
  `cancelled_at` DATETIME(6),
  `cancelled_by` VARCHAR(36) CHARACTER SET ascii,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (order_root_id, line_no, idempotency_key),
  CHECK ((invoiced_qty > 0)),
  CHECK ((line_no > 0)),
  PRIMARY KEY (id),
  CHECK ((status IN ('active', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_order_invoice_receipts` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `receipt_reference` VARCHAR(255) NOT NULL,
  `invoice_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `document_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `received_date` DATE NOT NULL,
  `received_by_name` LONGTEXT,
  `confirmed_qty` INT NOT NULL,
  `confirmed_by` VARCHAR(36) CHARACTER SET ascii,
  `confirmed_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `idempotency_key` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `notes` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((confirmed_qty > 0)),
  UNIQUE (idempotency_key),
  PRIMARY KEY (id),
  UNIQUE (receipt_reference),
  UNIQUE KEY `bfso_receipt_per_document` (`document_id`)
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_order_invoices` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sales_order_line_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `invoice_link_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `invoice_number` VARCHAR(255) NOT NULL,
  `invoice_date` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `invoiced_qty` INT NOT NULL,
  `unit_price` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `tax_rate` DECIMAL(6,2) NOT NULL DEFAULT 0,
  `subtotal` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `tax_amount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `total_amount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `notes` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `cancel_reason` LONGTEXT,
  `cancelled_at` DATETIME(6),
  `cancelled_by` VARCHAR(36) CHARACTER SET ascii,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (branch_id, invoice_number),
  UNIQUE (invoice_link_id),
  CHECK ((invoiced_qty > 0)),
  PRIMARY KEY (id),
  CHECK ((status IN ('active', 'cancelled'))),
  CHECK ((tax_rate >= (0))),
  CHECK ((unit_price >= (0)))
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_order_lines` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `line_no` INT NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `unmatched_code` LONGTEXT,
  `unmatched_name` LONGTEXT,
  `original_requested_qty` INT NOT NULL DEFAULT 0,
  `ordered_qty` INT NOT NULL,
  `unit_price` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `tax_rate` DECIMAL(6,2) NOT NULL DEFAULT 0,
  `line_subtotal` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `line_total` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (id, branch_id),
  CHECK ((line_no > 0)),
  CHECK ((ordered_qty > 0)),
  CHECK ((original_requested_qty >= 0)),
  PRIMARY KEY (id),
  UNIQUE (sales_order_id, line_no)
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_order_stock_movements` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `movement_id` VARCHAR(255) NOT NULL,
  `receipt_id` VARCHAR(36) CHARACTER SET ascii,
  `invoice_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_name` LONGTEXT,
  `inventory_id` VARCHAR(36) CHARACTER SET ascii,
  `so_number` LONGTEXT NOT NULL,
  `invoice_number` LONGTEXT NOT NULL,
  `previous_stock` INT NOT NULL,
  `deducted_qty` INT NOT NULL,
  `new_stock` INT NOT NULL,
  `transaction_date` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `confirmed_by` VARCHAR(36) CHARACTER SET ascii,
  `triplicate_receipt_reference` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `movement_kind` LONGTEXT NOT NULL DEFAULT ('legacy_receipt'),
  `quantity_change` INT,
  CHECK ((deducted_qty = abs(quantity_change))),
  CHECK ((deducted_qty > 0)),
  UNIQUE (movement_id),
  CHECK ((movement_kind IN ('legacy_receipt', 'invoice_created', 'quantity_increased', 'quantity_decreased', 'invoice_cancelled', 'invoice_reconciled'))),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `bigfox_sales_orders` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `customer_id` VARCHAR(36) CHARACTER SET ascii,
  `customer_name` LONGTEXT,
  `customer_gstin` LONGTEXT,
  `so_number` VARCHAR(255) NOT NULL,
  `order_date` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `status` LONGTEXT NOT NULL DEFAULT ('draft'),
  `subtotal` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `tax_total` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `grand_total` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `notes` LONGTEXT,
  `original_pdf_bucket` LONGTEXT,
  `original_pdf_path` LONGTEXT,
  `extracted_payload` JSON,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `confirmed_by` VARCHAR(36) CHARACTER SET ascii,
  `confirmed_at` DATETIME(6),
  `cancelled_by` VARCHAR(36) CHARACTER SET ascii,
  `cancelled_at` DATETIME(6),
  `cancel_reason` LONGTEXT,
  `cancellation_requested_by` VARCHAR(36) CHARACTER SET ascii,
  `cancellation_requested_at` DATETIME(6),
  `cancellation_request_reason` LONGTEXT,
  `revision_of` VARCHAR(36) CHARACTER SET ascii,
  `revision_no` INT NOT NULL DEFAULT 1,
  `root_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `is_current` BOOLEAN NOT NULL DEFAULT 1,
  `superseded_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `customer_po_number` LONGTEXT,
  `po_number_key` VARCHAR(255),
  `incoming_order_id` VARCHAR(36) CHARACTER SET ascii,
  `sent_at` DATETIME(6),
  `sent_by` VARCHAR(36) CHARACTER SET ascii,
  `sent_reopened_at` DATETIME(6),
  UNIQUE (branch_id, so_number),
  UNIQUE (id, branch_id),
  PRIMARY KEY (id),
  CHECK ((status IN ('draft', 'confirmed', 'sent', 'cancelled'))),
  UNIQUE KEY `uq_so_branch_po_ref` (`branch_id`, `po_number_key`),
  UNIQUE KEY `uq_bfso_incoming_order` (`incoming_order_id`)
) ENGINE=InnoDB;

CREATE TABLE `bigfox_workflow_settings` (
  `setting_key` VARCHAR(255) NOT NULL,
  `setting_value` DECIMAL(65,30) NOT NULL,
  `description` LONGTEXT,
  `updated_by` VARCHAR(36) CHARACTER SET ascii,
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (setting_key)
) ENGINE=InnoDB;

CREATE TABLE `branches` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `name` VARCHAR(255) NOT NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (name),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `cancellation_events` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `idempotency_key` VARCHAR(255) NOT NULL,
  `sale_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `released_qty` INT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `completed_at` DATETIME(6),
  UNIQUE (idempotency_key),
  PRIMARY KEY (id),
  CHECK ((released_qty > 0)),
  CHECK ((status IN ('pending', 'completed')))
) ENGINE=InnoDB;

CREATE TABLE `customer_fulfillments` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `requirement_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `customer_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `fulfilled_qty` INT NOT NULL,
  `batch_number` LONGTEXT,
  `finished_goods_id` VARCHAR(36) CHARACTER SET ascii,
  `sale_id` VARCHAR(36) CHARACTER SET ascii,
  `invoice_number` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `fulfilled_by` VARCHAR(36) CHARACTER SET ascii,
  `fulfilled_at` DATETIME(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((fulfilled_qty > 0)),
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'confirmed', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `customer_requirements` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `customer_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `required_qty` INT NOT NULL,
  `requirement_month` INT NOT NULL,
  `requirement_year` INT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `fulfilled_qty` INT NOT NULL DEFAULT 0,
  `remaining_qty` INT NOT NULL DEFAULT 0,
  `production_required` INT NOT NULL DEFAULT 0,
  `approved_stock_snapshot` INT NOT NULL DEFAULT 0,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((fulfilled_qty >= 0)),
  PRIMARY KEY (id),
  CHECK ((production_required >= 0)),
  CHECK ((remaining_qty >= 0)),
  CHECK ((required_qty > 0)),
  CHECK (((requirement_month >= 1) AND (requirement_month <= 12))),
  CHECK (((requirement_year >= 2020) AND (requirement_year <= 2100))),
  CHECK ((status IN ('pending', 'partially_fulfilled', 'fulfilled', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `customers` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `name` LONGTEXT NOT NULL,
  `contact_person` LONGTEXT,
  `phone` LONGTEXT,
  `email` LONGTEXT,
  `address` LONGTEXT,
  `gst_number` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((status IN ('active', 'inactive')))
) ENGINE=InnoDB;

CREATE TABLE `daily_inventory_snapshot` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `snapshot_date` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `opening_stock` INT NOT NULL DEFAULT 0,
  `closing_stock` INT NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (branch_id, product_id, snapshot_date),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `delivery_verification_events` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `idempotency_key` VARCHAR(255) NOT NULL,
  `dispatch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sale_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `total_quantity` INT NOT NULL,
  `status` VARCHAR(255) NOT NULL DEFAULT 'pending',
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `completed_at` DATETIME(6),
  UNIQUE (idempotency_key),
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'completed'))),
  CHECK ((total_quantity > 0)),
  `_idx_delivery_verification_events_dispatch_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF((status IN ('pending', 'completed')), RTRIM(`dispatch_id`), NULL)) VIRTUAL,
  UNIQUE KEY `idx_delivery_verification_events_dispatch` (`_idx_delivery_verification_events_dispatch_0`)
) ENGINE=InnoDB;

CREATE TABLE `dispatches` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sale_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `customer_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `finished_goods_id` VARCHAR(36) CHARACTER SET ascii,
  `invoice_number` LONGTEXT,
  `invoice_date` DATE,
  `invoice_document_url` LONGTEXT,
  `eway_bill_applicable` BOOLEAN NOT NULL DEFAULT 0,
  `eway_bill_number` LONGTEXT,
  `eway_bill_document_url` LONGTEXT,
  `eway_bill_date` DATE,
  `dispatch_quantity` INT NOT NULL,
  `dispatch_date` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `delivery_quantity` INT NOT NULL DEFAULT 0,
  `verified_delivery_quantity` INT NOT NULL DEFAULT 0,
  `signed_triplicate_invoice_url` LONGTEXT,
  `verification_status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `discrepancy_reason` LONGTEXT,
  `discrepancy_quantity` INT NOT NULL DEFAULT 0,
  `discrepancy_authorized` BOOLEAN NOT NULL DEFAULT 0,
  `discrepancy_authorized_by` VARCHAR(36) CHARACTER SET ascii,
  `discrepancy_authorized_at` DATETIME(6),
  `cancelled` BOOLEAN NOT NULL DEFAULT 0,
  `cancelled_at` DATETIME(6),
  `cancelled_by` VARCHAR(36) CHARACTER SET ascii,
  `cancel_reason` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((delivery_quantity >= 0)),
  CHECK ((discrepancy_quantity >= 0)),
  CHECK ((dispatch_quantity > 0)),
  PRIMARY KEY (id),
  CHECK ((verification_status IN ('pending', 'verified', 'discrepancy', 'cancelled'))),
  CHECK ((verified_delivery_quantity >= 0))
) ENGINE=InnoDB;

CREATE TABLE `edit_overrides` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `user_id` VARCHAR(36) CHARACTER SET ascii,
  `granted_by` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `reason` LONGTEXT,
  `expires_at` DATETIME(6) NOT NULL,
  `created_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
  `target_date` DATE,
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `finished_goods` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `production_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `quantity` INT NOT NULL,
  `qa_status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `notes` LONGTEXT,
  `produced_by` VARCHAR(36) CHARACTER SET ascii,
  `produced_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `batch_number` VARCHAR(255),
  `billable` BOOLEAN NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  CHECK ((qa_status IN ('pending', 'passed', 'rejected', 'pending_reinspection'))),
  CHECK ((quantity > 0)),
  UNIQUE KEY `idx_finished_goods_batch_number` (`batch_number`)
) ENGINE=InnoDB;

CREATE TABLE `incoming_po_deletion_jobs` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `bucket` LONGTEXT NOT NULL,
  `paths` JSON NOT NULL DEFAULT ('[]'),
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `attempt_count` INT NOT NULL DEFAULT 0,
  `max_attempts` INT NOT NULL DEFAULT 5,
  `last_error` LONGTEXT,
  `next_attempt_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `processed_at` DATETIME(6),
  CHECK ((attempt_count >= 0)),
  CHECK ((max_attempts > 0)),
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'processing', 'succeeded', 'failed')))
) ENGINE=InnoDB;

CREATE TABLE `incoming_production_order_audit` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `order_id` VARCHAR(36) CHARACTER SET ascii,
  `entity_type` LONGTEXT NOT NULL DEFAULT ('order'),
  `entity_id` VARCHAR(36) CHARACTER SET ascii,
  `action` LONGTEXT NOT NULL,
  `actor_id` VARCHAR(36) CHARACTER SET ascii,
  `actor_name` LONGTEXT,
  `actor_role` LONGTEXT,
  `before` JSON,
  `after` JSON,
  `reason` LONGTEXT,
  `metadata` JSON NOT NULL DEFAULT ('{}'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `incoming_production_order_documents` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `storage_bucket` VARCHAR(80) NOT NULL DEFAULT 'incoming-production-orders',
  `storage_path` VARCHAR(500) NOT NULL,
  `file_name` LONGTEXT NOT NULL,
  `mime_type` LONGTEXT NOT NULL DEFAULT ('application/pdf'),
  `size_bytes` BIGINT NOT NULL,
  `sha256` VARCHAR(255) NOT NULL,
  `is_primary` BOOLEAN NOT NULL DEFAULT 1,
  `uploaded_by` VARCHAR(36) CHARACTER SET ascii,
  `uploaded_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `verification_status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `verified_at` DATETIME(6),
  `verified_by` VARCHAR(36) CHARACTER SET ascii,
  `verified_sha256` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `superseded_at` DATETIME(6),
  `superseded_by_document_id` VARCHAR(36) CHARACTER SET ascii,
  CHECK ((storage_bucket = 'incoming-production-orders')),
  CHECK ((mime_type = 'application/pdf')),
  CHECK ((TRIM(storage_path) <> '')),
  CHECK ((sha256 REGEXP '^[0-9a-f]{64}$')),
  CHECK (((size_bytes > 0) AND (size_bytes <= 26214400))),
  PRIMARY KEY (id),
  CHECK ((status IN ('active', 'superseded'))),
  CHECK ((verification_status IN ('pending', 'verified', 'failed'))),
  CHECK (((verified_sha256 IS NULL) OR (verified_sha256 REGEXP '^[0-9a-f]{64}$'))),
  UNIQUE KEY `incoming_po_doc_bucket_path_uq` (`storage_bucket`, `storage_path`),
  `_incoming_po_doc_one_primary_uq_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF(is_primary, RTRIM(`order_id`), NULL)) VIRTUAL,
  UNIQUE KEY `incoming_po_doc_one_primary_uq` (`_incoming_po_doc_one_primary_uq_0`),
  UNIQUE KEY `incoming_po_doc_branch_sha_uq` (`branch_id`, `sha256`)
) ENGINE=InnoDB;

CREATE TABLE `incoming_production_order_items` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `line_no` INT NOT NULL,
  `raw_code` LONGTEXT,
  `raw_description` LONGTEXT,
  `raw_quantity` DECIMAL(14,3),
  `raw_unit` LONGTEXT,
  `raw_rate` DECIMAL(14,2),
  `raw_payload` JSON,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `match_status` LONGTEXT NOT NULL DEFAULT ('unknown'),
  `match_confidence` DECIMAL(5,4),
  `quantity` DECIMAL(14,3),
  `unit` LONGTEXT,
  `unit_price` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `notes` LONGTEXT,
  `confirmed_product_code` LONGTEXT,
  `confirmed_product_name` LONGTEXT,
  `confirmed_sub_product_code` LONGTEXT,
  `confirmed_sub_product_name` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((line_no > 0)),
  UNIQUE (order_id, line_no),
  CHECK (((match_confidence IS NULL) OR ((match_confidence >= (0)) AND (match_confidence <= (1))))),
  CHECK ((match_status IN ('matched', 'ambiguous', 'unknown', 'manual'))),
  PRIMARY KEY (id),
  CHECK (((quantity IS NULL) OR (quantity > (0)))),
  CHECK ((unit_price >= (0)))
) ENGINE=InnoDB;

CREATE TABLE `incoming_production_orders` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `customer_id` VARCHAR(36) CHARACTER SET ascii,
  `customer_name_raw` LONGTEXT,
  `po_number` LONGTEXT,
  `po_date` DATE,
  `required_delivery_date` DATE,
  `status` LONGTEXT NOT NULL DEFAULT ('draft'),
  `revision_of` VARCHAR(36) CHARACTER SET ascii,
  `revision_no` INT NOT NULL DEFAULT 1,
  `extraction_status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `extraction_source` LONGTEXT NOT NULL DEFAULT ('manual'),
  `extraction_payload` JSON NOT NULL DEFAULT ('{}'),
  `currency` LONGTEXT NOT NULL DEFAULT ('INR'),
  `subtotal` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `tax_total` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `grand_total` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `notes` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `uploaded_by` VARCHAR(36) CHARACTER SET ascii,
  `uploaded_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `last_edited_by` VARCHAR(36) CHARACTER SET ascii,
  `last_edited_at` DATETIME(6),
  `edit_count` INT NOT NULL DEFAULT 0,
  `confirmed_by` VARCHAR(36) CHARACTER SET ascii,
  `confirmed_at` DATETIME(6),
  `confirmed_customer_name` LONGTEXT,
  `rejected_by` VARCHAR(36) CHARACTER SET ascii,
  `rejected_at` DATETIME(6),
  `rejection_reason` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `revision_source_id` VARCHAR(36) CHARACTER SET ascii,
  `baseline_revision_no` INT,
  `baseline_document_id` VARCHAR(36) CHARACTER SET ascii,
  `baseline_storage_path` LONGTEXT,
  `baseline_file_name` LONGTEXT,
  `baseline_size_bytes` BIGINT,
  `baseline_sha256` LONGTEXT,
  `baseline_verified_sha256` LONGTEXT,
  `baseline_captured_at` DATETIME(6),
  `sent_at` DATETIME(6),
  `sent_by` VARCHAR(36) CHARACTER SET ascii,
  `sales_order_id` VARCHAR(36) CHARACTER SET ascii,
  `sales_order_number` LONGTEXT,
  UNIQUE (id, branch_id),
  CHECK (((po_number IS NULL) OR (TRIM(po_number) <> ''))),
  CHECK (((revision_of IS NULL) OR (revision_of <> id))),
  CHECK ((((revision_of IS NULL) AND (revision_no = 1)) OR ((revision_of IS NOT NULL) AND (revision_no > 1)))),
  CHECK ((edit_count >= 0)),
  CHECK ((extraction_source IN ('text', 'ocr', 'manual'))),
  CHECK ((extraction_status IN ('pending', 'extracted', 'needs_review', 'failed', 'manual'))),
  CHECK ((grand_total >= (0))),
  PRIMARY KEY (id),
  CHECK ((revision_no >= 1)),
  CHECK ((status IN ('draft', 'sent', 'rejected'))),
  CHECK ((subtotal >= (0))),
  CHECK ((tax_total >= (0))),
  UNIQUE KEY `incoming_po_revision_uq` (`revision_of`, `revision_no`)
) ENGINE=InnoDB;

CREATE TABLE `inventory` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `product_name` LONGTEXT,
  `quantity` INT NOT NULL DEFAULT 0,
  `unit` LONGTEXT DEFAULT ('pcs'),
  `updated_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
  `plan_qty` INT NOT NULL DEFAULT 0,
  `actual_complete_qty` INT NOT NULL DEFAULT 0,
  UNIQUE (branch_id, product_id),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `inventory_logs` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `product_name` LONGTEXT,
  `change_type` VARCHAR(255) NOT NULL,
  `quantity_change` DECIMAL(65,30) NOT NULL,
  `previous_stock` DECIMAL(65,30),
  `new_stock` DECIMAL(65,30),
  `reference_id` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `notes` LONGTEXT,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii,
  `reference_type` LONGTEXT,
  `purchase_order_id` VARCHAR(36) CHARACTER SET ascii,
  `purchase_bill_id` VARCHAR(36) CHARACTER SET ascii,
  `purchase_order_item_id` VARCHAR(36) CHARACTER SET ascii,
  `purchase_line_received` INT,
  CHECK (change_type IN ('sale', 'production', 'manual', 'transfer', 'PRODUCTION_ADD', 'PRODUCTION_REDUCE', 'RETURN', 'ADJUSTMENT', 'QC_PASS', 'QC_REJECT', 'SALES_INVOICE', 'SALES_INVOICE_REVERSAL', 'PURCHASE_RECEIPT', 'PRODUCTION_CONSUMPTION', 'MATERIAL_ISSUE_REVERSAL', 'INVOICE_DEDUCTION', 'INVOICE_CANCELLATION', 'ZOHO_INVOICE_SALE', 'ZOHO_INVOICE_REVERSAL', 'DELIVERY_DEDUCTION', 'DELIVERY_REVERSAL', 'RETURN_ACCEPT', 'ALLOCATION_RELEASE')),
  purchase_receipt_id VARCHAR(36) CHARACTER SET ascii,
  UNIQUE KEY uq_inventory_logs_purchase_receipt (purchase_receipt_id),
  KEY inventory_material_history (branch_id,raw_material_id,created_at),
  PRIMARY KEY (id),
  `_uq_purchase_item_progress_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF(((purchase_order_item_id IS NOT NULL) AND (change_type = 'PURCHASE_RECEIPT')), RTRIM(`purchase_order_item_id`), NULL)) VIRTUAL,
  `_uq_purchase_item_progress_1` INT GENERATED ALWAYS AS (IF(((purchase_order_item_id IS NOT NULL) AND (change_type = 'PURCHASE_RECEIPT')), `purchase_line_received`, NULL)) VIRTUAL,
  UNIQUE KEY `uq_purchase_item_progress` (`_uq_purchase_item_progress_0`, `_uq_purchase_item_progress_1`)
) ENGINE=InnoDB;

CREATE TABLE `inventory_monthly` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `year` INT NOT NULL,
  `month` INT NOT NULL,
  `opening_stock` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `used_stock` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `closing_stock` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK (((month >= 1) AND (month <= 12))),
  PRIMARY KEY (id),
  UNIQUE KEY `uq_inventory_monthly` (`material_id`, `year`, `month`)
) ENGINE=InnoDB;

CREATE TABLE `invoice_line_items` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `processed_invoice_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `zoho_item_id` LONGTEXT,
  `item_name` LONGTEXT NOT NULL,
  `sku` LONGTEXT,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `quantity` INT NOT NULL,
  `rate` DECIMAL(15,2),
  `previous_stock` INT,
  `new_stock` INT,
  `status` LONGTEXT NOT NULL DEFAULT ('processed'),
  `error_message` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((status IN ('processed', 'skipped', 'error')))
) ENGINE=InnoDB;

CREATE TABLE `material_consumption` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `production_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity` DECIMAL(65,30) NOT NULL,
  `unit` LONGTEXT NOT NULL DEFAULT ('pcs'),
  `consumed_by` VARCHAR(36) CHARACTER SET ascii,
  `consumed_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `previous_stock` DECIMAL(65,30),
  `new_stock` DECIMAL(65,30),
  `reference_number` LONGTEXT,
  `cancelled_at` DATETIME(6),
  `cancelled_by` VARCHAR(36) CHARACTER SET ascii,
  `cancel_reason` LONGTEXT,
  PRIMARY KEY (id),
  CHECK ((quantity > (0)))
) ENGINE=InnoDB;

CREATE TABLE `material_transfers` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `source_branch_id` VARCHAR(36) CHARACTER SET ascii,
  `dest_branch_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `product_name` LONGTEXT,
  `quantity` INT NOT NULL DEFAULT 0,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `notes` LONGTEXT,
  `requested_by` VARCHAR(36) CHARACTER SET ascii,
  `completed_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii,
  `received_at` DATETIME(6),
  `received_by` VARCHAR(36) CHARACTER SET ascii,
  source_debited BOOLEAN NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'requested', 'in_transit', 'completed', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `monthly_targets` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `year` INT NOT NULL,
  `month` INT NOT NULL,
  `target_qty` INT NOT NULL DEFAULT 0,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `customer_requirement` INT NOT NULL DEFAULT 0,
  CHECK (((month >= 1) AND (month <= 12))),
  PRIMARY KEY (id),
  `_uq_monthly_targets_scope_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (COALESCE(RTRIM(branch_id), '00000000-0000-0000-0000-000000000000')) VIRTUAL,
  `_uq_monthly_targets_scope_2` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (COALESCE(RTRIM(sub_product_id), '00000000-0000-0000-0000-000000000000')) VIRTUAL,
  UNIQUE KEY `uq_monthly_targets_scope` (`_uq_monthly_targets_scope_0`, `product_id`, `_uq_monthly_targets_scope_2`, `year`, `month`)
) ENGINE=InnoDB;

CREATE TABLE `notifications` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `type` LONGTEXT NOT NULL,
  `title` LONGTEXT NOT NULL,
  `message` LONGTEXT,
  `reference_id` VARCHAR(36) CHARACTER SET ascii,
  `is_read` BOOLEAN NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `target_role` LONGTEXT,
  `priority` LONGTEXT NOT NULL DEFAULT ('INFO'),
  `module` LONGTEXT,
  PRIMARY KEY (id),
  CHECK ((priority IN ('INFO', 'WARNING', 'URGENT', 'SUCCESS')))
) ENGINE=InnoDB;

CREATE TABLE `payment_documents` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sale_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `document_url` LONGTEXT NOT NULL,
  `payment_reference` LONGTEXT NOT NULL,
  `payment_date` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `amount` DECIMAL(14,2) NOT NULL,
  `verification_status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `verified_by` VARCHAR(36) CHARACTER SET ascii,
  `verified_at` DATETIME(6),
  `verification_notes` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((amount > (0))),
  PRIMARY KEY (id),
  CHECK ((verification_status IN ('pending', 'verified', 'rejected')))
) ENGINE=InnoDB;

CREATE TABLE `process_tracking` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_from` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_to` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `process_stage` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `updated_by` VARCHAR(36) CHARACTER SET ascii,
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'in-progress', 'completed')))
) ENGINE=InnoDB;

CREATE TABLE `processed_invoices` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `invoice_id` VARCHAR(255) NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('success'),
  `error_message` LONGTEXT,
  `processed_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `invoice_number` LONGTEXT,
  `invoice_date` DATE,
  `total_amount` DECIMAL(15,2),
  `customer_name` LONGTEXT,
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `synced_by` VARCHAR(36) CHARACTER SET ascii,
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (invoice_id),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `product_materials` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity` DECIMAL(65,30) NOT NULL DEFAULT 1,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE (product_id, raw_material_id)
) ENGINE=InnoDB;

CREATE TABLE `production_alert_deliveries` (
  `user_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `report_day` DATE NOT NULL,
  `recipient` VARCHAR(255) NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `attempts` INT NOT NULL DEFAULT 0,
  `due_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `error_code` LONGTEXT,
  PRIMARY KEY (user_id, report_day, recipient),
  CHECK ((status IN ('pending', 'sending', 'sent', 'failed', 'skipped')))
) ENGINE=InnoDB;

CREATE TABLE `production_alert_settings` (
  `user_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT 0,
  `recipients` JSON NOT NULL DEFAULT ('[]'),
  `check_at` TIME(6) NOT NULL DEFAULT '18:00:00',
  `configured_on` DATE NOT NULL DEFAULT (DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)),
  PRIMARY KEY (user_id)
) ENGINE=InnoDB;

CREATE TABLE `production_entries` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `entry_date` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `target_qty` INT NOT NULL DEFAULT 0,
  `completed_qty` INT NOT NULL DEFAULT 0,
  `manpower` INT,
  `notes` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `delay_reason` LONGTEXT,
  `locked` BOOLEAN NOT NULL DEFAULT 0,
  `status` LONGTEXT DEFAULT ('pending'),
  `quality_check_id` VARCHAR(36) CHARACTER SET ascii,
  `stock_updated_at` DATETIME(6),
  PRIMARY KEY (id),
  UNIQUE (product_id, entry_date),
  CHECK ((status IN ('pending', 'in_progress', 'completed', 'qc_pending', 'qc_passed', 'qc_rejected', 'in_stock')))
) ENGINE=InnoDB;

CREATE TABLE `production_orders` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `quantity` INT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `notes` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `actual_qty` INT,
  `material_status` LONGTEXT NOT NULL DEFAULT ('not_issued'),
  `production_status` LONGTEXT NOT NULL DEFAULT ('planned'),
  `production_started_at` DATETIME(6),
  CHECK ((material_status IN ('not_issued', 'partially_issued', 'fully_issued', 'blocked'))),
  PRIMARY KEY (id),
  CHECK ((production_status IN ('planned', 'in_production', 'completed', 'cancelled'))),
  CHECK ((quantity > 0)),
  CHECK ((status IN ('pending', 'in_progress', 'material_issued', 'completed', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `production_updates` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `entry_date` DATE NOT NULL,
  `update_time` TIME(6) NOT NULL,
  `quantity` INT NOT NULL,
  `notes` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((quantity > 0)),
  UNIQUE KEY `idx_production_updates_unique` (`product_id`, `entry_date`, `update_time`)
) ENGINE=InnoDB;

CREATE TABLE `products` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `name` VARCHAR(255) NOT NULL,
  `unit` LONGTEXT NOT NULL DEFAULT ('pcs'),
  `product_name` LONGTEXT,
  `sub_product` LONGTEXT,
  `product_code` LONGTEXT,
  `code` LONGTEXT,
  `active` BOOLEAN NOT NULL DEFAULT 1,
  `materials` JSON NOT NULL DEFAULT ('[]'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `monthly_target` INT,
  `sku` VARCHAR(255),
  `zoho_item_id` LONGTEXT,
  `zoho_sync_enabled` BOOLEAN NOT NULL DEFAULT 0,
  `zoho_last_synced_at` DATETIME(6),
  `zoho_stock_source` BOOLEAN NOT NULL DEFAULT 0,
  `zoho_stock_on_hand` INT,
  PRIMARY KEY (id),
  UNIQUE KEY `products_branch_name_uq` (`branch_id`, `name`),
  UNIQUE KEY `idx_products_sku` (`sku`)
) ENGINE=InnoDB;

CREATE TABLE `profiles` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `display_name` LONGTEXT,
  `avatar_url` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `purchase_bills` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `bill_number` VARCHAR(255) NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `purchase_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `supplier_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii,
  `goods_receipt_id` VARCHAR(36) CHARACTER SET ascii,
  `supplier_invoice_number` VARCHAR(255) NOT NULL,
  `supplier_invoice_date` DATE NOT NULL,
  `invoice_amount` DECIMAL(14,2) NOT NULL,
  `tax_percent` DECIMAL(5,2) DEFAULT 0,
  `total_amount` DECIMAL(14,2) NOT NULL,
  `due_date` DATE,
  `payment_reference` LONGTEXT,
  `payment_notes` LONGTEXT,
  `invoice_document_url` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('draft'),
  `notes` LONGTEXT,
  `invoiced_qty` INT,
  `quantity_mismatch` BOOLEAN DEFAULT 0,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `finalized_by` VARCHAR(36) CHARACTER SET ascii,
  `finalized_at` DATETIME(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `voided_at` DATETIME(6),
  `voided_by` VARCHAR(36) CHARACTER SET ascii,
  CHECK ((invoice_amount >= (0))),
  CHECK ((invoiced_qty > 0)),
  PRIMARY KEY (id),
  CHECK ((status IN ('draft', 'finalized', 'paid'))),
  CHECK (((tax_percent >= (0)) AND (tax_percent <= (100)))),
  CHECK ((total_amount >= (0))),
  UNIQUE KEY `idx_purchase_bills_number` (`bill_number`),
  `_idx_purchase_bills_supplier_invoice_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF((voided_at IS NULL), RTRIM(`supplier_id`), NULL)) VIRTUAL,
  `_idx_purchase_bills_supplier_invoice_1` VARCHAR(255) GENERATED ALWAYS AS (IF((voided_at IS NULL), `supplier_invoice_number`, NULL)) VIRTUAL,
  UNIQUE KEY `idx_purchase_bills_supplier_invoice` (`_idx_purchase_bills_supplier_invoice_0`, `_idx_purchase_bills_supplier_invoice_1`),
  `_uq_purchase_bills_order_level_po_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF((raw_material_id IS NULL), RTRIM(`purchase_order_id`), NULL)) VIRTUAL,
  UNIQUE KEY `uq_purchase_bills_order_level_po` (`_uq_purchase_bills_order_level_po_0`)
) ENGINE=InnoDB;

CREATE TABLE `purchase_order_items` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `purchase_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity` INT NOT NULL,
  `unit` LONGTEXT NOT NULL DEFAULT ('pcs'),
  `stock_posted_at` DATETIME(6),
  `stock_posted_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `received_qty` INT NOT NULL DEFAULT 0,
  `purchase_request_id` VARCHAR(36) CHARACTER SET ascii,
  CHECK (((received_qty >= 0) AND (received_qty <= quantity))),
  UNIQUE (purchase_order_id, raw_material_id),
  PRIMARY KEY (id),
  CHECK ((quantity > 0))
) ENGINE=InnoDB;

CREATE TABLE `purchase_orders` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `po_number` VARCHAR(255) NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `supplier_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `purchase_request_id` VARCHAR(36) CHARACTER SET ascii,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii,
  `quantity` INT,
  `unit` LONGTEXT DEFAULT ('kg'),
  `unit_price` DECIMAL(12,2) DEFAULT 0,
  `tax_percent` DECIMAL(5,2) DEFAULT 0,
  `total_amount` DECIMAL(14,2) DEFAULT 0,
  `expected_delivery_date` DATE,
  `notes` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('draft'),
  `received_qty` INT NOT NULL DEFAULT 0,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `proforma_invoice_number` LONGTEXT,
  `proforma_invoice_date` DATE,
  `proforma_invoice_url` LONGTEXT,
  `proforma_uploaded_by` VARCHAR(36) CHARACTER SET ascii,
  `proforma_uploaded_at` DATETIME(6),
  `payment_status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `payment_submitted_by` VARCHAR(36) CHARACTER SET ascii,
  `payment_submitted_at` DATETIME(6),
  `payment_approved_by` VARCHAR(36) CHARACTER SET ascii,
  `payment_approved_at` DATETIME(6),
  `payment_rejection_reason` LONGTEXT,
  `payment_amount` DECIMAL(14,2),
  `payment_date` DATE,
  `payment_method` LONGTEXT,
  `payment_reference` LONGTEXT,
  `payment_recorded_by` VARCHAR(36) CHARACTER SET ascii,
  `payment_recorded_at` DATETIME(6),
  `payment_notes` LONGTEXT,
  `stock_posted_at` DATETIME(6),
  `stock_posted_by` VARCHAR(36) CHARACTER SET ascii,
  UNIQUE KEY purchase_order_branch (id,branch_id),
  CHECK (received_qty>=0 AND (quantity IS NULL OR received_qty<=quantity)),
  CHECK ((payment_method IN ('bank_transfer', 'cheque', 'cash', 'upi', 'rtgs', 'neft', 'other'))),
  CHECK ((payment_status IN ('pending', 'submitted', 'approved', 'rejected', 'completed'))),
  PRIMARY KEY (id),
  UNIQUE (po_number),
  CHECK ((quantity > 0)),
  CHECK ((status IN ('draft', 'ordered', 'sent', 'proforma_uploaded', 'confirmed', 'partially_received', 'fully_received', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `purchase_requests` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `quantity` INT NOT NULL,
  `unit` LONGTEXT NOT NULL DEFAULT ('pcs'),
  `week_start` DATE NOT NULL,
  `week_end` DATE NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `priority` LONGTEXT DEFAULT ('normal'),
  `notes` LONGTEXT,
  `requested_by` VARCHAR(36) CHARACTER SET ascii,
  `approved_by` VARCHAR(36) CHARACTER SET ascii,
  `approved_at` DATETIME(6),
  `purchased_at` DATETIME(6),
  `received_at` DATETIME(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `received_qty` INT NOT NULL DEFAULT 0,
  `committed_qty` BIGINT NOT NULL DEFAULT 0,
  supplier_id VARCHAR(36) CHARACTER SET ascii,
  CHECK (received_qty>=0 AND committed_qty>=0 AND received_qty+committed_qty<=quantity),
  KEY purchase_demand (branch_id,raw_material_id,product_id,week_start,week_end),
  PRIMARY KEY (id),
  CHECK ((priority IN ('low', 'normal', 'high', 'urgent'))),
  CHECK ((quantity > 0)),
  CHECK ((status IN ('pending', 'approved', 'purchased', 'received', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `quality_checks` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `production_entry_id` VARCHAR(36) CHARACTER SET ascii,
  `total_produced` INT NOT NULL DEFAULT 0,
  `passed_qty` INT NOT NULL DEFAULT 0,
  `rejected_qty` INT NOT NULL DEFAULT 0,
  `delivered_qty` INT NOT NULL DEFAULT 0,
  `rejection_reason` LONGTEXT,
  `quality_notes` LONGTEXT,
  `checked_by` VARCHAR(36) CHARACTER SET ascii,
  `checked_at` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `photo_before` JSON,
  `photo_after` JSON,
  `photo_rejection` JSON DEFAULT ('[]'),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `raw_inventory` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity` DECIMAL(65,30) NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (branch_id, raw_material_id),
  PRIMARY KEY (id),
  CHECK ((quantity >= 0))
) ENGINE=InnoDB;

CREATE TABLE `raw_material_receipts` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `purchase_request_id` VARCHAR(36) CHARACTER SET ascii,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity_received` INT NOT NULL,
  `received_by` VARCHAR(36) CHARACTER SET ascii,
  `notes` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `purchase_order_id` VARCHAR(36) CHARACTER SET ascii,
  `status` VARCHAR(32) NOT NULL DEFAULT 'confirmed',
  `receipt_number` VARCHAR(255),
  purchase_bill_id VARCHAR(36) CHARACTER SET ascii,
  purchase_order_item_id VARCHAR(36) CHARACTER SET ascii,
  stock_posted_at DATETIME(6),
  stock_posted_by VARCHAR(36) CHARACTER SET ascii,
  KEY receipt_order_status (purchase_order_id,status),
  PRIMARY KEY (id),
  CHECK ((quantity_received > 0)),
  CHECK ((status IN ('draft', 'confirmed', 'cancelled'))),
  UNIQUE KEY `idx_raw_material_receipts_number` (`receipt_number`)
) ENGINE=InnoDB;

CREATE TABLE `raw_material_stock` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity` DECIMAL(65,30) NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK (quantity>=0),
  PRIMARY KEY (id),
  UNIQUE (raw_material_id, branch_id)
) ENGINE=InnoDB;

CREATE TABLE `raw_materials` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `name` LONGTEXT NOT NULL,
  `unit` LONGTEXT NOT NULL DEFAULT ('pcs'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `rejected_stock` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `finished_goods_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `production_order_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `batch_number` LONGTEXT,
  `quantity` INT NOT NULL,
  `rejection_reason` LONGTEXT,
  `rework_qty` INT NOT NULL DEFAULT 0,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `manager_decision` LONGTEXT,
  `manager_notes` LONGTEXT,
  `reviewed_by` VARCHAR(36) CHARACTER SET ascii,
  `reviewed_at` DATETIME(6),
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'reviewed', 'disposed')))
) ENGINE=InnoDB;

CREATE TABLE `rework_orders` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `finished_goods_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `production_order_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `original_qty` INT NOT NULL,
  `rework_qty` INT NOT NULL,
  `rework_reason` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `completed_finished_goods_id` VARCHAR(36) CHARACTER SET ascii,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `completed_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `completed_at` DATETIME(6),
  `rework_cycle` INT NOT NULL DEFAULT 1,
  `parent_rework_id` VARCHAR(36) CHARACTER SET ascii,
  PRIMARY KEY (id),
  CHECK ((rework_qty > 0)),
  CHECK ((status IN ('pending', 'in_progress', 'completed', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `sales_entries` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity` INT NOT NULL,
  `sale_date` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `reference_no` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `reversed_at` DATETIME(6),
  `reversed_by` VARCHAR(36) CHARACTER SET ascii,
  `status` LONGTEXT NOT NULL DEFAULT ('confirmed'),
  `zoho_invoice_id` LONGTEXT,
  `zoho_sync_status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `zoho_synced_at` DATETIME(6),
  `zoho_sync_error` LONGTEXT,
  `workflow_type` LONGTEXT NOT NULL DEFAULT ('legacy'),
  PRIMARY KEY (id),
  CHECK ((quantity > 0)),
  CHECK ((workflow_type IN ('legacy', 'delivery_based'))),
  CHECK ((zoho_sync_status IN ('pending', 'synced', 'failed')))
) ENGINE=InnoDB;

CREATE TABLE `smtp_config` (
  `user_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `smtp_email` LONGTEXT NOT NULL,
  `smtp_password` LONGTEXT NOT NULL,
  `smtp_host` LONGTEXT NOT NULL DEFAULT ('smtp.gmail.com'),
  `smtp_port` INT NOT NULL DEFAULT 587,
  `smtp_secure` BOOLEAN NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (user_id)
) ENGINE=InnoDB;

CREATE TABLE `status_updates` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `message` LONGTEXT NOT NULL,
  `update_type` LONGTEXT NOT NULL DEFAULT ('info'),
  `user_id` VARCHAR(36) CHARACTER SET ascii,
  `user_name` LONGTEXT,
  `created_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((update_type IN ('info', 'warning', 'success', 'error', 'transfer', 'process_complete')))
) ENGINE=InnoDB;

CREATE TABLE `stock_allocations` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `sale_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `finished_goods_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `allocated_qty` INT NOT NULL,
  `delivered_qty` INT NOT NULL DEFAULT 0,
  `released_qty` INT NOT NULL DEFAULT 0,
  `status` VARCHAR(255) NOT NULL DEFAULT 'active',
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((allocated_qty > 0)),
  CHECK ((delivered_qty >= 0)),
  PRIMARY KEY (id),
  CHECK ((allocated_qty >= (delivered_qty + released_qty))),
  CHECK ((released_qty >= 0)),
  CHECK ((status IN ('active', 'partially_delivered', 'fully_delivered', 'released', 'cancelled'))),
  `_idx_stock_allocations_sale_fg_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF((status = 'active'), RTRIM(`sale_id`), NULL)) VIRTUAL,
  `_idx_stock_allocations_sale_fg_1` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (IF((status = 'active'), RTRIM(`finished_goods_id`), NULL)) VIRTUAL,
  UNIQUE KEY `idx_stock_allocations_sale_fg` (`_idx_stock_allocations_sale_fg_0`, `_idx_stock_allocations_sale_fg_1`)
) ENGINE=InnoDB;

CREATE TABLE `stock_entries` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `accessory_id` VARCHAR(36) CHARACTER SET ascii,
  `entry_date` DATE NOT NULL DEFAULT (CURRENT_DATE),
  `plan_qty` INT NOT NULL DEFAULT 0,
  `actual_complete_qty` INT NOT NULL DEFAULT 0,
  `stock_qty` INT NOT NULL DEFAULT 0,
  `category` LONGTEXT NOT NULL DEFAULT ('product'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((category IN ('product', 'accessory'))),
  PRIMARY KEY (id),
  UNIQUE KEY `idx_stock_entries_product_date` (`branch_id`, `entry_date`, `product_id`),
  UNIQUE KEY `idx_stock_entries_accessory_date` (`branch_id`, `entry_date`, `accessory_id`)
) ENGINE=InnoDB;

CREATE TABLE `stock_movements` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `movement_id` VARCHAR(255) NOT NULL,
  `event_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `dispatch_id` VARCHAR(36) CHARACTER SET ascii,
  `sale_id` VARCHAR(36) CHARACTER SET ascii,
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `finished_goods_id` VARCHAR(36) CHARACTER SET ascii,
  `movement_type` LONGTEXT NOT NULL,
  `quantity_change` INT NOT NULL,
  `previous_stock` INT,
  `new_stock` INT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE (movement_id),
  CHECK ((movement_type IN ('DELIVERY_DEDUCTION', 'RETURN_ACCEPT', 'DELIVERY_REVERSAL', 'ALLOCATION_RELEASE'))),
  CHECK (((movement_type NOT IN ('DELIVERY_DEDUCTION', 'RETURN_ACCEPT', 'DELIVERY_REVERSAL')) OR ((previous_stock IS NOT NULL) AND (new_stock IS NOT NULL)))),
  PRIMARY KEY (id),
  UNIQUE KEY `idx_stock_movements_event_fg` (`event_id`, `finished_goods_id`)
) ENGINE=InnoDB;

CREATE TABLE `stock_override_requests` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `action_type` LONGTEXT NOT NULL,
  `product_id` VARCHAR(36) CHARACTER SET ascii,
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `requested_quantity` INT NOT NULL,
  `current_stock` INT NOT NULL,
  `params` JSON,
  `requested_by` VARCHAR(36) CHARACTER SET ascii,
  `approved_by` VARCHAR(36) CHARACTER SET ascii,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `reason` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `reviewed_at` DATETIME(6),
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'approved', 'rejected', 'cancelled')))
) ENGINE=InnoDB;

CREATE TABLE `sub_product_materials` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `raw_material_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `quantity` DECIMAL(65,30) NOT NULL DEFAULT 1,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE (sub_product_id, raw_material_id)
) ENGINE=InnoDB;

CREATE TABLE `sub_products` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `name` LONGTEXT NOT NULL,
  `code` LONGTEXT,
  `materials` JSON NOT NULL DEFAULT ('[]'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `suppliers` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `name` LONGTEXT NOT NULL,
  `contact_person` LONGTEXT,
  `phone` LONGTEXT,
  `email` LONGTEXT,
  `address` LONGTEXT,
  `gst_number` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `notes` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((status IN ('active', 'inactive')))
) ENGINE=InnoDB;

CREATE TABLE `system_maintenance` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `operation` LONGTEXT NOT NULL,
  `operation_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `owner_user_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `fencing_token` BIGINT NOT NULL AUTO_INCREMENT UNIQUE,
  `status` LONGTEXT NOT NULL,
  `started_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `heartbeat_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `expires_at` DATETIME(6) NOT NULL,
  `database_reset_complete` BOOLEAN NOT NULL DEFAULT 0,
  `database_reset_at` DATETIME(6),
  `storage_manifest` JSON NOT NULL DEFAULT ('[]'),
  `failed_paths` JSON NOT NULL DEFAULT ('[]'),
  `accepted_by` VARCHAR(36) CHARACTER SET ascii,
  `accepted_at` DATETIME(6),
  `details` JSON NOT NULL DEFAULT ('{}'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `reset_xact_id` LONGTEXT,
  UNIQUE (operation_id),
  PRIMARY KEY (id),
  CHECK ((status IN ('running', 'storage_pending', 'storage_failed', 'completed', 'failed', 'released')))
) ENGINE=InnoDB;

CREATE TABLE `user_branch_selection` (
  `user_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `selected_branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (user_id)
) ENGINE=InnoDB;

CREATE TABLE `users` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `name` LONGTEXT,
  `role` LONGTEXT NOT NULL DEFAULT ('user'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `email` LONGTEXT,
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  CHECK (email IS NULL OR CHAR_LENGTH(TRIM(email)) <= 255),
  _normalized_email VARCHAR(255) GENERATED ALWAYS AS (NULLIF(LOWER(TRIM(email)),'')) VIRTUAL,
  UNIQUE KEY users_normalized_email_unique (_normalized_email),
  PRIMARY KEY (id),
  CHECK ((role IN ('manager', 'user', 'purchase', 'quality', 'accounts')))
) ENGINE=InnoDB;

CREATE TABLE `weekly_targets` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `product_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sub_product_id` VARCHAR(36) CHARACTER SET ascii,
  `year` INT NOT NULL,
  `week_number` INT NOT NULL,
  `week_start` DATE NOT NULL,
  `week_end` DATE NOT NULL,
  `target_qty` INT NOT NULL DEFAULT 0,
  `notes` LONGTEXT,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `month` INT NOT NULL,
  CHECK (((month >= 1) AND (month <= 12))),
  PRIMARY KEY (id),
  CHECK (((week_number >= 1) AND (week_number <= 53))),
  `_uq_weekly_targets_scope_0` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (COALESCE(RTRIM(branch_id), '00000000-0000-0000-0000-000000000000')) VIRTUAL,
  `_uq_weekly_targets_scope_2` VARCHAR(36) CHARACTER SET ascii GENERATED ALWAYS AS (COALESCE(RTRIM(sub_product_id), '00000000-0000-0000-0000-000000000000')) VIRTUAL,
  UNIQUE KEY `uq_weekly_targets_scope` (`_uq_weekly_targets_scope_0`, `product_id`, `_uq_weekly_targets_scope_2`, `year`, `month`, `week_number`)
) ENGINE=InnoDB;

CREATE TABLE `whatsapp_config` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `provider` LONGTEXT NOT NULL DEFAULT ('twilio'),
  `api_key` LONGTEXT NOT NULL,
  `api_secret` LONGTEXT,
  `phone_number_id` LONGTEXT NOT NULL,
  `business_account_id` LONGTEXT,
  `webhook_url` LONGTEXT,
  `is_active` BOOLEAN DEFAULT 1,
  `created_by` VARCHAR(36) CHARACTER SET ascii,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  PRIMARY KEY (id),
  CHECK ((provider IN ('twilio', 'meta', '360dialog', 'wati')))
) ENGINE=InnoDB;

CREATE TABLE `whatsapp_contacts` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `user_id` VARCHAR(36) CHARACTER SET ascii,
  `phone_number` LONGTEXT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `role` LONGTEXT NOT NULL,
  `is_active` BOOLEAN DEFAULT 1,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  PRIMARY KEY (id),
  CHECK ((role IN ('purchase', 'quality', 'manager', 'production', 'all')))
) ENGINE=InnoDB;

CREATE TABLE `whatsapp_logs` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `queue_id` VARCHAR(36) CHARACTER SET ascii,
  `recipient_phone` LONGTEXT NOT NULL,
  `recipient_name` LONGTEXT,
  `message_type` LONGTEXT NOT NULL,
  `message_content` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL,
  `external_id` LONGTEXT,
  `error_message` LONGTEXT,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `whatsapp_queue` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `recipient_phone` LONGTEXT NOT NULL,
  `recipient_name` LONGTEXT,
  `message_type` LONGTEXT NOT NULL,
  `message_content` LONGTEXT NOT NULL,
  `template_name` LONGTEXT,
  `template_params` JSON,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `error_message` LONGTEXT,
  `external_id` LONGTEXT,
  `attempts` INT DEFAULT 0,
  `max_attempts` INT DEFAULT 3,
  `scheduled_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
  `sent_at` DATETIME(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `reference_id` VARCHAR(36) CHARACTER SET ascii,
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'sending', 'sent', 'delivered', 'read', 'failed')))
) ENGINE=InnoDB;

CREATE TABLE `zoho_config` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `org_name` LONGTEXT,
  `organization_id` LONGTEXT,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `last_sync_at` DATETIME(6),
  `last_reconciliation_at` DATETIME(6),
  `total_invoices_synced` INT NOT NULL DEFAULT 0,
  `total_errors` INT NOT NULL DEFAULT 0,
  `config` JSON DEFAULT ('{}'),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `client_id` LONGTEXT,
  `client_secret` LONGTEXT,
  `refresh_token` LONGTEXT,
  `access_token` LONGTEXT,
  `access_token_expires_at` DATETIME(6),
  `redirect_uri` LONGTEXT,
  `zoho_domain` LONGTEXT NOT NULL DEFAULT ('com'),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE `zoho_sync_log` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `sync_type` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('success'),
  `invoices_processed` INT NOT NULL DEFAULT 0,
  `invoices_skipped` INT NOT NULL DEFAULT 0,
  `stock_updates` INT NOT NULL DEFAULT 0,
  `errors` JSON DEFAULT ('[]'),
  `details` JSON DEFAULT ('{}'),
  `branch_id` VARCHAR(36) CHARACTER SET ascii,
  `triggered_by` VARCHAR(36) CHARACTER SET ascii,
  `started_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `completed_at` DATETIME(6),
  `duration_ms` INT,
  PRIMARY KEY (id),
  CHECK ((status IN ('success', 'partial', 'error'))),
  CHECK ((sync_type IN ('invoice_sync', 'reconciliation', 'manual', 'webhook')))
) ENGINE=InnoDB;

CREATE TABLE `zoho_sync_queue` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `branch_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `sale_id` VARCHAR(36) CHARACTER SET ascii NOT NULL,
  `invoice_number` LONGTEXT,
  `customer_name` LONGTEXT,
  `product_name` LONGTEXT,
  `quantity` INT NOT NULL,
  `unit_price` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `tax_rate` DECIMAL(5,2) NOT NULL DEFAULT 0,
  `total_amount` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `zoho_invoice_id` LONGTEXT,
  `zoho_invoice_number` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `attempt_count` INT NOT NULL DEFAULT 0,
  `last_attempt_at` DATETIME(6),
  `last_error` LONGTEXT,
  `synced_at` DATETIME(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE (sale_id),
  CHECK ((status IN ('pending', 'syncing', 'synced', 'failed')))
) ENGINE=InnoDB;

CREATE TABLE `zoho_webhook_log` (
  `id` VARCHAR(36) CHARACTER SET ascii NOT NULL DEFAULT (UUID()),
  `zoho_invoice_id` VARCHAR(255) NOT NULL,
  `zoho_invoice_number` LONGTEXT,
  `event_type` LONGTEXT NOT NULL DEFAULT ('invoice.created'),
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `products_processed` INT NOT NULL DEFAULT 0,
  `total_quantity_deducted` INT NOT NULL DEFAULT 0,
  `error_message` LONGTEXT,
  `retry_count` INT NOT NULL DEFAULT 0,
  `invoice_date` LONGTEXT,
  `customer_name` LONGTEXT,
  `invoice_total` DECIMAL(12,2) DEFAULT 0,
  `raw_payload` JSON,
  `processed_at` DATETIME(6),
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK ((status IN ('pending', 'processing', 'synced', 'failed', 'needs_attention', 'reversed', 'reversal_failed'))),
  UNIQUE KEY `idx_zoho_webhook_log_invoice_id` (`zoho_invoice_id`)
) ENGINE=InnoDB;

ALTER TABLE `accessories` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `accessory_inventory` ADD FOREIGN KEY (accessory_id) REFERENCES accessories(id) ON DELETE CASCADE;

ALTER TABLE `accessory_inventory` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `activity_logs` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `activity_logs` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `activity_logs` ADD FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `approved_stock` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `approved_stock` ADD FOREIGN KEY (finished_goods_id) REFERENCES finished_goods(id) ON DELETE CASCADE;

ALTER TABLE `approved_stock` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `bigfox_sales_order_audit_events` ADD FOREIGN KEY (actor_id) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_audit_events` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_audit_events` ADD FOREIGN KEY (sales_order_id, branch_id) REFERENCES bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_documents` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `bigfox_sales_order_documents` ADD FOREIGN KEY (sales_order_id, branch_id) REFERENCES bigfox_sales_orders(id, branch_id) ON DELETE CASCADE;

ALTER TABLE `bigfox_sales_order_documents` ADD FOREIGN KEY (uploaded_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoice_documents` ADD FOREIGN KEY (sales_order_id, branch_id) REFERENCES bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoice_documents` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoice_documents` ADD FOREIGN KEY (invoice_id) REFERENCES bigfox_sales_order_invoices(id) ON DELETE CASCADE;

ALTER TABLE `bigfox_sales_order_invoice_documents` ADD FOREIGN KEY (uploaded_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoice_links` ADD FOREIGN KEY (sales_order_line_id, branch_id) REFERENCES bigfox_sales_order_lines(id, branch_id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoice_links` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `bigfox_sales_order_invoice_links` ADD FOREIGN KEY (cancelled_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoice_links` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoice_links` ADD FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoice_links` ADD FOREIGN KEY (order_root_id) REFERENCES bigfox_sales_orders(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoice_links` ADD FOREIGN KEY (sales_entry_id) REFERENCES sales_entries(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoice_links` ADD FOREIGN KEY (sales_order_id, branch_id) REFERENCES bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoice_receipts` ADD FOREIGN KEY (sales_order_id, branch_id) REFERENCES bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoice_receipts` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoice_receipts` ADD FOREIGN KEY (confirmed_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoice_receipts` ADD FOREIGN KEY (document_id) REFERENCES bigfox_sales_order_invoice_documents(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoice_receipts` ADD FOREIGN KEY (invoice_id) REFERENCES bigfox_sales_order_invoices(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoices` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoices` ADD FOREIGN KEY (cancelled_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoices` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoices` ADD FOREIGN KEY (invoice_link_id) REFERENCES bigfox_sales_order_invoice_links(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoices` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_invoices` ADD FOREIGN KEY (sales_order_id, branch_id) REFERENCES bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoices` ADD FOREIGN KEY (sales_order_line_id, branch_id) REFERENCES bigfox_sales_order_lines(id, branch_id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_invoices` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_lines` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `bigfox_sales_order_lines` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_lines` ADD FOREIGN KEY (sales_order_id, branch_id) REFERENCES bigfox_sales_orders(id, branch_id) ON DELETE CASCADE;

ALTER TABLE `bigfox_sales_order_lines` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_stock_movements` ADD FOREIGN KEY (sales_order_id, branch_id) REFERENCES bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_stock_movements` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_stock_movements` ADD FOREIGN KEY (confirmed_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_stock_movements` ADD FOREIGN KEY (inventory_id) REFERENCES inventory(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_order_stock_movements` ADD FOREIGN KEY (invoice_id) REFERENCES bigfox_sales_order_invoices(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_stock_movements` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_order_stock_movements` ADD FOREIGN KEY (receipt_id) REFERENCES bigfox_sales_order_invoice_receipts(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (cancellation_requested_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (cancelled_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (confirmed_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (incoming_order_id) REFERENCES incoming_production_orders(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (revision_of) REFERENCES bigfox_sales_orders(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (root_order_id) REFERENCES bigfox_sales_orders(id) ON DELETE RESTRICT;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (sent_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_sales_orders` ADD FOREIGN KEY (superseded_by) REFERENCES bigfox_sales_orders(id) ON DELETE SET NULL;

ALTER TABLE `bigfox_workflow_settings` ADD FOREIGN KEY (updated_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `cancellation_events` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `cancellation_events` ADD FOREIGN KEY (sale_id) REFERENCES sales_entries(id) ON DELETE CASCADE;

ALTER TABLE `customer_fulfillments` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `customer_fulfillments` ADD FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;

ALTER TABLE `customer_fulfillments` ADD FOREIGN KEY (finished_goods_id) REFERENCES finished_goods(id) ON DELETE SET NULL;

ALTER TABLE `customer_fulfillments` ADD FOREIGN KEY (fulfilled_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `customer_fulfillments` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `customer_fulfillments` ADD FOREIGN KEY (requirement_id) REFERENCES customer_requirements(id) ON DELETE CASCADE;

ALTER TABLE `customer_fulfillments` ADD FOREIGN KEY (sale_id) REFERENCES sales_entries(id) ON DELETE SET NULL;

ALTER TABLE `customer_requirements` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `customer_requirements` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `customer_requirements` ADD FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;

ALTER TABLE `customer_requirements` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `customer_requirements` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `customers` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `daily_inventory_snapshot` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `daily_inventory_snapshot` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `delivery_verification_events` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `delivery_verification_events` ADD FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE CASCADE;

ALTER TABLE `delivery_verification_events` ADD FOREIGN KEY (sale_id) REFERENCES sales_entries(id) ON DELETE CASCADE;

ALTER TABLE `dispatches` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `dispatches` ADD FOREIGN KEY (cancelled_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `dispatches` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `dispatches` ADD FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;

ALTER TABLE `dispatches` ADD FOREIGN KEY (discrepancy_authorized_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `dispatches` ADD FOREIGN KEY (finished_goods_id) REFERENCES finished_goods(id) ON DELETE SET NULL;

ALTER TABLE `dispatches` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `dispatches` ADD FOREIGN KEY (sale_id) REFERENCES sales_entries(id) ON DELETE CASCADE;

ALTER TABLE `edit_overrides` ADD FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE `edit_overrides` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `edit_overrides` ADD FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE `finished_goods` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `finished_goods` ADD FOREIGN KEY (produced_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `finished_goods` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `finished_goods` ADD FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE CASCADE;

ALTER TABLE `finished_goods` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_order_audit` ADD FOREIGN KEY (order_id) REFERENCES incoming_production_orders(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_order_audit` ADD FOREIGN KEY (actor_id) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_order_audit` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT;

ALTER TABLE `incoming_production_order_documents` ADD FOREIGN KEY (order_id, branch_id) REFERENCES incoming_production_orders(id, branch_id) ON DELETE CASCADE;

ALTER TABLE `incoming_production_order_documents` ADD FOREIGN KEY (superseded_by_document_id) REFERENCES incoming_production_order_documents(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_order_documents` ADD FOREIGN KEY (uploaded_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_order_documents` ADD FOREIGN KEY (verified_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_order_items` ADD FOREIGN KEY (order_id, branch_id) REFERENCES incoming_production_orders(id, branch_id) ON DELETE CASCADE;

ALTER TABLE `incoming_production_order_items` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_order_items` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (confirmed_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (last_edited_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (rejected_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (revision_of) REFERENCES incoming_production_orders(id) ON DELETE RESTRICT;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (revision_source_id) REFERENCES incoming_production_orders(id) ON DELETE RESTRICT;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (sales_order_id) REFERENCES bigfox_sales_orders(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (sent_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `incoming_production_orders` ADD FOREIGN KEY (uploaded_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `inventory` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `inventory` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `inventory` ADD FOREIGN KEY (updated_by) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `inventory_logs` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL;

ALTER TABLE `inventory_logs` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `inventory_logs` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `inventory_logs` ADD FOREIGN KEY (purchase_bill_id) REFERENCES purchase_bills(id) ON DELETE SET NULL;

ALTER TABLE `inventory_logs` ADD FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE SET NULL;

ALTER TABLE `inventory_logs` ADD FOREIGN KEY (purchase_order_item_id) REFERENCES purchase_order_items(id) ON DELETE SET NULL;

ALTER TABLE `inventory_logs` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id);

ALTER TABLE `invoice_line_items` ADD FOREIGN KEY (processed_invoice_id) REFERENCES processed_invoices(id) ON DELETE CASCADE;

ALTER TABLE `invoice_line_items` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `material_consumption` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `material_consumption` ADD FOREIGN KEY (cancelled_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `material_consumption` ADD FOREIGN KEY (consumed_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `material_consumption` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `material_consumption` ADD FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE CASCADE;

ALTER TABLE `material_consumption` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE;

ALTER TABLE `material_consumption` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `material_transfers` ADD FOREIGN KEY (completed_by) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `material_transfers` ADD FOREIGN KEY (dest_branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `material_transfers` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `material_transfers` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE SET NULL;

ALTER TABLE `material_transfers` ADD FOREIGN KEY (received_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE `material_transfers` ADD FOREIGN KEY (requested_by) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `material_transfers` ADD FOREIGN KEY (source_branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `monthly_targets` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `monthly_targets` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `monthly_targets` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE CASCADE;

ALTER TABLE `notifications` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `payment_documents` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `payment_documents` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `payment_documents` ADD FOREIGN KEY (sale_id) REFERENCES sales_entries(id) ON DELETE CASCADE;

ALTER TABLE `payment_documents` ADD FOREIGN KEY (verified_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `process_tracking` ADD FOREIGN KEY (branch_from) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `process_tracking` ADD FOREIGN KEY (branch_to) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `process_tracking` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `process_tracking` ADD FOREIGN KEY (updated_by) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `processed_invoices` ADD FOREIGN KEY (branch_id) REFERENCES branches(id);

ALTER TABLE `product_materials` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `product_materials` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE;

ALTER TABLE `production_alert_deliveries` ADD FOREIGN KEY (user_id) REFERENCES production_alert_settings(user_id) ON DELETE CASCADE;

ALTER TABLE `production_alert_settings` ADD FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `production_entries` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `production_entries` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `production_entries` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `production_entries` ADD FOREIGN KEY (quality_check_id) REFERENCES quality_checks(id) ON DELETE SET NULL;

ALTER TABLE `production_orders` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `production_orders` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `production_orders` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `production_orders` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `production_updates` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `production_updates` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `production_updates` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `products` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `profiles` ADD FOREIGN KEY (id) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `purchase_bills` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `purchase_bills` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_bills` ADD FOREIGN KEY (finalized_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_bills` ADD FOREIGN KEY (goods_receipt_id) REFERENCES raw_material_receipts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_bills` ADD FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE RESTRICT;

ALTER TABLE `purchase_bills` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE RESTRICT;

ALTER TABLE `purchase_bills` ADD FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT;

ALTER TABLE `purchase_bills` ADD FOREIGN KEY (voided_by) REFERENCES app_accounts(id);

ALTER TABLE `purchase_order_items` ADD FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE;

ALTER TABLE `purchase_order_items` ADD FOREIGN KEY (purchase_request_id) REFERENCES purchase_requests(id) ON DELETE RESTRICT;

ALTER TABLE `purchase_order_items` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE RESTRICT;

ALTER TABLE `purchase_order_items` ADD FOREIGN KEY (stock_posted_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (payment_approved_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (payment_recorded_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (payment_submitted_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (proforma_uploaded_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (purchase_request_id) REFERENCES purchase_requests(id) ON DELETE RESTRICT;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE RESTRICT;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (stock_posted_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_orders` ADD FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT;

ALTER TABLE `purchase_requests` ADD FOREIGN KEY (approved_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `purchase_requests` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `purchase_requests` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `purchase_requests` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE;

ALTER TABLE `purchase_requests` ADD FOREIGN KEY (requested_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `quality_checks` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `quality_checks` ADD FOREIGN KEY (checked_by) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `quality_checks` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `quality_checks` ADD FOREIGN KEY (production_entry_id) REFERENCES production_entries(id) ON DELETE SET NULL;

ALTER TABLE `raw_inventory` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `raw_inventory` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE;

ALTER TABLE `raw_material_receipts` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `raw_material_receipts` ADD FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE SET NULL;

ALTER TABLE `raw_material_receipts` ADD FOREIGN KEY (purchase_request_id) REFERENCES purchase_requests(id) ON DELETE CASCADE;

ALTER TABLE `raw_material_receipts` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE;

ALTER TABLE `raw_material_receipts` ADD FOREIGN KEY (received_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `raw_material_stock` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `raw_material_stock` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE;

ALTER TABLE `rejected_stock` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `rejected_stock` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `rejected_stock` ADD FOREIGN KEY (finished_goods_id) REFERENCES finished_goods(id) ON DELETE CASCADE;

ALTER TABLE `rejected_stock` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `rejected_stock` ADD FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE SET NULL;

ALTER TABLE `rejected_stock` ADD FOREIGN KEY (reviewed_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `rejected_stock` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (completed_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (completed_finished_goods_id) REFERENCES finished_goods(id) ON DELETE SET NULL;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (finished_goods_id) REFERENCES finished_goods(id) ON DELETE CASCADE;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (parent_rework_id) REFERENCES rework_orders(id) ON DELETE SET NULL;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE CASCADE;

ALTER TABLE `rework_orders` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE SET NULL;

ALTER TABLE `sales_entries` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `sales_entries` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `sales_entries` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `sales_entries` ADD FOREIGN KEY (reversed_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE `smtp_config` ADD FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `status_updates` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `status_updates` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `status_updates` ADD FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `stock_allocations` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `stock_allocations` ADD FOREIGN KEY (finished_goods_id) REFERENCES finished_goods(id) ON DELETE CASCADE;

ALTER TABLE `stock_allocations` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `stock_allocations` ADD FOREIGN KEY (sale_id) REFERENCES sales_entries(id) ON DELETE CASCADE;

ALTER TABLE `stock_entries` ADD FOREIGN KEY (accessory_id) REFERENCES accessories(id) ON DELETE SET NULL;

ALTER TABLE `stock_entries` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `stock_entries` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `stock_movements` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `stock_movements` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `stock_movements` ADD FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE SET NULL;

ALTER TABLE `stock_movements` ADD FOREIGN KEY (event_id) REFERENCES delivery_verification_events(id) ON DELETE CASCADE;

ALTER TABLE `stock_movements` ADD FOREIGN KEY (finished_goods_id) REFERENCES finished_goods(id) ON DELETE SET NULL;

ALTER TABLE `stock_movements` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `stock_movements` ADD FOREIGN KEY (sale_id) REFERENCES sales_entries(id) ON DELETE CASCADE;

ALTER TABLE `stock_override_requests` ADD FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE `stock_override_requests` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL;

ALTER TABLE `stock_override_requests` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

ALTER TABLE `stock_override_requests` ADD FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE `sub_product_materials` ADD FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE;

ALTER TABLE `sub_product_materials` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE CASCADE;

ALTER TABLE `sub_products` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `system_maintenance` ADD FOREIGN KEY (accepted_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE `system_maintenance` ADD FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE `user_branch_selection` ADD FOREIGN KEY (selected_branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `user_branch_selection` ADD FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE `users` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL;

ALTER TABLE `users` ADD FOREIGN KEY (id) REFERENCES app_accounts(id) ON DELETE CASCADE;

ALTER TABLE `weekly_targets` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `weekly_targets` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `weekly_targets` ADD FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;

ALTER TABLE `weekly_targets` ADD FOREIGN KEY (sub_product_id) REFERENCES sub_products(id) ON DELETE CASCADE;

ALTER TABLE `whatsapp_config` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL;

ALTER TABLE `whatsapp_config` ADD FOREIGN KEY (created_by) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `whatsapp_contacts` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL;

ALTER TABLE `whatsapp_contacts` ADD FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE SET NULL;

ALTER TABLE `whatsapp_logs` ADD FOREIGN KEY (queue_id) REFERENCES whatsapp_queue(id) ON DELETE SET NULL;

ALTER TABLE `whatsapp_queue` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL;

ALTER TABLE `zoho_sync_log` ADD FOREIGN KEY (branch_id) REFERENCES branches(id);

ALTER TABLE `zoho_sync_queue` ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE;

ALTER TABLE `zoho_sync_queue` ADD FOREIGN KEY (sale_id) REFERENCES sales_entries(id) ON DELETE CASCADE;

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

CREATE VIEW `customer_requirements_view` AS  SELECT cr.id,
    cr.branch_id,
    cr.customer_id,
    cr.product_id,
    cr.sub_product_id,
    cr.required_qty,
    cr.requirement_month,
    cr.requirement_year,
    cr.status,
    cr.fulfilled_qty,
    cr.remaining_qty,
    cr.production_required,
    cr.approved_stock_snapshot,
    cr.created_by,
    cr.created_at,
    cr.updated_at,
    c.name AS customer_name,
    c.contact_person AS customer_contact,
    c.phone AS customer_phone,
    c.gst_number AS customer_gst,
    p.name AS product_name,
    p.unit AS product_unit,
    p.code AS product_code,
    sp.name AS sub_product_name,
    u.name AS created_by_name,
    ( SELECT COALESCE(sum(approved_stock.quantity), 0) 
           FROM approved_stock
          WHERE approved_stock.product_id = cr.product_id AND approved_stock.branch_id = cr.branch_id) AS current_approved_stock,
    ( SELECT COALESCE(sum(finished_goods.quantity), 0) 
           FROM finished_goods
          WHERE finished_goods.product_id = cr.product_id AND finished_goods.branch_id = cr.branch_id AND finished_goods.qa_status = 'passed') AS produced_approved_qty,
        CASE
            WHEN (cr.status NOT IN ('fulfilled', 'cancelled')) AND (cr.requirement_year < EXTRACT(year FROM now()) OR cr.requirement_year = EXTRACT(year FROM now()) AND cr.requirement_month < EXTRACT(month FROM now())) THEN true
            ELSE false
        END AS is_overdue
   FROM customer_requirements cr
     LEFT JOIN customers c ON c.id = cr.customer_id
     LEFT JOIN products p ON p.id = cr.product_id
     LEFT JOIN sub_products sp ON sp.id = cr.sub_product_id
     LEFT JOIN users u ON u.id = cr.created_by;

CREATE VIEW `purchase_bills_view` AS  SELECT pb.id,
    pb.bill_number,
    pb.branch_id,
    pb.purchase_order_id,
    pb.supplier_id,
    pb.raw_material_id,
    pb.goods_receipt_id,
    pb.supplier_invoice_number,
    pb.supplier_invoice_date,
    pb.invoice_amount,
    pb.tax_percent,
    pb.total_amount,
    pb.due_date,
    pb.payment_reference,
    pb.payment_notes,
    pb.invoice_document_url,
    pb.status,
    pb.notes,
    pb.invoiced_qty,
    pb.quantity_mismatch,
    pb.created_by,
    pb.finalized_by,
    pb.finalized_at,
    pb.created_at,
    pb.updated_at,
    po.po_number,
    po.status AS po_status,
    po.quantity AS po_quantity,
    po.received_qty AS po_received_qty,
    s.name AS supplier_name,
    s.contact_person AS supplier_contact,
    rm.name AS material_name,
    rm.unit AS material_unit,
    gr.receipt_number,
    gr.quantity_received AS receipt_qty,
    gr.created_at AS receipt_date
   FROM purchase_bills pb
     JOIN purchase_orders po ON po.id = pb.purchase_order_id
     JOIN suppliers s ON s.id = pb.supplier_id
     LEFT JOIN raw_materials rm ON rm.id = pb.raw_material_id
     LEFT JOIN raw_material_receipts gr ON gr.id = pb.goods_receipt_id;

CREATE VIEW `customer_fulfillments_view` AS  SELECT cf.id,
    cf.branch_id,
    cf.requirement_id,
    cf.customer_id,
    cf.product_id,
    cf.fulfilled_qty,
    cf.batch_number,
    cf.finished_goods_id,
    cf.sale_id,
    cf.invoice_number,
    cf.status,
    cf.fulfilled_by,
    cf.fulfilled_at,
    cf.created_at,
    cf.updated_at,
    c.name AS customer_name,
    c.gst_number AS customer_gst,
    p.name AS product_name,
    p.unit AS product_unit,
    p.code AS product_code,
    cr.required_qty AS requirement_qty,
    cr.requirement_month,
    cr.requirement_year,
    cr.status AS requirement_status,
    u.name AS fulfilled_by_name,
    se.created_at AS invoice_created_at,
    se.status AS invoice_status
   FROM customer_fulfillments cf
     LEFT JOIN customers c ON c.id = cf.customer_id
     LEFT JOIN products p ON p.id = cf.product_id
     LEFT JOIN customer_requirements cr ON cr.id = cf.requirement_id
     LEFT JOIN users u ON u.id = cf.fulfilled_by
     LEFT JOIN sales_entries se ON se.id = cf.sale_id;

CREATE VIEW `customer_fulfillment_summary` AS  SELECT cr.id AS requirement_id,
    cr.branch_id,
    cr.customer_id,
    c.name AS customer_name,
    cr.product_id,
    p.name AS product_name,
    p.unit AS product_unit,
    cr.required_qty,
    cr.production_required,
    cr.fulfilled_qty,
    cr.remaining_qty,
    cr.status,
    cr.is_overdue,
    ( SELECT COALESCE(sum(cf.fulfilled_qty), 0) 
           FROM customer_fulfillments cf
          WHERE cf.requirement_id = cr.id AND cf.status = 'confirmed') AS confirmed_fulfilled,
    ( SELECT COALESCE(sum(cf.fulfilled_qty), 0) 
           FROM customer_fulfillments cf
          WHERE cf.requirement_id = cr.id AND cf.status = 'pending') AS pending_fulfilled
   FROM customer_requirements_view cr
     LEFT JOIN customers c ON c.id = cr.customer_id
     LEFT JOIN products p ON p.id = cr.product_id;

CREATE VIEW `purchase_order_summary` AS  SELECT po.id,
    po.po_number,
    po.branch_id,
    po.supplier_id,
    po.purchase_request_id,
    po.raw_material_id,
    po.quantity AS ordered_qty,
    po.unit,
    po.unit_price,
    po.tax_percent,
    po.total_amount,
    po.expected_delivery_date,
    po.notes,
    po.status,
    po.received_qty,
    po.quantity - po.received_qty AS remaining_qty,
    po.created_by,
    po.created_at,
    po.updated_at,
    s.name AS supplier_name,
    s.contact_person AS supplier_contact,
    s.phone AS supplier_phone,
    rm.name AS raw_material_name,
    pr.status AS request_status
   FROM purchase_orders po
     JOIN suppliers s ON po.supplier_id = s.id
     LEFT JOIN raw_materials rm ON po.raw_material_id = rm.id
     LEFT JOIN purchase_requests pr ON po.purchase_request_id = pr.id
  ORDER BY po.created_at DESC;

CREATE VIEW `raw_material_stock_summary` AS  SELECT rms.branch_id, rm.id AS raw_material_id,
    rm.name AS raw_material_name,
    rm.unit,
    COALESCE(rms.quantity, 0) AS current_stock,
    COALESCE(( SELECT sum(il.quantity_change) AS sum
           FROM inventory_logs il
          WHERE il.branch_id=rms.branch_id AND il.raw_material_id = rm.id AND il.change_type = 'PURCHASE_RECEIPT'), 0) AS total_purchased,
    COALESCE(( SELECT abs(sum(il.quantity_change)) AS abs
           FROM inventory_logs il
          WHERE il.branch_id=rms.branch_id AND il.raw_material_id = rm.id AND (il.change_type IN ('production', 'PRODUCTION_CONSUMPTION'))), 0) AS total_consumed,
    COALESCE(rms.quantity, 0) AS available_stock,
    ( SELECT max(il.created_at) AS max
           FROM inventory_logs il
          WHERE il.branch_id=rms.branch_id AND il.raw_material_id = rm.id AND il.change_type = 'PURCHASE_RECEIPT') AS last_receipt_date
   FROM raw_materials rm
     LEFT JOIN raw_material_stock rms ON rms.raw_material_id = rm.id;

CREATE VIEW `approved_stock_summary` AS  SELECT branch_id,
    product_id,
    sum(quantity) AS approved_qty
   FROM approved_stock
  GROUP BY branch_id, product_id;

CREATE VIEW `rejected_stock_view` AS  SELECT rs.id,
    rs.branch_id,
    rs.finished_goods_id,
    rs.production_order_id,
    rs.product_id,
    rs.sub_product_id,
    rs.batch_number,
    rs.quantity,
    rs.rejection_reason,
    rs.rework_qty,
    rs.status,
    rs.manager_decision,
    rs.manager_notes,
    rs.reviewed_by,
    rs.reviewed_at,
    rs.created_by,
    rs.created_at,
    p.name AS product_name,
    p.unit AS product_unit,
    sp.name AS sub_product_name,
    fg.qa_status AS original_qa_status,
    fg.notes AS original_notes,
    reviewer.email AS reviewed_by_email
   FROM rejected_stock rs
     JOIN products p ON p.id = rs.product_id
     LEFT JOIN sub_products sp ON sp.id = rs.sub_product_id
     LEFT JOIN finished_goods fg ON fg.id = rs.finished_goods_id
     LEFT JOIN app_accounts reviewer ON reviewer.id = rs.reviewed_by;

CREATE VIEW `invoice_summary` AS  SELECT branch_id,
    product_id,
    status,
    count(*) AS invoice_count,
    sum(quantity) AS total_qty
   FROM sales_entries
  GROUP BY branch_id, product_id, status;

CREATE VIEW `bigfox_sales_order_line_summary` AS  SELECT id AS line_id,
    sales_order_id,
    branch_id,
    product_id,
    sub_product_id,
    original_requested_qty,
    ordered_qty,
    COALESCE(( SELECT sum(i.invoiced_qty) AS sum
           FROM bigfox_sales_order_invoice_links i
          WHERE i.sales_order_line_id = l.id AND i.status = 'active'), 0) AS invoiced_qty,
    ordered_qty - COALESCE(( SELECT sum(i.invoiced_qty) AS sum
           FROM bigfox_sales_order_invoice_links i
          WHERE i.sales_order_line_id = l.id AND i.status = 'active'), 0) AS remaining_requirement_qty
   FROM bigfox_sales_order_lines l
  WHERE (EXISTS ( SELECT 1
           FROM bigfox_sales_orders o
          WHERE o.id = l.sales_order_id AND o.is_current = true AND o.status = 'confirmed'));

CREATE VIEW `rework_orders_view` AS  SELECT ro.id,
    ro.branch_id,
    ro.finished_goods_id,
    ro.production_order_id,
    ro.product_id,
    ro.sub_product_id,
    ro.original_qty,
    ro.rework_qty,
    ro.rework_reason,
    ro.status,
    ro.completed_finished_goods_id,
    ro.created_by,
    ro.completed_by,
    ro.created_at,
    ro.completed_at,
    ro.rework_cycle,
    ro.parent_rework_id,
    p.name AS product_name,
    p.unit AS product_unit,
    sp.name AS sub_product_name,
    po.quantity AS order_quantity,
    fg.qa_status AS original_qa_status,
    fg.batch_number AS original_batch_number,
    fg.notes AS original_notes,
    cfg.qa_status AS reworked_qa_status,
    cfg.batch_number AS reworked_batch_number,
    cfg.quantity AS reworked_quantity,
    creator.email AS created_by_email,
    completer.email AS completed_by_email
   FROM rework_orders ro
     JOIN products p ON p.id = ro.product_id
     LEFT JOIN sub_products sp ON sp.id = ro.sub_product_id
     JOIN production_orders po ON po.id = ro.production_order_id
     JOIN finished_goods fg ON fg.id = ro.finished_goods_id
     LEFT JOIN finished_goods cfg ON cfg.id = ro.completed_finished_goods_id
     LEFT JOIN app_accounts creator ON creator.id = ro.created_by
     LEFT JOIN app_accounts completer ON completer.id = ro.completed_by;

CREATE VIEW `workflow_stats_view` AS  SELECT branch_id,
    ( SELECT count(*) AS count
           FROM customer_requirements cr
          WHERE cr.branch_id = ws.branch_id AND (cr.status NOT IN ('fulfilled', 'cancelled'))) AS pending_requirements,
    ( SELECT COALESCE(sum(cr.production_required), 0) 
           FROM customer_requirements cr
          WHERE cr.branch_id = ws.branch_id AND (cr.status NOT IN ('fulfilled', 'cancelled'))) AS production_required,
    ( SELECT count(*) AS count
           FROM production_orders po
          WHERE po.branch_id = ws.branch_id AND po.production_status = 'in_production') AS production_in_progress,
    ( SELECT count(*) AS count
           FROM production_orders po
          WHERE po.branch_id = ws.branch_id AND po.production_status = 'planned' AND (po.material_status IN ('fully_issued', 'partially_issued'))) AS production_orders_ready,
    ( SELECT count(*) AS count
           FROM finished_goods fg
          WHERE fg.branch_id = ws.branch_id AND fg.qa_status = 'pending') AS qa_pending,
    ( SELECT COALESCE(sum(fg.quantity), 0) 
           FROM finished_goods fg
          WHERE fg.branch_id = ws.branch_id AND fg.qa_status = 'pending') AS qa_pending_qty,
    ( SELECT count(*) AS count
           FROM finished_goods fg
          WHERE fg.branch_id = ws.branch_id AND fg.qa_status = 'rejected') AS qa_rejected,
    ( SELECT COALESCE(sum(fg.quantity), 0) 
           FROM finished_goods fg
          WHERE fg.branch_id = ws.branch_id AND fg.qa_status = 'rejected') AS qa_rejected_qty,
    ( SELECT count(*) AS count
           FROM rework_orders ro
          WHERE ro.branch_id = ws.branch_id AND (ro.status IN ('pending', 'in_progress'))) AS rework_pending,
    ( SELECT COALESCE(sum(ro.rework_qty), 0) 
           FROM rework_orders ro
          WHERE ro.branch_id = ws.branch_id AND (ro.status IN ('pending', 'in_progress'))) AS rework_pending_qty,
    ( SELECT COALESCE(sum(rs.quantity), 0) 
           FROM rejected_stock rs
          WHERE rs.branch_id = ws.branch_id AND rs.status = 'pending') AS rejected_stock_pending,
    ( SELECT count(*) AS count
           FROM finished_goods fg
             LEFT JOIN approved_stock a ON a.finished_goods_id = fg.id
          WHERE fg.branch_id = ws.branch_id AND fg.billable = true AND (COALESCE(fg.quantity, 0) - COALESCE(a.quantity, 0)) > 0) AS billing_ready_count,
    ( SELECT COALESCE(sum(COALESCE(fg.quantity, 0) - COALESCE(a.quantity, 0)), 0) 
           FROM finished_goods fg
             LEFT JOIN approved_stock a ON a.finished_goods_id = fg.id
          WHERE fg.branch_id = ws.branch_id AND fg.billable = true AND (COALESCE(fg.quantity, 0) - COALESCE(a.quantity, 0)) > 0) AS billing_ready_qty,
    ( SELECT count(*) AS count
           FROM sales_entries se
          WHERE se.branch_id = ws.branch_id AND se.status = 'draft') AS draft_invoices,
    ( SELECT count(*) AS count
           FROM sales_entries se
          WHERE se.branch_id = ws.branch_id AND se.status = 'confirmed') AS confirmed_invoices,
    ( SELECT count(*) AS count
           FROM sales_entries se
          WHERE se.branch_id = ws.branch_id AND se.status = 'cancelled') AS cancelled_invoices,
    ( SELECT count(*) AS count
           FROM finished_goods fg
          WHERE fg.branch_id = ws.branch_id AND fg.billable = false AND COALESCE(fg.quantity, 0) > 0) AS billing_blocked_count,
    0 AS pending_approvals,
    ( SELECT count(*) AS count
           FROM zoho_sync_queue zsq
          WHERE zsq.branch_id = ws.branch_id AND zsq.status = 'pending') AS zoho_pending,
    ( SELECT count(*) AS count
           FROM zoho_sync_queue zsq
          WHERE zsq.branch_id = ws.branch_id AND zsq.status = 'failed') AS zoho_failed,
    ( SELECT count(*) AS count
           FROM purchase_requests pr
          WHERE pr.branch_id = ws.branch_id AND pr.status = 'pending') AS pending_pr,
    ( SELECT count(*) AS count
           FROM purchase_orders po2
          WHERE po2.branch_id = ws.branch_id AND (po2.status IN ('draft', 'sent', 'confirmed'))) AS active_pos,
    ( SELECT count(*) AS count
           FROM purchase_orders po2
          WHERE po2.branch_id = ws.branch_id AND po2.status = 'partially_received') AS partially_received_pos
   FROM ( SELECT DISTINCT branches.id AS branch_id
           FROM branches
        UNION
         SELECT DISTINCT production_orders.branch_id
           FROM production_orders
        UNION
         SELECT DISTINCT finished_goods.branch_id
           FROM finished_goods
        UNION
         SELECT DISTINCT sales_entries.branch_id
           FROM sales_entries
        UNION
         SELECT DISTINCT customer_requirements.branch_id
           FROM customer_requirements) ws;

CREATE VIEW `outbound_invoices` AS  SELECT se.id,
    se.branch_id,
    se.product_id,
    se.quantity,
    se.sale_date,
    se.reference_no,
    se.status AS invoice_status,
    se.zoho_invoice_id,
    se.zoho_sync_status,
    se.zoho_synced_at,
    se.zoho_sync_error,
    se.created_by,
    se.created_at,
    p.name AS product_name,
    p.sku,
    p.zoho_item_id
   FROM sales_entries se
     JOIN products p ON p.id = se.product_id
  WHERE se.status = 'confirmed'
  ORDER BY se.created_at DESC;

CREATE VIEW `zoho_sync_queue_view` AS  SELECT sq.id,
    sq.branch_id,
    sq.sale_id,
    sq.invoice_number,
    sq.customer_name,
    sq.product_name,
    sq.quantity,
    sq.unit_price,
    sq.tax_rate,
    sq.total_amount,
    sq.zoho_invoice_id,
    sq.zoho_invoice_number,
    sq.status,
    sq.attempt_count,
    sq.last_attempt_at,
    sq.last_error,
    sq.synced_at,
    sq.created_at,
    sq.updated_at,
    se.sale_date,
    se.created_at AS invoice_created_at,
    p.name AS product_full_name,
    b.name AS branch_name
   FROM zoho_sync_queue sq
     JOIN sales_entries se ON se.id = sq.sale_id
     JOIN products p ON p.id = se.product_id
     JOIN branches b ON b.id = sq.branch_id;

CREATE TRIGGER IF NOT EXISTS queue_whatsapp_notification AFTER INSERT ON notifications
FOR EACH ROW
INSERT INTO whatsapp_queue (recipient_phone,recipient_name,message_type,message_content,reference_id,branch_id)
SELECT c.phone_number,MIN(c.name),NEW.type,CONCAT(NEW.title,CHAR(10),CHAR(10),COALESCE(NEW.message,'')),NEW.id,NEW.branch_id
FROM whatsapp_contacts c
WHERE @@foreign_key_checks=1 AND NEW.target_role IS NOT NULL AND c.is_active AND c.branch_id=NEW.branch_id
  AND c.role IN (NEW.target_role,'all')
  AND EXISTS (SELECT 1 FROM whatsapp_config w WHERE w.branch_id=NEW.branch_id AND w.is_active AND w.provider='meta')
GROUP BY c.phone_number;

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
