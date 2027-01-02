CREATE TRIGGER IF NOT EXISTS queue_whatsapp_notification AFTER INSERT ON notifications
FOR EACH ROW
INSERT INTO whatsapp_queue (recipient_phone,recipient_name,message_type,message_content,reference_id,branch_id)
SELECT c.phone_number,MIN(c.name),NEW.type,CONCAT(NEW.title,CHAR(10),CHAR(10),COALESCE(NEW.message,'')),NEW.id,NEW.branch_id
FROM whatsapp_contacts c
WHERE @@foreign_key_checks=1 AND NEW.target_role IS NOT NULL AND c.is_active AND c.branch_id=NEW.branch_id
  AND c.role IN (NEW.target_role,'all')
  AND EXISTS (SELECT 1 FROM whatsapp_config w WHERE w.branch_id=NEW.branch_id AND w.is_active AND w.provider='meta')
GROUP BY c.phone_number;
