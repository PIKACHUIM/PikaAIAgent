package main

import (
	"errors"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
)

// Only the local business service receives account credentials and request bodies.
func newBusinessProxy(port string) (http.Handler, error) {
	if port == "" {
		port = "8788"
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 {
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
