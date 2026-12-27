package nextidp

import (
	"context"
	"encoding/json"
	"strconv"
	"sync"
	"time"
)

// SessionStore is somewhere to keep sessions: Redis ([redisstore]), a database table, or a
// [MemoryStore] for one process. Values are strings nextidp has already encrypted. Set must
// expire the key after ttl; Get reports found false for a key that's missing or expired. It
// must be safe for concurrent use.
//
// With a store, the session cookie holds only a sealed reference, a sign-out ends every copy
// of the cookie, and the auth server can end sessions from its side (back-channel logout).
// The keys are the npm and Python packages' own, so apps on either share sessions with a Go
// app that has the same client ID and secrets.
//
// [redisstore]: https://pkg.go.dev/github.com/sajanv88/next-identity-server/packages/nextidp-go/redisstore
type SessionStore interface {
	Get(ctx context.Context, key string) (value string, found bool, err error)
	Set(ctx context.Context, key, value string, ttl time.Duration) error
	Delete(ctx context.Context, key string) error
}

const maxMemoryEntries = 10_000

// MemoryStore keeps sessions in this process's memory: for development, tests and an app
// that runs as one instance. Every session is lost on a restart, and instances don't share
// it. Its zero value is ready to use.
type MemoryStore struct {
	mu     sync.Mutex
	values map[string]memoryEntry
	now    func() time.Time
}

type memoryEntry struct {
	value string
	until time.Time
}

// NewMemoryStore is an empty MemoryStore.
func NewMemoryStore() *MemoryStore { return &MemoryStore{} }

func (m *MemoryStore) clock() time.Time {
	if m.now != nil {
		return m.now()
	}
	return time.Now()
}

func (m *MemoryStore) Get(_ context.Context, key string) (string, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	entry, ok := m.values[key]
	if !ok {
		return "", false, nil
	}
	if !m.clock().Before(entry.until) {
		delete(m.values, key)
		return "", false, nil
	}
	return entry.value, true, nil
}

func (m *MemoryStore) Set(_ context.Context, key, value string, ttl time.Duration) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.clock()
	if m.values == nil {
		m.values = map[string]memoryEntry{}
	}
	if len(m.values) >= maxMemoryEntries {
		for old, entry := range m.values {
			if !now.Before(entry.until) {
				delete(m.values, old)
			}
		}
	}
	m.values[key] = memoryEntry{value: value, until: now.Add(ttl)}
	return nil
}

func (m *MemoryStore) Delete(_ context.Context, key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.values, key)
	return nil
}

const (
	purposeReference = "nextidp:session-reference"
	purposeRecord    = "nextidp:stored-session"
)

// storeBackend keeps the session in a store, sealed, and a sealed reference to it in the
// cookie.
type storeBackend struct {
	idp    *Idp
	sealer *sealer
	store  SessionStore
	prefix string
}

func newStoreBackend(i *Idp, seal *sealer, store SessionStore) *storeBackend {
	// Per client: apps sharing one store never see or end each other's sessions.
	return &storeBackend{idp: i, sealer: seal, store: store, prefix: "nextidp:" + encodeURIComponent(i.settings.clientID)}
}

func (b *storeBackend) sessionKey(id string) string { return b.prefix + ":session:" + id }
func (b *storeBackend) endedKey(id string) string   { return b.prefix + ":ended-session:" + id }
func (b *storeBackend) sidKey(sid string) string {
	return b.prefix + ":ended-sid:" + encodeURIComponent(sid)
}
func (b *storeBackend) subKey(sub string) string {
	return b.prefix + ":ended-sub:" + encodeURIComponent(sub)
}

func (b *storeBackend) maxAge() time.Duration {
	return b.idp.settings.signIn.sessionMaxAge.Truncate(time.Second)
}

func (b *storeBackend) options() cookieOptions {
	s := b.idp.settings.signIn
	return cookieOptions{secure: s.secure, maxAge: int(b.maxAge().Seconds())}
}

func storeFailed(err error) *Error {
	return &Error{Code: CodeSessionStoreFailed, Message: "The session store failed.", cause: err}
}

func (b *storeBackend) get(ctx context.Context, key string) (string, bool, error) {
	value, found, err := b.store.Get(ctx, key)
	if err != nil {
		return "", false, storeFailed(err)
	}
	return value, found, nil
}

func (b *storeBackend) set(ctx context.Context, key, value string) error {
	if err := b.store.Set(ctx, key, value, b.maxAge()); err != nil {
		return storeFailed(err)
	}
	return nil
}

func (b *storeBackend) delete(ctx context.Context, key string) error {
	if err := b.store.Delete(ctx, key); err != nil {
		return storeFailed(err)
	}
	return nil
}

func (b *storeBackend) referenced(jar cookieJar) string {
	var reference struct {
		ID string `json:"id"`
	}
	raw := b.sealer.open(jar.readCookie(b.idp.settings.signIn.cookies.session), purposeReference, b.idp.now())
	if raw == nil || json.Unmarshal(raw, &reference) != nil {
		return ""
	}
	return reference.ID
}

type storeRecord struct {
	*storedSession
	CreatedAt int64 `json:"createdAt"`
}

func (b *storeBackend) save(ctx context.Context, jar cookieJar, id string, stored *storedSession, createdAt int64) ([]string, error) {
	now := b.idp.now()
	record, err := b.sealer.seal(storeRecord{stored, createdAt}, purposeRecord, now, b.maxAge())
	if err != nil {
		return nil, err
	}
	if err := b.set(ctx, b.sessionKey(id), record); err != nil {
		return nil, err
	}
	reference, err := b.sealer.seal(map[string]string{"id": id}, purposeReference, now, b.maxAge())
	if err != nil {
		return nil, err
	}
	return jar.writeCookie(b.idp.settings.signIn.cookies.session, reference, b.options())
}

// ended reports whether the auth server ended this session: its own session there (sid), or
// every one of the person's (sub) since it began.
func (b *storeBackend) ended(ctx context.Context, stored *storedSession, createdAt int64) (bool, error) {
	if sid, _ := stored.Claims["sid"].(string); sid != "" {
		_, found, err := b.get(ctx, b.sidKey(sid))
		if err != nil || found {
			return found, err
		}
	}
	sub, _ := stored.Claims["sub"].(string)
	if sub == "" {
		return false, nil
	}
	since, found, err := b.get(ctx, b.subKey(sub))
	if err != nil || !found {
		return false, err
	}
	at, err := strconv.ParseFloat(since, 64)
	return err == nil && at >= float64(createdAt), nil
}

func (b *storeBackend) load(ctx context.Context, jar cookieJar) (*loadedSession, error) {
	id := b.referenced(jar)
	if id == "" {
		return nil, nil
	}
	sealed, found, err := b.get(ctx, b.sessionKey(id))
	if err != nil || !found {
		return nil, err
	}
	raw := b.sealer.open(sealed, purposeRecord, b.idp.now())
	stored := parseStoredSession(raw)
	if stored == nil {
		return nil, nil
	}
	var record struct {
		CreatedAt float64 `json:"createdAt"`
	}
	_ = json.Unmarshal(raw, &record)
	createdAt := int64(record.CreatedAt)
	_, signedOut, err := b.get(ctx, b.endedKey(id))
	if err != nil {
		return nil, err
	}
	if !signedOut {
		if signedOut, err = b.ended(ctx, stored, createdAt); err != nil {
			return nil, err
		}
	}
	if signedOut {
		return nil, b.delete(ctx, b.sessionKey(id))
	}
	return &loadedSession{stored: stored, id: id, createdAt: createdAt}, nil
}

func (b *storeBackend) create(ctx context.Context, jar cookieJar, stored *storedSession) ([]string, error) {
	if previous := b.referenced(jar); previous != "" {
		if err := b.delete(ctx, b.sessionKey(previous)); err != nil {
			return nil, err
		}
	}
	return b.save(ctx, jar, randomToken(), stored, b.idp.now().Unix())
}

var errEndedWhileRefreshed = &Error{Code: CodeRefreshFailed, Message: "The session ended while it was refreshed.", Status: 401}

func (b *storeBackend) update(ctx context.Context, jar cookieJar, loaded *loadedSession, stored *storedSession) ([]string, error) {
	id, createdAt := loaded.id, loaded.createdAt
	if id == "" {
		id, createdAt = randomToken(), b.idp.now().Unix()
	} else if _, found, err := b.get(ctx, b.sessionKey(id)); err != nil || !found {
		if err != nil {
			return nil, err
		}
		return nil, errEndedWhileRefreshed
	}
	written, err := b.save(ctx, jar, id, stored, createdAt)
	if err != nil {
		return nil, err
	}
	// remove marks the id before deleting: either it deletes this write, or the mark is seen.
	_, signedOut, err := b.get(ctx, b.endedKey(id))
	if err != nil {
		return nil, err
	}
	if signedOut {
		if err := b.delete(ctx, b.sessionKey(id)); err != nil {
			return nil, err
		}
		return nil, errEndedWhileRefreshed
	}
	return written, nil
}

func (b *storeBackend) remove(ctx context.Context, jar cookieJar) ([]string, error) {
	if id := b.referenced(jar); id != "" {
		if err := b.set(ctx, b.endedKey(id), "1"); err != nil {
			return nil, err
		}
		if err := b.delete(ctx, b.sessionKey(id)); err != nil {
			return nil, err
		}
	}
	return jar.clearCookie(b.idp.settings.signIn.cookies.session, b.options()), nil
}

// endIdPSession marks what the auth server ended. A sid names one of its sessions, and only
// this app's sessions from it end; only without one does sub end every session of the person
// (OIDC Back-Channel Logout 1.0, 2.4). The marks outlive any session they could end.
func (b *storeBackend) endIdPSession(ctx context.Context, logout idpLogout) error {
	if logout.sid != "" {
		return b.set(ctx, b.sidKey(logout.sid), "1")
	}
	return b.set(ctx, b.subKey(logout.sub), strconv.FormatInt(b.idp.now().Unix(), 10))
}
