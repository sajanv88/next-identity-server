package nextidp

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Every request nextidp makes to the auth server. Reads (discovery, keys) are retried on
// network errors and 5xx; posts to the token and introspection endpoints never are: a
// refresh token is rotated by the first request that reaches the server.

const (
	requestTimeout = 10 * time.Second
	maxAnswerBytes = 1 << 20
)

var readRetryDelays = []time.Duration{200 * time.Millisecond, 500 * time.Millisecond}

type answer struct {
	status int
	body   []byte
}

func (a answer) ok() bool { return a.status >= 200 && a.status < 300 }

// json decodes the answer's body into v.
func (a answer) json(v any) error { return json.Unmarshal(a.body, v) }

type httpClient struct {
	client  *http.Client
	timeout time.Duration
}

func newHTTPClient(client *http.Client) httpClient {
	if client == nil {
		client = &http.Client{Timeout: requestTimeout}
	}
	return httpClient{client: client, timeout: requestTimeout}
}

func (h httpClient) get(ctx context.Context, target string, header http.Header) (answer, error) {
	for attempt := 0; ; attempt++ {
		got, err := h.send(ctx, http.MethodGet, target, nil, header)
		retry := err != nil || got.status >= 500
		if !retry || attempt == len(readRetryDelays) {
			return got, err
		}
		select {
		case <-ctx.Done():
			return answer{}, bare(ctx.Err())
		case <-time.After(readRetryDelays[attempt]):
		}
	}
}

func (h httpClient) postForm(ctx context.Context, target string, form url.Values, header http.Header) (answer, error) {
	if header == nil {
		header = http.Header{}
	}
	header.Set("Content-Type", "application/x-www-form-urlencoded")
	return h.send(ctx, http.MethodPost, target, strings.NewReader(form.Encode()), header)
}

func (h httpClient) send(ctx context.Context, method, target string, body io.Reader, header http.Header) (answer, error) {
	ctx, cancel := context.WithTimeout(ctx, h.timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		return answer{}, errors.New("the request couldn't be made")
	}
	for name, values := range header {
		request.Header[name] = values
	}
	request.Header.Set("Accept", "application/json")
	response, err := h.client.Do(request)
	if err != nil {
		return answer{}, bare(err)
	}
	defer response.Body.Close()
	var buffer bytes.Buffer
	if _, err := io.Copy(&buffer, io.LimitReader(response.Body, maxAnswerBytes+1)); err != nil {
		return answer{}, bare(err)
	}
	if buffer.Len() > maxAnswerBytes {
		return answer{}, errors.New("the answer was too large")
	}
	return answer{status: response.StatusCode, body: buffer.Bytes()}, nil
}

// bare is a failed request as an error that holds only what kind of failure it was: a
// *url.Error carries the URL, and the request it wraps can carry an Authorization header
// with a client secret.
func bare(err error) error {
	var timeout interface{ Timeout() bool }
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout()) {
		return errors.New("the request timed out")
	}
	if errors.Is(err, context.Canceled) {
		return errors.New("the request was cancelled")
	}
	return errors.New("the request failed")
}

// basicAuth is RFC 6749 2.3.1: each part encoded before Basic, as the npm package does.
func basicAuth(clientID, clientSecret string) string {
	pair := encodeURIComponent(clientID) + ":" + encodeURIComponent(clientSecret)
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(pair))
}

// encodeURIComponent escapes as JavaScript's function of that name does.
func encodeURIComponent(value string) string {
	const unreserved = "-_.!~*'()"
	var out strings.Builder
	for i := 0; i < len(value); i++ {
		c := value[i]
		if 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9' || strings.IndexByte(unreserved, c) >= 0 {
			out.WriteByte(c)
			continue
		}
		out.WriteString("%" + strings.ToUpper(hex.EncodeToString([]byte{c})))
	}
	return out.String()
}
