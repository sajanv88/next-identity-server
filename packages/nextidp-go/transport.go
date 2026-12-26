package nextidp

import (
	"io"
	"net/http"
	"net/url"
	"strings"
)

// ServiceTransport is an http.RoundTripper over base (default http.DefaultTransport) that
// puts this service's token, from [Idp.ServiceToken] with the same options, on every request
// to the allowed origins and on no other: a URL from elsewhere must never carry the token
// away. The allowed origins are [Origins], else the origin of an http(s) resource. When an
// API answers 401, the token is dropped and the request sent once more with a new one, if
// its body can be sent again.
func (i *Idp) ServiceTransport(base http.RoundTripper, opts ...TokenOption) (http.RoundTripper, error) {
	if err := i.requireService(); err != nil {
		return nil, err
	}
	o := optionsOf(opts)
	resource := o.resource
	if resource == "" {
		resource = i.settings.resource
	}
	listed := o.origins
	if len(listed) == 0 && (strings.HasPrefix(strings.ToLower(resource), "https://") ||
		strings.HasPrefix(strings.ToLower(resource), "http://")) {
		listed = []string{resource}
	}
	origins := map[string]bool{}
	for _, value := range listed {
		u, err := url.Parse(value)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			return nil, newError(CodeMisconfigured, "nextidp is misconfigured: ServiceTransport's origins must be http(s) URLs.")
		}
		origins[originOf(u)] = true
	}
	if len(origins) == 0 {
		return nil, newError(CodeMisconfigured,
			"nextidp is misconfigured: ServiceTransport needs Origins, or an http(s) resource, to know where the token may go.")
	}
	if base == nil {
		base = http.DefaultTransport
	}
	return &serviceTransport{idp: i, base: base, opts: opts, origins: origins}, nil
}

func originOf(u *url.URL) string {
	return strings.ToLower(u.Scheme) + "://" + hostOf(u)
}

type serviceTransport struct {
	idp     *Idp
	base    http.RoundTripper
	opts    []TokenOption
	origins map[string]bool
}

func (t *serviceTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.URL == nil || !t.origins[originOf(request.URL)] {
		return t.base.RoundTrip(request)
	}
	token, err := t.idp.ServiceToken(request.Context(), t.opts...)
	if err != nil {
		closeBody(request)
		return nil, err
	}
	response, err := t.base.RoundTrip(withToken(request, request.Body, token))
	if err != nil || response.StatusCode != http.StatusUnauthorized {
		return response, err
	}
	body, replayable := replayBody(request)
	if !replayable {
		return response, nil
	}
	t.idp.DropServiceToken(token)
	fresh, err := t.idp.ServiceToken(request.Context(), t.opts...)
	if err != nil {
		closeReader(body)
		return response, nil
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64<<10))
	_ = response.Body.Close()
	return t.base.RoundTrip(withToken(request, body, fresh))
}

// withToken is a copy of the request with the token as its only Authorization, whatever its
// case: a RoundTripper must not change the request it was given.
func withToken(request *http.Request, body io.ReadCloser, token string) *http.Request {
	out := request.Clone(request.Context())
	out.Body = body
	out.Header.Del("Authorization")
	out.Header.Set("Authorization", "Bearer "+token)
	return out
}

func replayBody(request *http.Request) (io.ReadCloser, bool) {
	if request.Body == nil || request.Body == http.NoBody {
		return request.Body, true
	}
	if request.GetBody == nil {
		return nil, false
	}
	body, err := request.GetBody()
	return body, err == nil
}

func closeBody(request *http.Request) { closeReader(request.Body) }

func closeReader(body io.ReadCloser) {
	if body != nil {
		_ = body.Close()
	}
}
