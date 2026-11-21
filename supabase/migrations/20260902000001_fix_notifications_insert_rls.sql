-- Allow authenticated users to INSERT notifications (client-side inserts were silently blocked by RLS)
DROP POLICY IF EXISTS "Users can insert notifications for their branch" ON public.notifications;
CREATE POLICY "Users can insert notifications for their branch"
  ON public.notifications FOR INSERT TO authenticated
  WITH CHECK (true);
