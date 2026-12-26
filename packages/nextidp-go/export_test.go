package nextidp

import "time"

// SetClock makes the Idp read the time from now, for tests.
func SetClock(i *Idp, now func() time.Time) { i.now = now }

// SetRequestTimeout limits each request to the auth server to d, for tests.
func SetRequestTimeout(i *Idp, d time.Duration) { i.http.timeout = d }
