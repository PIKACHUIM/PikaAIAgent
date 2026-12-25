//go:build js && wasm

package main

import "syscall/js"

func defaultServerURL() string {
	origin := js.Global().Get("location").Get("origin").String()
	if origin == "" || origin == "null" {
		return "http://localhost:8787"
	}
	return origin
}
