package main

import (
	"net/http"

	"github.com/norman404/minerva"

	"__NAME__/internal/hello"
)

func main() {
	greeter := hello.NewHandler("hola desde Go")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/hello", greeter.Greet)
	minerva.ServeWorker(mux)
}
