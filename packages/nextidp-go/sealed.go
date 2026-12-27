package nextidp

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"
)

// Cookies are encrypted JWTs (JWE "dir" with A256GCM) under a key per purpose, derived by
// HKDF-SHA256 from the secret: the npm and Python packages' format, so each opens the
// others' cookies and store records.

const (
	sealSalt = "nextidp sealed cookie"

	purposeFlow    = "nextidp:flow"
	purposeSession = "nextidp:session"

	gcmNonceSize = 12
	gcmTagSize   = 16
)

// sealHeader is the protected header, encoded; it's also the AAD (RFC 7516 5.1).
var sealHeader = base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"dir","enc":"A256GCM"}`))

// sealer seals with the first secret and opens with any, so a secret can be rotated.
type sealer struct {
	secrets []string

	mu   sync.Mutex
	keys map[[2]string]cipher.AEAD
}

func newSealer(secrets []string) *sealer {
	return &sealer{secrets: secrets, keys: map[[2]string]cipher.AEAD{}}
}

func (s *sealer) aead(secret, purpose string) (cipher.AEAD, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if known, ok := s.keys[[2]string{secret, purpose}]; ok {
		return known, nil
	}
	key, err := hkdf.Key(sha256.New, []byte(secret), []byte(sealSalt), purpose, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	s.keys[[2]string{secret, purpose}] = gcm
	return gcm, nil
}

// seal encrypts payload, a value that marshals to a JSON object, with iat and exp added.
func (s *sealer) seal(payload any, purpose string, now time.Time, maxAge time.Duration) (string, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	var claims map[string]json.RawMessage
	if err := json.Unmarshal(raw, &claims); err != nil {
		return "", err
	}
	claims["iat"], _ = json.Marshal(now.Unix())
	claims["exp"], _ = json.Marshal(now.Add(maxAge).Unix())
	plaintext, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	gcm, err := s.aead(s.secrets[0], purpose)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcmNonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, nonce, plaintext, []byte(sealHeader))
	ciphertext, tag := sealed[:len(sealed)-gcmTagSize], sealed[len(sealed)-gcmTagSize:]
	encode := base64.RawURLEncoding.EncodeToString
	return sealHeader + ".." + encode(nonce) + "." + encode(ciphertext) + "." + encode(tag), nil
}

// open is the payload's JSON, or nil if the value is missing, altered, sealed for another
// purpose, expired, or sealed with a secret no longer listed.
func (s *sealer) open(value, purpose string, now time.Time) []byte {
	parts := strings.Split(value, ".")
	if len(parts) != 5 || parts[1] != "" || !dirA256GCM(parts[0]) {
		return nil
	}
	decode := base64.RawURLEncoding.DecodeString
	nonce, err1 := decode(parts[2])
	ciphertext, err2 := decode(parts[3])
	tag, err3 := decode(parts[4])
	if errors.Join(err1, err2, err3) != nil || len(nonce) != gcmNonceSize || len(tag) != gcmTagSize {
		return nil
	}
	sealed := append(append([]byte{}, ciphertext...), tag...)
	for _, secret := range s.secrets {
		gcm, err := s.aead(secret, purpose)
		if err != nil {
			return nil
		}
		plaintext, err := gcm.Open(nil, nonce, sealed, []byte(parts[0]))
		if err != nil {
			continue
		}
		var claims struct {
			Exp *float64 `json:"exp"`
		}
		if !bytes.HasPrefix(bytes.TrimSpace(plaintext), []byte("{")) || json.Unmarshal(plaintext, &claims) != nil ||
			claims.Exp == nil || float64(now.Unix()) >= *claims.Exp {
			return nil
		}
		return plaintext
	}
	return nil
}

// dirA256GCM reports whether an encoded protected header names dir and A256GCM and nothing
// else: no compression, no critical extensions.
func dirA256GCM(encoded string) bool {
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return false
	}
	var header map[string]any
	if json.Unmarshal(raw, &header) != nil || len(header) != 2 {
		return false
	}
	return header["alg"] == "dir" && header["enc"] == "A256GCM"
}
