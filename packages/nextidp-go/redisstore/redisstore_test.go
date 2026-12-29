package redisstore_test

import (
	"context"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/redisstore"
)

var _ nextidp.SessionStore = (*redisstore.Store)(nil)

func TestKeepsTextWithAnExpiry(t *testing.T) {
	server := miniredis.RunT(t)
	store := redisstore.New(redis.NewClient(&redis.Options{Addr: server.Addr()}))
	ctx := context.Background()

	if err := store.Set(ctx, "k", "v", 90*time.Second); err != nil {
		t.Fatal(err)
	}
	if value, found, err := store.Get(ctx, "k"); err != nil || !found || value != "v" {
		t.Fatalf("got %q %v %v", value, found, err)
	}
	if ttl := server.TTL("k"); ttl != 90*time.Second {
		t.Errorf("ttl %v", ttl)
	}
	server.FastForward(91 * time.Second)
	if _, found, err := store.Get(ctx, "k"); err != nil || found {
		t.Fatalf("an expired key was found: %v", err)
	}
	_ = store.Set(ctx, "k", "v", time.Minute)
	if err := store.Delete(ctx, "k"); err != nil {
		t.Fatal(err)
	}
	if _, found, _ := store.Get(ctx, "k"); found {
		t.Fatal("a deleted key was found")
	}
}

func TestReportsAStoreThatDoesntAnswer(t *testing.T) {
	server := miniredis.RunT(t)
	store := redisstore.New(redis.NewClient(&redis.Options{Addr: server.Addr(), MaxRetries: -1}))
	server.Close()
	if _, _, err := store.Get(context.Background(), "k"); err == nil {
		t.Fatal("no error from a server that's gone")
	}
}
