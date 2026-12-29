// Package redisstore keeps nextidp's sessions in Redis, through go-redis v9, so every
// instance of an app shares them, and apps on the npm and Python packages with the same
// client ID and secrets too.
//
//	idp, err := nextidp.New(nextidp.Config{
//		// ...
//		Store: redisstore.New(redis.NewClient(&redis.Options{Addr: "localhost:6379"})),
//	})
package redisstore

import (
	"context"
	"errors"
	"time"

	"github.com/redis/go-redis/v9"
)

// Store is a [nextidp.SessionStore] over a go-redis client.
//
// [nextidp.SessionStore]: https://pkg.go.dev/github.com/sajanv88/next-identity-server/packages/nextidp-go#SessionStore
type Store struct {
	client redis.UniversalClient
}

// New is a Store over client: a *redis.Client, a cluster or a failover client.
func New(client redis.UniversalClient) *Store {
	return &Store{client: client}
}

// Get is the value under key; found is false when it's missing or expired.
func (s *Store) Get(ctx context.Context, key string) (string, bool, error) {
	value, err := s.client.Get(ctx, key).Result()
	if errors.Is(err, redis.Nil) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return value, true, nil
}

// Set keeps value under key for ttl, in whole seconds as the other packages do.
func (s *Store) Set(ctx context.Context, key, value string, ttl time.Duration) error {
	return s.client.Set(ctx, key, value, max(ttl.Truncate(time.Second), time.Second)).Err()
}

// Delete forgets key.
func (s *Store) Delete(ctx context.Context, key string) error {
	return s.client.Del(ctx, key).Err()
}
