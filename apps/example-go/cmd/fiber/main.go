// The example Go app on Fiber v3: nextidp's sign-in through fiberidp, on
// http://fiber.localtest.me:3007.
package main

import (
	"log"

	"github.com/gofiber/fiber/v3"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/fiberidp"

	"github.com/sajanv88/next-identity-server/apps/example-go/internal/site"
)

func main() {
	settings, err := site.Load("Fiber", "FIBER", "http://fiber.localtest.me:3007")
	if err != nil {
		log.Fatal(err)
	}
	idp, err := nextidp.New(settings.Config)
	if err != nil {
		log.Fatal(err)
	}

	app := fiber.New(fiber.Config{ReadBufferSize: fiberidp.MinReadBufferSize})
	app.Get("/api/health", func(c fiber.Ctx) error {
		return c.JSON(fiber.Map{"status": "ok"})
	})
	app.Use(fiberidp.Middleware(idp))
	app.Get("/", func(c fiber.Ctx) error {
		body, err := site.Home("Fiber", fiberidp.SessionFrom(c), idp.SignInPath("/me"))
		return send(c, body, err)
	})
	app.Get("/me", fiberidp.RequireSession(idp), func(c fiber.Ctx) error {
		body, err := site.Me(fiberidp.SessionFrom(c))
		return send(c, body, err)
	})

	log.Printf("Example Go app (Fiber) on %s", settings.Config.AppURL)
	log.Fatal(app.Listen(settings.Listen, fiber.ListenConfig{DisableStartupMessage: true}))
}

func send(c fiber.Ctx, body []byte, err error) error {
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).SendString("Something went wrong.")
	}
	c.Set(fiber.HeaderContentType, fiber.MIMETextHTMLCharsetUTF8)
	return c.Send(body)
}
