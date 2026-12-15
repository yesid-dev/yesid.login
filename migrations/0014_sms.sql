-- Optional +1 SMS codes, gated by the fail-closed SMS_SIGN_IN flag.
-- Phone numbers live only on user.phone_number; codes and budgets store keyed hashes.
ALTER TABLE user ADD COLUMN phone_number TEXT;
CREATE UNIQUE INDEX user_phone_number ON user(phone_number) WHERE phone_number IS NOT NULL;

CREATE TABLE sms_code (
  key TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  code_digest TEXT NOT NULL,
  phone_encrypted TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sms_code_expires_at ON sms_code(expires_at);

CREATE TABLE sms_budget (
  bucket TEXT NOT NULL,
  key TEXT NOT NULL,
  started_at INTEGER NOT NULL
);
CREATE INDEX sms_budget_bucket_key_time ON sms_budget(bucket, key, started_at);
