-- Add new roles to the app
-- This migration adds purchase, quality, and accounts roles

-- First, update the role type to include new values
-- Note: We need to drop and recreate any constraints that reference the role type

-- Add a check constraint to the users table if it exists
DO $$
BEGIN
  -- Check if the users table exists
  IF EXISTS (SELECT FROM pg_tables WHERE tablename = 'users') THEN
    -- Drop existing role check constraint if any
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    
    -- Add new role check constraint
    ALTER TABLE users ADD CONSTRAINT users_role_check 
      CHECK (role IN ('manager', 'user', 'purchase', 'quality', 'accounts'));
  END IF;
END $$;

-- Insert default permissions for new roles (if you have a permissions table)
-- This is a placeholder for future permission system
