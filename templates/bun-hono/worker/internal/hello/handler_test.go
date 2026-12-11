package hello_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"__NAME__/internal/hello"
)

// CASE: The worker receives a request for the greeting endpoint
// VALIDATES: It answers JSON with the greeting the handler was built with
func TestGreet_ShouldAnswerTheConfiguredGreeting_WhenCalled(t *testing.T) {
	// Arrange
	handler := hello.NewHandler("hola desde Go")
	rec := httptest.NewRecorder()

	// Act
	handler.Greet(rec, httptest.NewRequest(http.MethodGet, "/api/hello", nil))

	// Assert
	var body struct {
		Message string `json:"message"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusOK || body.Message != "hola desde Go" {
		t.Fatalf("expected 200 hola desde Go, got %d %q", rec.Code, body.Message)
	}
}
