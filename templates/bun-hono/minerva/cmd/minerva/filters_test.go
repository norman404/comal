package main

import (
	"net/http"
	"testing"

	"github.com/norman404/minerva"
	"github.com/norman404/minerva/minervatest"
)

// CASE: A browser loads any page of the app through minerva
// VALIDATES: The filters in this folder run on every response, even the ones the app answers
func TestFilters_ShouldAddSecurityHeaders_WhenTheAppAnswers(t *testing.T) {
	// Arrange
	app := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	stack := minervatest.Start(t, minerva.Config{Filters: filters}, minervatest.Options{App: app})

	// Act
	resp, err := http.Get(stack.URL + "/api/greeting")

	// Assert
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("expected X-Content-Type-Options nosniff, got %q", got)
	}
}
