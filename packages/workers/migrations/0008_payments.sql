-- P8：支付订单
CREATE TABLE IF NOT EXISTS payment_orders (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	provider TEXT NOT NULL, -- manual | nowpayments
	amount_micros INTEGER NOT NULL,
	currency TEXT NOT NULL DEFAULT 'CNY',
	status TEXT NOT NULL DEFAULT 'pending', -- pending | paid | expired | failed
	external_id TEXT,
	pay_url TEXT,
	plan_id TEXT,
	payload TEXT,
	paid_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON payment_orders(status);
CREATE INDEX IF NOT EXISTS idx_payment_orders_external ON payment_orders(external_id);
