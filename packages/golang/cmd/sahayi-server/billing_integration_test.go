package main

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

func TestPostgresConcurrentSettlement(t *testing.T) {
	dsn := os.Getenv("SAHAYI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("SAHAYI_TEST_DATABASE_URL is required")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	base, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	admin := stdlib.OpenDB(*base)
	defer admin.Close()
	schema := "sahayi_test_" + randomHex(8)
	if _, err := admin.ExecContext(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := admin.ExecContext(cleanup, "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	base.RuntimeParams["search_path"] = schema
	db := stdlib.OpenDB(*base)
	defer db.Close()
	for _, stmt := range []string{
		`CREATE TABLE users (id text PRIMARY KEY, role text, balance_micros bigint, updated_at text)`,
		`CREATE TABLE subscriptions (id text PRIMARY KEY, user_id text, expires_at text, remaining_quota_micros bigint, updated_at text)`,
		`CREATE TABLE usage_logs (id text PRIMARY KEY, user_id text, api_key_id text, model text, channel_id text, request_tokens bigint, response_tokens bigint, cost_micros bigint, request_duration_ms bigint, created_at text)`,
		`CREATE TABLE ledger_entries (id text PRIMARY KEY, user_id text, entry_type text, amount_micros bigint, balance_before_micros bigint, balance_after_micros bigint, reference_id text, notes text, created_at text)`,
		`INSERT INTO users VALUES ('owner','user',100,'')`,
		`INSERT INTO subscriptions VALUES ('sub','owner','2099-01-01T00:00:00.000Z',25,'')`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
		}
	}
	c := &center{db: db}
	settle := func(id string, cost int64) error {
		return c.settleGateway(ctx, "owner", nil, id, gatewayModel{name: "fixture", channel: "fixture"}, 10, 5, cost, 1)
	}
	results := make(chan error, 2)
	for range 2 {
		go func() { results <- settle("same-request", 50) }()
	}
	successes, duplicates := 0, 0
	for range 2 {
		switch err := <-results; {
		case err == nil:
			successes++
		case errors.Is(err, errDuplicateCharge):
			duplicates++
		default:
			t.Fatal(err)
		}
	}
	if successes != 1 || duplicates != 1 {
		t.Fatalf("successes %d, duplicates %d", successes, duplicates)
	}
	if err := settle("over-balance", 76); !errors.Is(err, errInsufficient) {
		t.Fatalf("expected insufficient balance, got %v", err)
	}
	assertSettlementValue(t, ctx, db, `SELECT balance_micros FROM users`, 75)
	assertSettlementValue(t, ctx, db, `SELECT remaining_quota_micros FROM subscriptions`, 0)
	assertSettlementValue(t, ctx, db, `SELECT COUNT(*) FROM usage_logs`, 1)
	assertSettlementValue(t, ctx, db, `SELECT COUNT(*) FROM ledger_entries`, 1)
}

func assertSettlementValue(t *testing.T, ctx context.Context, db *sql.DB, query string, want int64) {
	t.Helper()
	var got int64
	if err := db.QueryRowContext(ctx, query).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("%s: got %d, want %d", query, got, want)
	}
}
