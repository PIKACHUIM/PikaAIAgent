package main

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	managerpkg "sahayiai/remote/manager"
)

func TestKettuLocalPairingSecretRequires0600Hex(t *testing.T) {
	path := filepath.Join(t.TempDir(), "kettu.secret")
	secret := strings.Repeat("a", 64)
	if err := os.WriteFile(path, []byte(secret+"\r\n"), 0600); err != nil {
		t.Fatal(err)
	}
	got, err := readLocalPairingSecret(path)
	if runtime.GOOS == "windows" {
		// Windows file mode bits do not prove access is restricted to the owner.
		if got != "" || err == nil || err.Error() != "secret_permissions" {
			t.Fatal("unverified Windows file permissions accepted")
		}
		return
	}
	if err != nil || got != secret {
		t.Fatalf("owner-only file rejected: %v", err)
	}
	link := path + ".link"
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	if _, err := readLocalPairingSecret(link); err == nil || err.Error() != "secret_permissions" {
		t.Fatal("symbolic link accepted")
	}
	if err := os.WriteFile(path, []byte("not-a-secret"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := readLocalPairingSecret(path); err == nil || err.Error() != "secret_format" {
		t.Fatalf("invalid secret error = %v", err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := readLocalPairingSecret(path); err == nil || err.Error() != "secret_permissions" {
		t.Fatal("group-readable file accepted")
	}
}

func TestKettuLocalSecretEnvironment(t *testing.T) {
	const name = "SAHAYI_KETTU_SECRET_BRIDGE_TEST"
	secret := strings.Repeat("e", 64)
	t.Setenv(name, secret)
	got, err := readLocalPairingSecret("env:" + name)
	if err != nil || got != secret {
		t.Fatal("dedicated pairing variable rejected")
	}
	if _, present := os.LookupEnv(name); present {
		t.Fatal("pairing variable would leak to child processes")
	}
	if _, err := readLocalPairingSecret("env:" + name); err == nil || err.Error() != "secret_unavailable" {
		t.Fatal("missing variable accepted")
	}
	t.Setenv("UNRELATED_TEST_KEY", secret)
	if _, err := readLocalPairingSecret("env:UNRELATED_TEST_KEY"); err == nil {
		t.Fatal("non-pairing variable accepted")
	}
	t.Setenv(name, strings.Repeat("F", 64))
	if _, err := readLocalPairingSecret("env:" + name); err == nil || err.Error() != "secret_format" {
		t.Fatal("invalid pairing variable accepted")
	}
}

func TestKettuStartAtAndOnlineState(t *testing.T) {
	secret := strings.Repeat("b", 64)
	first := newKettuBridge(secret)
	second := newKettuBridge(strings.Repeat("c", 64))
	if err := first.StartAt(0); err == nil || err.Error() != "invalid_request" {
		t.Fatal("port zero must be rejected")
	}
	if err := first.StartAt(9761); err != nil {
		t.Fatalf("StartAt(default): %v", err)
	}
	defer first.Close()
	if first.Online() {
		t.Fatal("unpaired bridge reported online")
	}
	if err := first.StartAt(9761); err == nil || err.Error() != "address_unavailable" {
		t.Fatal("bridge accepted a second listener")
	}
	if err := second.StartAt(9761); err == nil || err.Error() != "address_unavailable" {
		t.Fatal("second instance accepted a duplicate port")
	}
}

func TestKettuTwoInstancesUseSeparateSecretsAndPorts(t *testing.T) {
	firstSecret := strings.Repeat("1", 64)
	secondSecret := strings.Repeat("2", 64)
	first := newKettuBridge(firstSecret)
	second := newKettuBridge(secondSecret)
	firstPort := freeKettuPort(t)
	secondPort := freeKettuPort(t)
	if firstPort == secondPort {
		t.Fatal("test ports must differ")
	}
	if err := first.StartAt(firstPort); err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	if err := second.StartAt(secondPort); err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	capabilities := []string{"session.list", "session.start", "session.send"}
	firstConn := dialKettuTestBridge(t, firstPort, firstSecret, capabilities)
	secondConn := dialKettuTestBridge(t, secondPort, secondSecret, capabilities)
	defer firstConn.CloseNow()
	defer secondConn.CloseNow()

	// The real Kettu plugin transport test host supplies this exact public API
	// hello shape and ready frame around the live localhost WebSockets.
	firstResult := executeKettuRoundTrip(t, first, firstConn, managerpkg.Request{Action: "session.list"}, "first-session")
	if firstResult.Error != "" || len(firstResult.Sessions) != 1 || firstResult.Sessions[0].ID != "first-session" {
		t.Fatalf("first instance result = %#v", firstResult)
	}
	secondResult := executeKettuRoundTrip(t, second, secondConn, managerpkg.Request{Action: "session.list"}, "second-session")
	if secondResult.Error != "" || len(secondResult.Sessions) != 1 || secondResult.Sessions[0].ID != "second-session" {
		t.Fatalf("second instance result = %#v", secondResult)
	}
	if got := first.Capabilities(); !reflect.DeepEqual(got, capabilities) {
		t.Fatalf("first capabilities = %#v", got)
	}
	if got := second.Capabilities(); !reflect.DeepEqual(got, capabilities) {
		t.Fatalf("second capabilities = %#v", got)
	}
	if result := first.Execute(context.Background(), managerpkg.Request{Action: "session.start", Text: "do something", Mode: "auto"}); result.Error != "unsupported_mode" {
		t.Fatalf("unsupported mode result = %#v", result)
	}

	wrong, _, err := websocket.Dial(t.Context(), "ws://127.0.0.1:"+strconv.Itoa(firstPort)+"/kettu", &websocket.DialOptions{Subprotocols: []string{kettuBridgeSubprotocol}})
	if err != nil {
		t.Fatal(err)
	}
	defer wrong.CloseNow()
	if err := wsjson.Write(t.Context(), wrong, kettuHello{Type: "hello", Version: 1, Secret: secondSecret, Capabilities: capabilities}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if err := wsjson.Read(ctx, wrong, &map[string]any{}); err == nil {
		t.Fatal("a different instance secret was accepted")
	}
}

func freeKettuPort(t *testing.T) int {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	return port
}

func dialKettuTestBridge(t *testing.T, port int, secret string, capabilities []string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws://127.0.0.1:"+strconv.Itoa(port)+"/kettu", &websocket.DialOptions{Subprotocols: []string{kettuBridgeSubprotocol}})
	if err != nil {
		t.Fatal(err)
	}
	if err := wsjson.Write(ctx, conn, kettuHello{Type: "hello", Version: 1, Secret: secret, Name: "Kettu", Capabilities: capabilities}); err != nil {
		t.Fatal(err)
	}
	var ready struct {
		Type    string `json:"type"`
		Version int    `json:"version"`
	}
	if err := wsjson.Read(ctx, conn, &ready); err != nil || ready.Type != "ready" || ready.Version != 1 {
		t.Fatalf("Kettu ready frame = %#v, %v", ready, err)
	}
	return conn
}

func executeKettuRoundTrip(t *testing.T, bridge *kettuBridge, conn *websocket.Conn, request managerpkg.Request, sessionID string) managerpkg.Result {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	resultChannel := make(chan managerpkg.Result, 1)
	go func() { resultChannel <- bridge.Execute(ctx, request) }()
	var frame kettuRequest
	if err := wsjson.Read(ctx, conn, &frame); err != nil {
		t.Fatal(err)
	}
	if frame.Type != "request" || frame.Action != request.Action || frame.ID == "" {
		t.Fatalf("Kettu request frame = %#v", frame)
	}
	if err := wsjson.Write(ctx, conn, kettuResult{
		Type:     "result",
		ID:       frame.ID,
		Sessions: []managerpkg.Session{{ID: sessionID, Title: sessionID, Agent: "test", State: "ready"}},
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case result := <-resultChannel:
		return result
	case <-ctx.Done():
		t.Fatal(errors.New("timed out waiting for Kettu test-host result"))
		return managerpkg.Result{}
	}
}

func TestKettuCapabilitiesAndUnsupportedApproval(t *testing.T) {
	bridge := newKettuBridge(strings.Repeat("0", 64))
	bridge.capabilities = normalizeKettuCapabilities([]string{"session.list", "approval.respond", "session.read", "session.list"})
	if got, want := bridge.Capabilities(), []string{"session.list", "session.read"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("capabilities = %#v, want %#v", got, want)
	}
	result := bridge.Execute(context.Background(), managerpkg.Request{Action: "approval.respond"})
	if result.Error != "unsupported" {
		t.Fatalf("approval response = %#v, want unsupported", result)
	}
}
