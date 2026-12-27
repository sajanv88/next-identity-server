package nextidp

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

const (
	backchannelLogoutEvent = "http://schemas.openid.net/event/backchannel-logout"
	logoutTokenClockSkew   = 60 * time.Second
)

// idpLogout is what the auth server ended: one of its sessions (sid), or a person (sub).
type idpLogout struct {
	sid string
	sub string
}

func invalidLogoutToken(message string) *Error {
	return newError(CodeInvalidLogoutToken, message)
}

// verifyLogoutToken checks a logout token (OIDC Back-Channel Logout 1.0, 2.6): signed by one
// of the issuer's keys with an algorithm discovery lists for ID tokens, iss the issuer, aud
// this client, iat and exp, the back-channel logout event, a sid or a sub, and no nonce, so an
// ID token can't pass for one. A typ, when there is one, must be logout+jwt.
func (i *Idp) verifyLogoutToken(ctx context.Context, discovery *discoveryDocument, token string) (idpLogout, error) {
	header, ok := decodeHeader(token)
	if !ok || !slices.Contains(idTokenAlgorithms(discovery.IDTokenAlgorithms), header.Alg) {
		return idpLogout{}, invalidLogoutToken("The logout token didn't verify.")
	}
	if typ := strings.ToLower(header.Typ); typ != "" && typ != "logout+jwt" && typ != "application/logout+jwt" {
		return idpLogout{}, invalidLogoutToken("The token isn't a logout token (typ).")
	}
	payload, _, err := i.verifySignature(ctx, token, discovery.JWKSURI)
	if errors.Is(err, errKeysUnavailable) {
		return idpLogout{}, newError(CodeDiscoveryFailed, "The issuer's keys couldn't be fetched.")
	}
	var claims map[string]any
	if err != nil || json.Unmarshal(payload, &claims) != nil {
		return idpLogout{}, invalidLogoutToken("The logout token didn't verify.")
	}
	now := i.now()
	iss, _ := claims["iss"].(string)
	exp, hasExp := numericDate(claims["exp"])
	iat, hasIat := numericDate(claims["iat"])
	if iss != discovery.Issuer || !hasExp || !hasIat || !slices.Contains(audienceOf(claims["aud"]), i.settings.clientID) ||
		!now.Before(exp.Add(logoutTokenClockSkew)) || now.Add(logoutTokenClockSkew).Before(iat) {
		return idpLogout{}, invalidLogoutToken("The logout token didn't verify.")
	}
	if raw, present := claims["nbf"]; present {
		if nbf, ok := numericDate(raw); !ok || now.Add(logoutTokenClockSkew).Before(nbf) {
			return idpLogout{}, invalidLogoutToken("The logout token isn't valid yet.")
		}
	}
	events, _ := claims["events"].(map[string]any)
	if _, ok := events[backchannelLogoutEvent].(map[string]any); !ok {
		return idpLogout{}, invalidLogoutToken("The logout token has no back-channel logout event.")
	}
	if _, present := claims["nonce"]; present {
		return idpLogout{}, invalidLogoutToken("A logout token can't have a nonce.")
	}
	sid, _ := claims["sid"].(string)
	sub, _ := claims["sub"].(string)
	if sid == "" && sub == "" {
		return idpLogout{}, invalidLogoutToken("The logout token names no session (sid) and no one (sub).")
	}
	return idpLogout{sid: sid, sub: sub}, nil
}
