package main

import (
	"bytes"
	"path/filepath"
	"strings"
	"testing"
)

func TestConfigCLIRequiresExplicitManagedPathAndConsent(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if err := run([]string{"config", "list"}, &stdout, &stderr); err == nil || !strings.Contains(err.Error(), "explicit --config") {
		t.Fatalf("expected explicit path guard, got %v", err)
	}
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "sahayi", "models.json")
	args := []string{"config", "add", "--config", path, "--id", "work", "--name", "Work"}
	if err := run(args, &stdout, &stderr); err == nil || !strings.Contains(err.Error(), "explicit user confirmation") {
		t.Fatalf("unconfirmed profile write must fail, got %v", err)
	}
	args = append(args, "--yes")
	if err := run(args, &stdout, &stderr); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(stdout.String(), `"status": "saved"`) {
		t.Fatalf("unexpected CLI output: %s", stdout.String())
	}
	stdout.Reset()
	if err := run([]string{"config", "export", "--config", path}, &stdout, &stderr); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(stdout.String(), `"version": 1`) {
		t.Fatalf("unexpected export: %s", stdout.String())
	}
}

func TestMagpieMutationDoesNotLaunchWithoutConsent(t *testing.T) {
	var stdout, stderr bytes.Buffer
	err := run([]string{"magpie", "group", "--bin", "missing-must-not-run", "--id", "coding", "--models", "provider/model", "--routing", "order"}, &stdout, &stderr)
	if err == nil || !strings.Contains(err.Error(), "explicit user confirmation") {
		t.Fatalf("unconfirmed Magpie command must stop before process launch, got %v", err)
	}
}

func TestCCSwitchCLIRefusesUnapprovedKeys(t *testing.T) {
	var stdout, stderr bytes.Buffer
	args := []string{"ccswitch", "link", "--resource", "provider", "--app", "claude", "--name", "custom", "--endpoint", "https://api.example/v1", "--api-key-stdin"}
	if err := run(args, &stdout, &stderr); err == nil || !strings.Contains(err.Error(), "requires --include-api-key") {
		t.Fatalf("unapproved key input must fail, got %v", err)
	}
}
