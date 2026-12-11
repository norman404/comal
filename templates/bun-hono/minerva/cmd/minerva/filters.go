package main

import (
	"net/http"

	"github.com/norman404/minerva"
)

var filters = []minerva.Filter{securityHeaders}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}
