package nextidp

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

// pushAuthorization posts a sign-in's parameters (RFC 9126), authenticated as at the token
// endpoint, and returns the request_uri. One attempt: a request_uri works once, for a minute.
func (i *Idp) pushAuthorization(ctx context.Context, endpoint string, params url.Values) (string, error) {
	form := url.Values{}
	for name, values := range params {
		form[name] = append([]string(nil), values...)
	}
	got, err := i.http.postForm(ctx, endpoint, form, i.authenticate(form))
	if err != nil {
		return "", newError(CodePushedAuthorizationFailed, "The PAR endpoint didn't answer.")
	}
	if !got.ok() {
		reason := oauthError(got)
		if reason == "" {
			reason = strconv.Itoa(got.status)
		}
		return "", &Error{Code: CodePushedAuthorizationFailed, Message: "The PAR endpoint refused: " + reason + ".", Status: got.status}
	}
	var answer struct {
		RequestURI string   `json:"request_uri"`
		ExpiresIn  *float64 `json:"expires_in"`
	}
	if got.json(&answer) != nil || answer.RequestURI == "" || answer.ExpiresIn == nil {
		return "", newError(CodePushedAuthorizationFailed, "The PAR endpoint's answer isn't valid.")
	}
	return answer.RequestURI, nil
}

func (i *Idp) fetchUserinfo(ctx context.Context, discovery *discoveryDocument, accessToken string) (map[string]any, error) {
	if discovery.UserinfoEndpoint == "" {
		return nil, newError(CodeUserinfoFailed, "The auth server has no userinfo endpoint.")
	}
	got, err := i.http.get(ctx, discovery.UserinfoEndpoint, http.Header{"Authorization": {"Bearer " + accessToken}})
	if err != nil {
		return nil, newError(CodeUserinfoFailed, "The userinfo endpoint didn't answer.")
	}
	if !got.ok() {
		return nil, &Error{Code: CodeUserinfoFailed, Message: "The userinfo endpoint answered " + strconv.Itoa(got.status) + ".", Status: got.status}
	}
	var answer map[string]any
	if got.json(&answer) != nil || answer == nil {
		return nil, newError(CodeUserinfoFailed, "The userinfo answer isn't an object.")
	}
	return answer, nil
}

// revoke revokes a refresh token at sign-out, when the auth server offers revocation. The
// session ends here either way; a failure is only reported.
func (i *Idp) revoke(ctx context.Context, discovery *discoveryDocument, refreshToken string) {
	if discovery.RevocationEndpoint == "" {
		return
	}
	form := url.Values{"token": {refreshToken}, "token_type_hint": {"refresh_token"}}
	got, err := i.http.postForm(ctx, discovery.RevocationEndpoint, form, i.authenticate(form))
	switch {
	case err != nil:
		i.report(newError(CodeRevocationFailed, "The revocation endpoint didn't answer."))
	case !got.ok():
		i.report(&Error{Code: CodeRevocationFailed, Message: "The revocation endpoint answered " + strconv.Itoa(got.status) + ".", Status: got.status})
	}
}
