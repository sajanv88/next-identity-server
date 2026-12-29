package nextidp

import "time"

// SetClock makes the Idp read the time from now, for tests.
func SetClock(i *Idp, now func() time.Time) { i.now = now }

// SetRequestTimeout limits each request to the auth server to d, for tests.
func SetRequestTimeout(i *Idp, d time.Duration) { i.http.timeout = d }

// SharedRefreshes is how many refreshes, and sign-out refusals, the Idp keeps, for tests.
func SharedRefreshes(i *Idp) int {
	i.signIn.mu.Lock()
	defer i.signIn.mu.Unlock()
	return len(i.signIn.refreshing)
}

// MemoryKeys are the keys a MemoryStore holds, expired ones included, for tests.
func MemoryKeys(m *MemoryStore) []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	keys := make([]string, 0, len(m.values))
	for key := range m.values {
		keys = append(keys, key)
	}
	return keys
}

// SetMemoryClock makes a MemoryStore read the time from now, for tests.
func SetMemoryClock(m *MemoryStore, now func() time.Time) { m.now = now }
