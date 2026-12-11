package hello

import (
	"encoding/json"
	"net/http"

	"github.com/norman404/minerva/middleware"
)

type Handler struct {
	greeting string
}

func NewHandler(greeting string) *Handler {
	return &Handler{greeting: greeting}
}

func (h *Handler) Greet(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]string{
		"message":    h.greeting,
		"request_id": middleware.RequestIDFrom(r.Context()),
	})
}
