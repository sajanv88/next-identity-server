package nextidp

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"slices"
	"time"
)

const idTokenClockSkew = 30 * time.Second

// idTokenAlgorithms is what discovery lists for ID tokens, narrowed to the asymmetric ones
// nextidp accepts; RS256 when it lists none of them (Discovery 3).
func idTokenAlgorithms(listed []any) []string {
	var algorithms []string
	for _, each := range listed {
		if alg, ok := each.(string); ok && slices.Contains(signatureAlgorithms, alg) {
			algorithms = append(algorithms, alg)
		}
	}
	if len(algorithms) == 0 {
		return []string{"RS256"}
	}
	return algorithms
}

func invalidIDToken(message string) *Error { return newError(CodeInvalidIDToken, message) }

// verifyIDToken checks an ID token (OIDC Core 3.1.3.7): signed by one of the issuer's keys
// with an algorithm discovery lists, iss the issuer, aud this client (and azp too with several
// audiences), sub, iat not ahead, nbf not ahead, not expired, and the nonce this sign-in sent.
// A token from a refresh has no nonce to check.
func (i *Idp) verifyIDToken(ctx context.Context, discovery *discoveryDocument, token, nonce string) (map[string]any, error) {
	header, ok := decodeHeader(token)
	if !ok || !slices.Contains(idTokenAlgorithms(discovery.IDTokenAlgorithms), header.Alg) {
		return nil, invalidIDToken("The ID token isn't signed with an algorithm the issuer uses.")
	}
	if header.Typ == "at+jwt" || header.Typ == "application/at+jwt" {
		return nil, invalidIDToken("An access token was sent as the ID token.")
	}
	payload, _, err := i.verifySignature(ctx, token, discovery.JWKSURI)
	if errors.Is(err, errKeysUnavailable) {
		return nil, newError(CodeDiscoveryFailed, "The issuer's keys couldn't be fetched.")
	}
	if err != nil {
		return nil, invalidIDToken("The ID token didn't verify.")
	}
	var claims map[string]any
	if json.Unmarshal(payload, &claims) != nil {
		return nil, invalidIDToken("The ID token didn't verify.")
	}
	now := i.now()
	iss, _ := claims["iss"].(string)
	sub, _ := claims["sub"].(string)
	exp, hasExp := numericDate(claims["exp"])
	iat, hasIat := numericDate(claims["iat"])
	if iss != discovery.Issuer || sub == "" || !hasExp || !hasIat ||
		!now.Before(exp.Add(idTokenClockSkew)) || now.Add(idTokenClockSkew).Before(iat) {
		return nil, invalidIDToken("The ID token didn't verify.")
	}
	if raw, present := claims["nbf"]; present {
		if nbf, ok := numericDate(raw); !ok || now.Add(idTokenClockSkew).Before(nbf) {
			return nil, invalidIDToken("The ID token isn't valid yet.")
		}
	}
	audiences := audienceOf(claims["aud"])
	if !slices.Contains(audiences, i.settings.clientID) {
		return nil, invalidIDToken("The ID token didn't verify.")
	}
	azp, hasAzp := claims["azp"]
	if (len(audiences) > 1 || hasAzp) && azp != i.settings.clientID {
		return nil, invalidIDToken("The ID token was issued to another party (azp).")
	}
	if nonce != "" {
		claimed, _ := claims["nonce"].(string)
		if subtle.ConstantTimeCompare([]byte(claimed), []byte(nonce)) != 1 {
			return nil, invalidIDToken("The ID token's nonce isn't the one this sign-in sent.")
		}
	}
	return claims, nil
}
