-- Run ALL these and share the results:

-- 1. Check trigger exists
SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.production_entries'::regclass AND NOT tgisinternal;

-- 2. Check production entries with completed_qty > 0
SELECT pe.id, pe.product_id, pe.completed_qty, pe.entry_date, pe.branch_id
FROM production_entries pe
WHERE pe.completed_qty > 0;

-- 3. Check sub-products
SELECT sp.id, sp.name, sp.product_id FROM sub_products sp;

-- 4. Check product materials
SELECT pm.product_id, pm.raw_material_id, pm.quantity, rm.name
FROM product_materials pm
JOIN raw_materials rm ON pm.raw_material_id = rm.id;

-- 5. Check sub-product materials
SELECT spm.sub_product_id, spm.raw_material_id, spm.quantity, rm.name
FROM sub_product_materials spm
JOIN raw_materials rm ON spm.raw_material_id = rm.id;

-- 6. Check inventory logs (any)
SELECT * FROM inventory_logs ORDER BY created_at DESC LIMIT 10;

-- 7. Manually test the trigger by updating one entry
UPDATE production_entries 
SET completed_qty = completed_qty 
WHERE id = (SELECT id FROM production_entries WHERE completed_qty > 0 LIMIT 1);
