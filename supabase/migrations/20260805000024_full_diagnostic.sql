-- COMPREHENSIVE CHECK - run ALL and share results

-- 1. All production entries with completed_qty > 0
SELECT pe.id, pe.product_id, pe.completed_qty, pe.branch_id, pe.entry_date
FROM production_entries pe WHERE pe.completed_qty > 0 ORDER BY pe.entry_date;

-- 2. All product_materials
SELECT pm.product_id, pm.raw_material_id, pm.quantity, rm.name
FROM product_materials pm JOIN raw_materials rm ON pm.raw_material_id = rm.id;

-- 3. All sub_product_materials  
SELECT spm.sub_product_id, spm.raw_material_id, spm.quantity, rm.name
FROM sub_product_materials spm JOIN raw_materials rm ON spm.raw_material_id = rm.id;

-- 4. All sub_products
SELECT sp.id, sp.name, sp.product_id FROM sub_products sp;

-- 5. All products
SELECT p.id, p.name FROM products p;

-- 6. All inventory_logs with raw materials
SELECT rm.name as material, il.quantity_change, il.previous_stock, il.new_stock, il.notes, il.created_at
FROM inventory_logs il JOIN raw_materials rm ON il.raw_material_id = rm.id
WHERE il.raw_material_id IS NOT NULL ORDER BY il.created_at ASC;

-- 7. Current stock
SELECT rm.name, rms.quantity FROM raw_material_stock rms JOIN raw_materials rm ON rms.raw_material_id = rm.id;

-- 8. How many production entries match EACH product_id?
SELECT product_id, COUNT(*) as entry_count, SUM(completed_qty) as total_completed
FROM production_entries WHERE completed_qty > 0 GROUP BY product_id;
