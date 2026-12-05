-- One immutable receipt per charge. A negative post-charge balance aborts the transaction.
CREATE TABLE IF NOT EXISTS billing_receipts (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 balance_part INTEGER NOT NULL,
 balance_after INTEGER NOT NULL CONSTRAINT billing_sufficient_funds CHECK (balance_after >= 0)
);
CREATE TABLE IF NOT EXISTS billing_allocations (
 receipt_id TEXT NOT NULL,
 subscription_id TEXT NOT NULL,
 amount INTEGER NOT NULL,
 PRIMARY KEY (receipt_id, subscription_id)
);
CREATE TABLE IF NOT EXISTS gateway_claims (
 id TEXT PRIMARY KEY,
 owner TEXT NOT NULL,
 expires_at TEXT NOT NULL
);
