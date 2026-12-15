-- Two-step verification with an authenticator app. The secret is encrypted with the auth secret, last_step keeps a
-- code from working twice, and failures lock the second step for 15 minutes after 5 wrong codes in a row.
CREATE TABLE totp_factor (
  user_id TEXT NOT NULL PRIMARY KEY REFERENCES "user" ("id") ON DELETE CASCADE,
  secret TEXT NOT NULL,
  confirmed_at INTEGER,
  last_step INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER
);

-- One-time recovery codes, kept only as keyed hashes. Using one deletes its row.
CREATE TABLE recovery_code (
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  digest TEXT NOT NULL,
  PRIMARY KEY (user_id, digest)
);

-- A session owes the second step when its person has two-step verification on, whatever created it. Until the step
-- is passed the Worker treats the session as signed out everywhere except the second-step check.
ALTER TABLE session ADD COLUMN second_factor_due INTEGER;
CREATE TRIGGER session_second_factor AFTER INSERT ON session
WHEN EXISTS (SELECT 1 FROM totp_factor WHERE user_id = NEW.userId AND confirmed_at IS NOT NULL)
BEGIN
  UPDATE session SET second_factor_due = 1 WHERE id = NEW.id;
END;
