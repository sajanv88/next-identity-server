package nextidp

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"sync"
	"time"
)

// Requests to the token endpoint (RFC 6749 4.4, RFC 8693), and the tokens kept from them.

const (
	tokenExchangeGrant = "urn:ietf:params:oauth:grant-type:token-exchange"
	accessTokenTypeURN = "urn:ietf:params:oauth:token-type:access_token"
	renewBefore        = 60 * time.Second
)

var oauthErrorPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)

type tokenResponse struct {
	AccessToken  string   `json:"access_token"`
	TokenType    string   `json:"token_type"`
	ExpiresIn    *float64 `json:"expires_in"`
	IDToken      string   `json:"id_token"`
	RefreshToken string   `json:"refresh_token"`
	Scope        string   `json:"scope"`
}

// oauthError is the OAuth error code in a refusal, if it's a plain word; never its description.
func oauthError(a answer) string {
	var body struct {
		Error any `json:"error"`
	}
	if a.json(&body) != nil {
		return ""
	}
	code, _ := body.Error.(string)
	if !oauthErrorPattern.MatchString(code) {
		return ""
	}
	return code
}

func (i *Idp) tokenRequest(ctx context.Context, form url.Values, code ErrorCode) (*tokenResponse, error) {
	discovery, err := i.discovery(ctx)
	if err != nil {
		return nil, err
	}
	got, err := i.http.postForm(ctx, discovery.TokenEndpoint, form, i.authenticate(form))
	if err != nil {
		return nil, newError(code, "The token endpoint didn't answer.")
	}
	if !got.ok() {
		reason := oauthError(got)
		if reason == "" {
			reason = strconv.Itoa(got.status)
		}
		return nil, &Error{Code: code, Message: "The token endpoint refused: " + reason + ".", Status: got.status}
	}
	var tokens tokenResponse
	if got.json(&tokens) != nil || tokens.AccessToken == "" {
		return nil, newError(code, "The token endpoint's answer isn't valid.")
	}
	return &tokens, nil
}

// authenticate is this client's credentials for a request to the auth server: Basic for a
// confidential client; a public one names itself in the form.
func (i *Idp) authenticate(form url.Values) http.Header {
	header := http.Header{}
	if i.settings.clientSecret == "" {
		form.Set("client_id", i.settings.clientID)
	} else {
		header.Set("Authorization", basicAuth(i.settings.clientID, i.settings.clientSecret))
	}
	return header
}

// issuedToken is a kept token, and when to stop using it.
type issuedToken struct {
	token string
	until time.Time
}

// issued is what to keep of a token endpoint's answer: renewed a minute before it expires,
// or halfway through a shorter life; one that says no lifetime isn't kept at all. notAfter
// caps it, for a token that must not outlive another.
func issued(tokens *tokenResponse, now time.Time, notAfter time.Time) issuedToken {
	lifetime := 0.0
	if tokens.ExpiresIn != nil {
		lifetime = *tokens.ExpiresIn
	}
	renewIn := lifetime - min(renewBefore.Seconds(), lifetime/2)
	until := now.Add(time.Duration(max(0, renewIn) * float64(time.Second)))
	if !notAfter.IsZero() {
		if capped := notAfter.Add(-renewBefore); capped.Before(until) {
			until = capped
		}
	}
	return issuedToken{token: tokens.AccessToken, until: until}
}

// tokenCache keeps tokens until shortly before they expire, one request at a time per key. A
// refusal is never kept, so the next call asks again.
type tokenCache struct {
	mu   sync.Mutex
	max  int
	seq  uint64
	kept map[string]*keptToken
}

type keptToken struct {
	seq    uint64
	done   chan struct{}
	issued issuedToken
	err    error
	ready  bool
}

func (c *tokenCache) get(ctx context.Context, now time.Time, key string, fresh bool,
	issue func(context.Context) (issuedToken, error),
) (string, error) {
	c.mu.Lock()
	if known, ok := c.kept[key]; ok && !fresh {
		if !known.ready {
			c.mu.Unlock()
			return c.wait(ctx, known)
		}
		if now.Before(known.issued.until) {
			c.mu.Unlock()
			return known.issued.token, nil
		}
	}
	if c.kept == nil {
		c.kept = map[string]*keptToken{}
	}
	if len(c.kept) >= c.max {
		c.prune(now)
	}
	c.seq++
	entry := &keptToken{seq: c.seq, done: make(chan struct{})}
	c.kept[key] = entry
	c.mu.Unlock()

	go func(ctx context.Context) {
		got, err := issue(ctx)
		c.mu.Lock()
		entry.issued, entry.err, entry.ready = got, err, true
		if err != nil && c.kept[key] == entry {
			delete(c.kept, key)
		}
		c.mu.Unlock()
		close(entry.done)
	}(context.WithoutCancel(ctx))
	return c.wait(ctx, entry)
}

func (c *tokenCache) wait(ctx context.Context, entry *keptToken) (string, error) {
	select {
	case <-entry.done:
		if entry.err != nil {
			return "", entry.err
		}
		return entry.issued.token, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

// prune drops the expired tokens, then, while still full, the oldest. Called with mu held.
func (c *tokenCache) prune(now time.Time) {
	for key, entry := range c.kept {
		if entry.ready && !now.Before(entry.issued.until) {
			delete(c.kept, key)
		}
	}
	for len(c.kept) >= c.max {
		var oldest string
		var oldestSeq uint64
		for key, entry := range c.kept {
			if oldestSeq == 0 || entry.seq < oldestSeq {
				oldest, oldestSeq = key, entry.seq
			}
		}
		delete(c.kept, oldest)
	}
}

// drop forgets a token, wherever it's kept.
func (c *tokenCache) drop(token string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for key, entry := range c.kept {
		if entry.ready && entry.issued.token == token {
			delete(c.kept, key)
		}
	}
}
