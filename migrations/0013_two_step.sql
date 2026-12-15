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

-- A finished sign-in confirms pending invitations (0005). With two-step on, a sign-in finishes at the second step, so
-- the confirmation and the Owner notice wait for it instead of following the first factor alone.
DROP TRIGGER confirm_invitations;
CREATE TRIGGER confirm_invitations AFTER INSERT ON session
WHEN NOT EXISTS (SELECT 1 FROM totp_factor WHERE user_id = NEW.userId AND confirmed_at IS NOT NULL)
BEGIN
  INSERT OR IGNORE INTO invitation_notice (site_slug,user_id)
    SELECT site_slug,user_id FROM membership WHERE user_id = NEW.userId AND role = 'employee'
      AND confirmed_at IS NULL AND invited_at > datetime('now','-7 days');
  UPDATE membership SET confirmed_at = datetime('now') WHERE user_id = NEW.userId AND role = 'employee'
    AND confirmed_at IS NULL AND invited_at > datetime('now','-7 days');
END;
CREATE TRIGGER confirm_invitations_second_step AFTER UPDATE OF second_factor_due ON session
WHEN OLD.second_factor_due IS NOT NULL AND NEW.second_factor_due IS NULL
BEGIN
  INSERT OR IGNORE INTO invitation_notice (site_slug,user_id)
    SELECT site_slug,user_id FROM membership WHERE user_id = NEW.userId AND role = 'employee'
      AND confirmed_at IS NULL AND invited_at > datetime('now','-7 days');
  UPDATE membership SET confirmed_at = datetime('now') WHERE user_id = NEW.userId AND role = 'employee'
    AND confirmed_at IS NULL AND invited_at > datetime('now','-7 days');
END;

-- At most one password per person.
CREATE UNIQUE INDEX account_user_credential ON account ("userId") WHERE "providerId" = 'credential';
