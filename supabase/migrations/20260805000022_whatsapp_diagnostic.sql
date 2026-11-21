-- Run ALL these and share results:

-- 1. Check if any messages are in the queue
SELECT id, recipient_phone, message_content, status, error_message, attempts, created_at
FROM whatsapp_queue ORDER BY created_at DESC LIMIT 10;

-- 2. Check WhatsApp config
SELECT id, provider, phone_number_id, is_active FROM whatsapp_config;

-- 3. Check WhatsApp contacts
SELECT id, name, phone_number, role, is_active FROM whatsapp_contacts;

-- 4. Check WhatsApp logs
SELECT id, recipient_phone, message_type, status, error_message, external_id, created_at
FROM whatsapp_logs ORDER BY created_at DESC LIMIT 10;

-- 5. Check if phone numbers have correct format (should be like 919876543210)
SELECT phone_number, name, role FROM whatsapp_contacts;
