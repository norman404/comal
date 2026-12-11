package main

import (
	"io"
	"net/http"
	"testing"

	"github.com/norman404/minerva"
	"github.com/norman404/minerva/minervatest"
)

// CASE: Requests arrive at minerva for the Go zone and for the Hono app
// VALIDATES: The routes in this folder send the zone to the worker and everything else to the app
func TestRoutes_ShouldSendEachPathToItsProcess_WhenRequestsArrive(t *testing.T) {
	named := func(name string) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, name) })
	}
	stack := minervatest.Start(t, minerva.Config{Routes: routes, Filters: filters}, minervatest.Options{App: named("app"), Worker: named("worker")})
	tests := []struct {
		name string
		path string
		want string
	}{
		{name: "should send the Go zone to the worker", path: "/api/hello", want: "worker"},
		{name: "should send the rest to the app", path: "/api/greeting", want: "app"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Arrange
			url := stack.URL + tt.path

			// Act
			resp, err := http.Get(url)

			// Assert
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			body, _ := io.ReadAll(resp.Body)
			if string(body) != tt.want {
				t.Fatalf("%s answered %q, want %q", tt.path, body, tt.want)
			}
		})
	}
}
