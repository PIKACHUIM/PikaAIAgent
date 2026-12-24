package main

import (
	"errors"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
)

// Standalone is the default. Only an explicitly configured loopback service
// may receive account credentials and request bodies in compatibility mode.
func newBusinessProxy(port string) (http.Handler, error) {
	if port == "" {
		return nil, nil
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
		return nil, errors.New("invalid SAHAYI_BUSINESS_PORT")
	}
	target := &url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.Itoa(n)}
	return &httputil.ReverseProxy{
		Rewrite:       func(r *httputil.ProxyRequest) { r.SetURL(target) },
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			fail(w, http.StatusBadGateway, "business_unavailable", "本机业务服务未就绪")
		},
	}, nil
}
