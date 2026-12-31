package nextidp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/lestrrat-go/jwx/v3/jwa"
	"github.com/lestrrat-go/jwx/v3/jwk"
	"github.com/lestrrat-go/jwx/v3/jws"
)

// The issuer's signing keys (its JWKS), kept ten minutes. A token signed with a key ID the
// set doesn't hold fetches the set again, at most once a minute, so a rotated key works at
// once and a flood of made-up key IDs can't make this server hammer the auth server.

const (
	keysLifetime    = 10 * time.Minute
	keysRefetchWait = time.Minute
)

// signatureAlgorithms are the asymmetric algorithms accepted. Ed25519 is RFC 9864's fully
// specified name; EdDSA, which it deprecates, still works.
var signatureAlgorithms = []string{"RS256", "PS256", "ES256", "Ed25519", "EdDSA"}

var (
	errKeysUnavailable = errors.New("the issuer's keys couldn't be fetched")
	errNotJWS          = errors.New("not a JWS")
	errAlgorithm       = errors.New("algorithm not accepted")
	errNoMatchingKey   = errors.New("no key of the issuer's matches")
	errBadSignature    = errors.New("no key verifies the signature")
)

type keySet struct {
	shared    shared[jwk.Set]
	mu        sync.Mutex
	refetched time.Time
}

type joseHeader struct {
	Alg string `json:"alg"`
	Kid string `json:"kid"`
	Typ string `json:"typ"`
}

// decodeHeader reads a compact JWS's protected header without checking anything.
func decodeHeader(token string) (joseHeader, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return joseHeader{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return joseHeader{}, false
	}
	var header joseHeader
	if json.Unmarshal(raw, &header) != nil {
		return joseHeader{}, false
	}
	return header, true
}

// decodePayload reads a compact JWS's payload without checking it.
func decodePayload(token string) ([]byte, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	return raw, err == nil
}

func (i *Idp) fetchKeys(ctx context.Context, uri string) (jwk.Set, time.Duration, error) {
	got, err := i.http.get(ctx, uri, nil)
	if err != nil || !got.ok() {
		return nil, 0, errKeysUnavailable
	}
	set, err := jwk.Parse(got.body)
	if err != nil {
		return nil, 0, errKeysUnavailable
	}
	return set, keysLifetime, nil
}

// verifySignature checks a compact JWS against the issuer's keys and returns its payload.
// errKeysUnavailable means nothing could be checked; any other error, that the token is bad:
// errNotJWS, errAlgorithm, errNoMatchingKey or errBadSignature.
func (i *Idp) verifySignature(ctx context.Context, token, jwksURI string) ([]byte, joseHeader, error) {
	header, ok := decodeHeader(token)
	if !ok {
		return nil, header, errNotJWS
	}
	if !slices.Contains(signatureAlgorithms, header.Alg) {
		return nil, header, errAlgorithm
	}
	fetch := func(ctx context.Context) (jwk.Set, time.Duration, error) { return i.fetchKeys(ctx, jwksURI) }
	set, err := i.keys.shared.get(ctx, i.now(), fetch)
	if err != nil {
		return nil, header, errKeysUnavailable
	}
	candidates := keysFor(set, header)
	if len(candidates) == 0 && header.Kid != "" && i.keys.mayRefetch(i.now()) {
		if set, err = i.keys.shared.refresh(ctx, i.now(), fetch); err != nil {
			return nil, header, errKeysUnavailable
		}
		candidates = keysFor(set, header)
	}
	if len(candidates) == 0 {
		return nil, header, errNoMatchingKey
	}
	alg, _ := jwa.LookupSignatureAlgorithm(header.Alg)
	for _, key := range candidates {
		if payload, err := jws.Verify([]byte(token), jws.WithKey(alg, key)); err == nil {
			return payload, header, nil
		}
	}
	return nil, header, errBadSignature
}

func (k *keySet) mayRefetch(now time.Time) bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	if now.Sub(k.refetched) < keysRefetchWait {
		return false
	}
	k.refetched = now
	return true
}

// keysFor is the keys that may have signed a token with this header: its key ID's (or every
// key without one), of the type and curve its algorithm needs, meant for signatures, and
// naming no other algorithm.
func keysFor(set jwk.Set, header joseHeader) []jwk.Key {
	var out []jwk.Key
	for index := range set.Len() {
		key, _ := set.Key(index)
		if kid, _ := key.KeyID(); header.Kid != "" && kid != header.Kid {
			continue
		}
		if use, ok := key.KeyUsage(); ok && use != "sig" {
			continue
		}
		if alg, ok := key.Algorithm(); ok && !sameAlgorithm(alg.String(), header.Alg) {
			continue
		}
		if fitsAlgorithm(key, header.Alg) {
			out = append(out, key)
		}
	}
	return out
}

func sameAlgorithm(a, b string) bool {
	eddsa := func(name string) bool { return name == "EdDSA" || name == "Ed25519" }
	return a == b || (eddsa(a) && eddsa(b))
}

func fitsAlgorithm(key jwk.Key, alg string) bool {
	switch alg {
	case "RS256", "PS256":
		return key.KeyType() == jwa.RSA()
	case "ES256":
		crv, ok := curveOf(key)
		return key.KeyType() == jwa.EC() && ok && crv == "P-256"
	case "Ed25519", "EdDSA":
		crv, ok := curveOf(key)
		return key.KeyType() == jwa.OKP() && ok && crv == "Ed25519"
	}
	return false
}

func curveOf(key jwk.Key) (string, bool) {
	var crv jwa.EllipticCurveAlgorithm
	if err := key.Get("crv", &crv); err != nil {
		return "", false
	}
	return crv.String(), true
}
