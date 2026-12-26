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
