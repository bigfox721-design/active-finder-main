-- Re-seed public.users from auth.users
-- This creates a public.users row for every auth user that doesn't have one yet
INSERT INTO public.users (id, name, role)
SELECT
  au.id,
  COALESCE(au.raw_user_meta_data->>'name', split_part(au.email, '@', 1)),
  'user'
FROM auth.users au
WHERE NOT EXISTS (SELECT 1 FROM public.users WHERE public.users.id = au.id)
ON CONFLICT (id) DO NOTHING;

-- Set karthikbigfox as manager
UPDATE public.users SET role = 'manager', name = 'Karthik'
WHERE id = (SELECT id FROM auth.users WHERE raw_user_meta_data->>'name' = 'karthikbigfox' OR email LIKE '%karthik%')
AND EXISTS (SELECT 1 FROM auth.users WHERE raw_user_meta_data->>'name' = 'karthikbigfox' OR email LIKE '%karthik%');

-- Verify
SELECT u.id, u.name, u.role, au.email 
FROM public.users u 
JOIN auth.users au ON au.id = u.id;
