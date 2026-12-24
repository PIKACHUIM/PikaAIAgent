package relay

import (
	"encoding/json"
	"testing"
)

func TestManagerRequestResultStaysWithRequestingClient(t *testing.T) {
	r := newRelay("")
	device := "5bb1d9d2-bc0e-4b47-9830-b942c3ca859f"
	room := &room{clients: make(map[*peer]bool)}
	node := &peer{role: "node", queue: make(chan []byte, 4)}
	first := &peer{role: "client", queue: make(chan []byte, 4)}
	second := &peer{role: "client", queue: make(chan []byte, 4)}
	room.node = node
	room.clients[first] = true
	room.clients[second] = true
	r.rooms[device] = room
	request := `{"type":"manager_request","request_id":"5bb1d9d2-bc0e-4b47-9830-b942c3ca859f","action":"session.list"}`
	if !r.forward(device, room, first, []byte(request)) {
		t.Fatal("first manager request was rejected")
	}
	if !r.forward(device, room, second, []byte(request)) {
		t.Fatal("duplicate request should return a scoped result")
	}
	var duplicate map[string]any
	if err := json.Unmarshal(<-second.queue, &duplicate); err != nil {
		t.Fatal(err)
	}
	if duplicate["type"] != "manager_result" || duplicate["error"] != "duplicate" {
		t.Fatalf("unexpected duplicate response: %#v", duplicate)
	}
	if len(first.fileRequestIDs) != 1 || first.fileRequestIDs[0] != "5bb1d9d2-bc0e-4b47-9830-b942c3ca859f" {
		t.Fatalf("request was not scoped to first client: %#v", first.fileRequestIDs)
	}
	if len(second.fileRequestIDs) != 0 {
		t.Fatalf("duplicate request leaked into second tracking list: %#v", second.fileRequestIDs)
	}
	result := []byte(`{"type":"manager_result","request_id":"5bb1d9d2-bc0e-4b47-9830-b942c3ca859f","sessions":[]}`)
	if !r.forward(device, room, node, result) {
		t.Fatal("manager result was rejected")
	}
	var delivered map[string]any
	if err := json.Unmarshal(<-first.queue, &delivered); err != nil {
		t.Fatal(err)
	}
	if delivered["type"] != "manager_result" {
		t.Fatalf("unexpected delivered result: %#v", delivered)
	}
	select {
	case leaked := <-second.queue:
		t.Fatalf("result leaked to second client: %s", leaked)
	default:
	}
}
