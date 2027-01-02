-- Apply only on an independently backed up, disposable reset schema.
-- A self-referencing NOT NULL root with ON DELETE RESTRICT cannot be deleted.
-- The reset transaction clears the link only immediately before deleting that root.
ALTER TABLE bigfox_sales_orders MODIFY root_order_id VARCHAR(36) CHARACTER SET ascii NULL;

DELIMITER //
CREATE TRIGGER bigfox_root_required_insert BEFORE INSERT ON bigfox_sales_orders
FOR EACH ROW
BEGIN
  IF NEW.root_order_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Sales order root required';
  END IF;
END//
CREATE TRIGGER bigfox_root_required_update BEFORE UPDATE ON bigfox_sales_orders
FOR EACH ROW
BEGIN
  IF NEW.root_order_id IS NULL AND NOT (
    OLD.root_order_id <=> OLD.id AND NEW.id = OLD.id
    AND COALESCE(IS_USED_LOCK(CONCAT('bigfox:', DATABASE())), 0) = CONNECTION_ID()
    AND EXISTS (
      SELECT 1 FROM system_maintenance
      WHERE operation='clear_all_data' AND status='running' AND expires_at>UTC_TIMESTAMP(6)
        AND BINARY reset_xact_id=BINARY CAST(CONNECTION_ID() AS CHAR)
    )
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Sales order root required';
  END IF;
END//
DELIMITER ;
