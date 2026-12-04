-- Rollback for 011_cart_access_token.sql (Ops / staging only; not for prod without backup).
ALTER TABLE carts DROP COLUMN IF EXISTS access_token;
