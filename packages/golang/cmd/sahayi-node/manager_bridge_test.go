package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	managerpkg "sahayiai/remote/manager"
)

func TestReadLocalPairingSecretRequires0600Hex(t *testing.T) {
	path := filepath.Join(t.TempDir(), "kettu.secret")
	if err := os.WriteFile(path, []byte("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil {
		t.Fatal(err)
	} else if info.Mode().Perm() != 0600 {
		t.Skip("filesystem does not expose 0600 permissions")
	}
	got, err := readLocalPairingSecret(path)
	if err != nil || len(got) != 64 {
		t.Fatalf("readLocalPairingSecret = %q, %v", got, err)
	}
	if err := os.WriteFile(path, []byte("not-a-secret"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := readLocalPairingSecret(path); err == nil || err.Error() != "secret_format" {
		t.Fatalf("invalid secret error = %v", err)
	}
}

func TestKettuCapabilitiesAndUnsupportedApproval(t *testing.T) {
	bridge := newKettuBridge("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	bridge.capabilities = normalizeKettuCapabilities([]string{"session.list", "approval.respond", "session.read", "session.list"})
	if got, want := bridge.Capabilities(), []string{"session.list", "session.read"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("capabilities = %#v, want %#v", got, want)
	}
	result := bridge.Execute(context.Background(), managerpkg.Request{Action: "approval.respond"})
	if result.Error != "unsupported" {
		t.Fatalf("approval response = %#v, want unsupported", result)
	}
}
