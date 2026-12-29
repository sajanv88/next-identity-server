// The example Go app on chi: nextidp's sign-in on net/http, on http://go.localtest.me:3006.
package main

import (
	"log"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"

	"github.com/sajanv88/next-identity-server/apps/example-go/internal/site"
)

func main() {
	settings, err := site.Load("chi", "GO", "http://go.localtest.me:3006")
	if err != nil {
		log.Fatal(err)
	}
	idp, err := nextidp.New(settings.Config)
	if err != nil {
		log.Fatal(err)
	}

	r := chi.NewRouter()
	r.Get("/api/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	r.Group(func(r chi.Router) {
		r.Use(idp.Middleware)
		r.Mount("/auth", idp.Routes())
		r.Get("/", func(w http.ResponseWriter, r *http.Request) {
			body, err := site.Home("chi", nextidp.SessionFrom(r.Context()), idp.SignInPath("/me"))
			send(w, body, err)
		})
		r.With(idp.RequireSession).Get("/me", func(w http.ResponseWriter, r *http.Request) {
			body, err := site.Me(nextidp.SessionFrom(r.Context()))
			send(w, body, err)
		})
	})

	server := &http.Server{Addr: settings.Listen, Handler: r, ReadHeaderTimeout: 10 * time.Second}
	log.Printf("Example Go app (chi) on %s", settings.Config.AppURL)
	log.Fatal(server.ListenAndServe())
}

func send(w http.ResponseWriter, body []byte, err error) {
	if err != nil {
		http.Error(w, "Something went wrong.", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(body)
}
