package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"sahayiai/remote/internal/relay"
)

func main() {
	secret := os.Getenv("REMOTE_RELAY_SECRET")
	if len(secret) < 32 {
		log.Fatal("REMOTE_RELAY_SECRET must contain at least 32 characters")
	}
	addr := os.Getenv("SAHAYI_RELAY_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8788"
	}
	server := &http.Server{
		Addr: addr, Handler: relay.Handler(secret), ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second,
	}
	log.Fatal(server.ListenAndServe())
}
