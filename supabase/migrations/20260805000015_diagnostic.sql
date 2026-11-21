-- Run these and share results:

-- 1. What are the sub-product IDs?
SELECT id, name, product_id FROM sub_products;

-- 2. What are the parent product IDs?
SELECT id, name FROM products;

-- 3. Which product_id has materials assigned?
SELECT 'product_materials' as source, product_id as parent_id, raw_material_id, quantity FROM product_materials
UNION ALL
SELECT 'sub_product_materials' as source, sub_product_id as parent_id, raw_material_id, quantity FROM sub_product_materials;
