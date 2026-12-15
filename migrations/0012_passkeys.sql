-- Passkeys (WebAuthn credentials) belong to the person, not to a Site, so they work for every yesid.dev service.
-- Only the public key is kept: it cannot sign anyone in without the person's own device. Columns follow Better Auth's
-- passkey plugin (1.7.18). Deleting the user deletes its passkeys, and session_needs_site still refuses a session to
-- someone with no eligible membership, whatever the sign-in method.
CREATE TABLE passkey (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT CHECK ("name" IS NULL OR length("name") <= 64),
  "publicKey" TEXT NOT NULL,
  "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "credentialID" TEXT NOT NULL UNIQUE,
  "counter" INTEGER NOT NULL,
  "deviceType" TEXT NOT NULL,
  "backedUp" INTEGER NOT NULL,
  "transports" TEXT,
  "createdAt" DATE,
  "aaguid" TEXT
);
CREATE INDEX passkey_userId ON passkey ("userId");

-- At most 10 passkeys per person, whatever races the Worker's own check.
CREATE TRIGGER passkey_cap BEFORE INSERT ON passkey
WHEN (SELECT count(*) FROM passkey WHERE "userId" = NEW."userId") >= 10
BEGIN
  SELECT RAISE(ABORT, 'passkey_cap');
END;

-- Until when (Unix seconds) this session may change sign-in methods, after the person confirmed it is them.
ALTER TABLE session ADD COLUMN elevated_until INTEGER;
