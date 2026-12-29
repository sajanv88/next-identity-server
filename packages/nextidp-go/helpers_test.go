package nextidp_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

// clock is a settable time, starting at the real one so the fake issuer's tokens hold.
type clock struct {
	mu  sync.Mutex
	now time.Time
}

func newClock() *clock { return &clock{now: time.Now()} }

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func newAPI(t *testing.T, issuer *fakeissuer.Issuer, change ...func(*nextidp.Config)) (*nextidp.Idp, *clock) {
	t.Helper()
	config := nextidp.Config{Issuer: issuer.URL, Audience: fakeissuer.API}
	for _, c := range change {
		c(&config)
	}
	idp, err := nextidp.New(config)
	if err != nil {
		t.Fatal(err)
	}
	c := newClock()
	nextidp.SetClock(idp, c.Now)
	return idp, c
}

func newService(t *testing.T, issuer *fakeissuer.Issuer, change ...func(*nextidp.Config)) (*nextidp.Idp, *clock) {
	t.Helper()
	return newAPI(t, issuer, append([]func(*nextidp.Config){func(c *nextidp.Config) {
		c.ClientID = fakeissuer.ClientID
		c.ClientSecret = fakeissuer.ClientSecret
	}}, change...)...)
}

func codeOf(err error) nextidp.ErrorCode {
	var e *nextidp.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func asError(t *testing.T, err error) *nextidp.Error {
	t.Helper()
	var e *nextidp.Error
	if !errors.As(err, &e) {
		t.Fatalf("got %v, want an *nextidp.Error", err)
	}
	return e
}

var ctx = context.Background()
