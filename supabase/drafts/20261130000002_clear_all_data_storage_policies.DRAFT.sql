-- ============================================================================
-- STORAGE MAINTENANCE POLICIES (DRAFT, NOT APPLIED)
-- ============================================================================

-- is_maintenance_mode() must be SECURITY DEFINER and executable by policy roles.
-- These policies are examples and must be adapted to the actual bucket policies.

-- incoming-production-orders
DROP POLICY IF EXISTS incoming_po_storage_insert_maintenance ON storage.objects;
CREATE POLICY incoming_po_storage_insert_maintenance
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'incoming-production-orders'
    AND NOT public.is_maintenance_mode()
  );

-- bigfox-sales-orders
DROP POLICY IF EXISTS bfso_storage_insert_maintenance ON storage.objects;
CREATE POLICY bfso_storage_insert_maintenance
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'bigfox-sales-orders'
    AND NOT public.is_maintenance_mode()
  );

-- qc-photos
DROP POLICY IF EXISTS qc_photos_storage_insert_maintenance ON storage.objects;
CREATE POLICY qc_photos_storage_insert_maintenance
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'qc-photos'
    AND NOT public.is_maintenance_mode()
  );

-- accounts-documents
DROP POLICY IF EXISTS accounts_documents_storage_insert_maintenance ON storage.objects;
CREATE POLICY accounts_documents_storage_insert_maintenance
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'accounts-documents'
    AND NOT public.is_maintenance_mode()
  );

-- supplier-invoices
DROP POLICY IF EXISTS supplier_invoices_storage_insert_maintenance ON storage.objects;
CREATE POLICY supplier_invoices_storage_insert_maintenance
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'supplier-invoices'
    AND NOT public.is_maintenance_mode()
  );

-- proforma-invoices
DROP POLICY IF EXISTS proforma_invoices_storage_insert_maintenance ON storage.objects;
CREATE POLICY proforma_invoices_storage_insert_maintenance
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'proforma-invoices'
    AND NOT public.is_maintenance_mode()
  );

-- UPDATE policies
DROP POLICY IF EXISTS incoming_po_storage_update_maintenance ON storage.objects;
CREATE POLICY incoming_po_storage_update_maintenance
  ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'incoming-production-orders' AND NOT public.is_maintenance_mode())
  WITH CHECK (bucket_id = 'incoming-production-orders' AND NOT public.is_maintenance_mode());

-- DELETE policies
DROP POLICY IF EXISTS incoming_po_storage_delete_maintenance ON storage.objects;
CREATE POLICY incoming_po_storage_delete_maintenance
  ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'incoming-production-orders' AND NOT public.is_maintenance_mode());

-- UPDATE policies for all business buckets
DROP POLICY IF EXISTS bigfox_storage_update_maintenance ON storage.objects;
CREATE POLICY bigfox_storage_update_maintenance
  ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'bigfox-sales-orders' AND NOT public.is_maintenance_mode())
  WITH CHECK (bucket_id = 'bigfox-sales-orders' AND NOT public.is_maintenance_mode());

DROP POLICY IF EXISTS qc_photos_storage_update_maintenance ON storage.objects;
CREATE POLICY qc_photos_storage_update_maintenance
  ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'qc-photos' AND NOT public.is_maintenance_mode())
  WITH CHECK (bucket_id = 'qc-photos' AND NOT public.is_maintenance_mode());

DROP POLICY IF EXISTS accounts_documents_storage_update_maintenance ON storage.objects;
CREATE POLICY accounts_documents_storage_update_maintenance
  ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'accounts-documents' AND NOT public.is_maintenance_mode())
  WITH CHECK (bucket_id = 'accounts-documents' AND NOT public.is_maintenance_mode());

DROP POLICY IF EXISTS supplier_invoices_storage_update_maintenance ON storage.objects;
CREATE POLICY supplier_invoices_storage_update_maintenance
  ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'supplier-invoices' AND NOT public.is_maintenance_mode())
  WITH CHECK (bucket_id = 'supplier-invoices' AND NOT public.is_maintenance_mode());

DROP POLICY IF EXISTS proforma_invoices_storage_update_maintenance ON storage.objects;
CREATE POLICY proforma_invoices_storage_update_maintenance
  ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'proforma-invoices' AND NOT public.is_maintenance_mode())
  WITH CHECK (bucket_id = 'proforma-invoices' AND NOT public.is_maintenance_mode());

-- DELETE policies for all business buckets
DROP POLICY IF EXISTS bigfox_storage_delete_maintenance ON storage.objects;
CREATE POLICY bigfox_storage_delete_maintenance
  ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'bigfox-sales-orders' AND NOT public.is_maintenance_mode());

DROP POLICY IF EXISTS qc_photos_storage_delete_maintenance ON storage.objects;
CREATE POLICY qc_photos_storage_delete_maintenance
  ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'qc-photos' AND NOT public.is_maintenance_mode());

DROP POLICY IF EXISTS accounts_documents_storage_delete_maintenance ON storage.objects;
CREATE POLICY accounts_documents_storage_delete_maintenance
  ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'accounts-documents' AND NOT public.is_maintenance_mode());

DROP POLICY IF EXISTS supplier_invoices_storage_delete_maintenance ON storage.objects;
CREATE POLICY supplier_invoices_storage_delete_maintenance
  ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'supplier-invoices' AND NOT public.is_maintenance_mode());

DROP POLICY IF EXISTS proforma_invoices_storage_delete_maintenance ON storage.objects;
CREATE POLICY proforma_invoices_storage_delete_maintenance
  ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'proforma-invoices' AND NOT public.is_maintenance_mode());

-- Copy/move behavior depends on Supabase Storage implementation and must be tested.
-- Service-role cleanup is restricted to approved manifest paths outside policy scope.
