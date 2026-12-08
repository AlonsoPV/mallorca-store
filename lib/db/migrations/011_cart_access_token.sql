-- Phase 2: capability secret for guest carts (UUID alone is not authorization).
ALTER TABLE carts ADD COLUMN IF NOT EXISTS access_token text;
UPDATE carts
SET access_token = md5(random()::text || id::text) || md5(clock_timestamp()::text || random()::text)
WHERE access_token IS NULL OR btrim(access_token) = '';
