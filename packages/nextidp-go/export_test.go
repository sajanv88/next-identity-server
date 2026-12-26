package nextidp

import "time"

// SetClock makes the Idp read the time from now, for tests.
func SetClock(i *Idp, now func() time.Time) { i.now = now }
