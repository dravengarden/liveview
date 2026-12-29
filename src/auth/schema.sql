-- Sign-in state. SQLite dialect only, and nothing here or in sqlite.rs needs a
-- transaction that waits for application code, so Cloudflare D1 can run the same
-- statements. Times are Unix seconds. Secrets that a client presents are stored
-- as SHA-256 only.

CREATE TABLE IF NOT EXISTS sign_ins (
  id_hash TEXT PRIMARY KEY,
  state_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  return_to TEXT NOT NULL,
  app_challenge TEXT,
  app_state TEXT,
  -- Whose start it was: an address, and whether the browser had signed in before.
  client TEXT NOT NULL,
  known INTEGER NOT NULL,
  request_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  -- Set by "revoke all" on every sign-in there is, taken or not. What an approval
  -- creates asks for it, so a sign-in that was waiting for the issuer gives nothing.
  -- A mark on the row, not a time to compare with: one second can hold both.
  revoked_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS sign_ins_created ON sign_ins (created_at);

-- Browsers that signed in before. It keeps part of the allowance for them, and
-- proves nothing else.
CREATE TABLE IF NOT EXISTS known_browsers (
  marker_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS handoffs (
  code_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  subject TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  receipt_id TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
) STRICT;

-- One approval gives one session: request_id and receipt_id are unique, which is
-- also what makes a handoff usable once.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('browser', 'app')),
  request_id TEXT NOT NULL UNIQUE,
  receipt_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  idle_until INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
) STRICT;
