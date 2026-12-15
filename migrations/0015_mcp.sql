-- Connections: AI apps a Member allows to read, and optionally change, one Site's Content files through the MCP
-- gateway at /<slug>/mcp. Codes and tokens are kept only as keyed digests. Apps register themselves (RFC 7591) or are
-- known by a fetched metadata document; neither holds a secret.
CREATE TABLE mcp_client (
  client_id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('dcr', 'cimd')),
  client_name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE mcp_code (
  code_digest TEXT NOT NULL PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_host TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  site_slug TEXT NOT NULL REFERENCES site (slug) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'fr',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  grant_id TEXT
);

CREATE TABLE mcp_grant (
  id TEXT NOT NULL PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_host TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  site_slug TEXT NOT NULL REFERENCES site (slug) ON DELETE CASCADE,
  scopes TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX mcp_grant_member ON mcp_grant (user_id, site_slug);

CREATE TABLE mcp_token (
  token_digest TEXT NOT NULL PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES mcp_grant (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at INTEGER NOT NULL,
  rotated_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX mcp_token_grant ON mcp_token (grant_id);

-- Removing a membership, which retiring a Site also does, ends that Member's Connections there for good, so a later
-- invitation never revives them, and its codes not yet exchanged. Calls already check membership; this keeps
-- Account's list and the records honest.
CREATE TRIGGER mcp_membership_ends AFTER DELETE ON membership
BEGIN
  DELETE FROM mcp_code WHERE user_id = OLD.user_id AND site_slug = OLD.site_slug AND consumed_at IS NULL;
  UPDATE mcp_grant SET revoked_at = unixepoch() WHERE user_id = OLD.user_id AND site_slug = OLD.site_slug AND revoked_at IS NULL;
  UPDATE mcp_token SET revoked_at = unixepoch() WHERE revoked_at IS NULL
    AND grant_id IN (SELECT id FROM mcp_grant WHERE user_id = OLD.user_id AND site_slug = OLD.site_slug);
END;

-- The events that sign a person's other sessions out also end their Connections and their codes not yet exchanged: a
-- new address, two-step verification turned on, or a password replaced. Removing a password signs nobody out, so it
-- ends nothing here either.
CREATE TRIGGER mcp_email_change AFTER UPDATE OF email ON user
WHEN OLD.email IS NOT NEW.email
BEGIN
  DELETE FROM mcp_code WHERE user_id = NEW.id AND consumed_at IS NULL;
  UPDATE mcp_grant SET revoked_at = unixepoch() WHERE user_id = NEW.id AND revoked_at IS NULL;
  UPDATE mcp_token SET revoked_at = unixepoch() WHERE revoked_at IS NULL AND grant_id IN (SELECT id FROM mcp_grant WHERE user_id = NEW.id);
END;
CREATE TRIGGER mcp_two_step_on AFTER UPDATE OF confirmed_at ON totp_factor
WHEN OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL
BEGIN
  DELETE FROM mcp_code WHERE user_id = NEW.user_id AND consumed_at IS NULL;
  UPDATE mcp_grant SET revoked_at = unixepoch() WHERE user_id = NEW.user_id AND revoked_at IS NULL;
  UPDATE mcp_token SET revoked_at = unixepoch() WHERE revoked_at IS NULL AND grant_id IN (SELECT id FROM mcp_grant WHERE user_id = NEW.user_id);
END;
CREATE TRIGGER mcp_password_replaced AFTER UPDATE OF password ON account
WHEN NEW."providerId" = 'credential' AND OLD.password IS NOT NULL AND OLD.password IS NOT NEW.password
BEGIN
  DELETE FROM mcp_code WHERE user_id = NEW."userId" AND consumed_at IS NULL;
  UPDATE mcp_grant SET revoked_at = unixepoch() WHERE user_id = NEW."userId" AND revoked_at IS NULL;
  UPDATE mcp_token SET revoked_at = unixepoch() WHERE revoked_at IS NULL AND grant_id IN (SELECT id FROM mcp_grant WHERE user_id = NEW."userId");
END;

-- Which change came through a Connection, named by its app. Editor saves leave it empty.
ALTER TABLE edit_log ADD COLUMN source TEXT;
