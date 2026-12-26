package nextidp

import (
	"errors"
	"regexp"
	"strconv"
	"strings"
)

// The Cookie header in, Set-Cookie headers out. A value too big for one cookie is split across
// <name>.0, <name>.1, ..., as the npm and Python packages do.

const (
	cookieChunkSize = 3800
	maxCookieChunks = 10
)

var expiredCookie = regexp.MustCompile(`(?i);\s*Max-Age=0(?:;|$)`)

var errSessionTooBig = errors.New("the session is too big to keep in cookies")

// cookieJar is the cookies a request carries, in the order it sent them.
type cookieJar struct {
	names  []string
	values map[string]string
}

func (j cookieJar) get(name string) (string, bool) {
	value, ok := j.values[name]
	return value, ok
}

// parseCookies reads a Cookie header; of a name sent twice, the first is kept.
func parseCookies(header string) cookieJar {
	jar := cookieJar{values: map[string]string{}}
	for _, pair := range strings.Split(header, ";") {
		name, value, ok := strings.Cut(pair, "=")
		name = strings.TrimSpace(name)
		if !ok || name == "" {
			continue
		}
		if _, seen := jar.values[name]; seen {
			continue
		}
		value = strings.TrimSpace(value)
		if len(value) >= 2 && value[0] == '"' && value[len(value)-1] == '"' {
			value = value[1 : len(value)-1]
		}
		jar.names = append(jar.names, name)
		jar.values[name] = value
	}
	return jar
}

func (j cookieJar) header() string {
	pairs := make([]string, 0, len(j.names))
	for _, name := range j.names {
		pairs = append(pairs, name+"="+j.values[name])
	}
	return strings.Join(pairs, "; ")
}

type cookieOptions struct {
	secure bool
	maxAge int
	path   string
}

func serializeCookie(name, value string, o cookieOptions) string {
	path := o.path
	if path == "" {
		path = "/"
	}
	cookie := name + "=" + value + "; Path=" + path + "; Max-Age=" + strconv.Itoa(o.maxAge) + "; HttpOnly; SameSite=Lax"
	if o.secure {
		cookie += "; Secure"
	}
	return cookie
}

func (j cookieJar) chunkNames(name string) []string {
	var names []string
	for _, key := range j.names {
		if rest, ok := strings.CutPrefix(key, name+"."); ok && rest != "" && strings.Trim(rest, "0123456789") == "" {
			names = append(names, key)
		}
	}
	return names
}

// readCookie is a value writeCookie wrote: the one cookie, or its chunks joined in order.
func (j cookieJar) readCookie(name string) string {
	if whole := j.values[name]; whole != "" {
		return whole
	}
	var joined strings.Builder
	for index := range maxCookieChunks {
		part, ok := j.values[name+"."+strconv.Itoa(index)]
		if !ok {
			break
		}
		joined.WriteString(part)
	}
	return joined.String()
}

// writeCookie is the Set-Cookie headers that keep value under name, split if it's too big, and
// that expire what the request still holds under that name and the new value doesn't replace.
func (j cookieJar) writeCookie(name, value string, o cookieOptions) ([]string, error) {
	var headers []string
	written := map[string]bool{}
	if len(value) <= cookieChunkSize {
		headers = append(headers, serializeCookie(name, value, o))
		written[name] = true
	} else {
		count := (len(value) + cookieChunkSize - 1) / cookieChunkSize
		if count > maxCookieChunks {
			return nil, errSessionTooBig
		}
		for index := range count {
			chunk := name + "." + strconv.Itoa(index)
			end := min((index+1)*cookieChunkSize, len(value))
			headers = append(headers, serializeCookie(chunk, value[index*cookieChunkSize:end], o))
			written[chunk] = true
		}
	}
	expired := o
	expired.maxAge = 0
	for _, stale := range append([]string{name}, j.chunkNames(name)...) {
		if _, held := j.values[stale]; held && !written[stale] {
			headers = append(headers, serializeCookie(stale, "", expired))
		}
	}
	return headers, nil
}

// clearCookie is the Set-Cookie headers that expire name and every chunk of it the request holds.
func (j cookieJar) clearCookie(name string, o cookieOptions) []string {
	o.maxAge = 0
	headers := []string{serializeCookie(name, "", o)}
	for _, chunk := range j.chunkNames(name) {
		if chunk != name {
			headers = append(headers, serializeCookie(chunk, "", o))
		}
	}
	return headers
}

// applySetCookies is the Cookie header the rest of a request should see once setCookies apply.
func applySetCookies(header string, setCookies []string) string {
	jar := parseCookies(header)
	for _, line := range setCookies {
		pair, _, _ := strings.Cut(line, ";")
		name, value, ok := strings.Cut(pair, "=")
		if !ok || name == "" {
			continue
		}
		if expiredCookie.MatchString(line) {
			if _, held := jar.values[name]; held {
				delete(jar.values, name)
				jar.names = deleteName(jar.names, name)
			}
			continue
		}
		if _, held := jar.values[name]; !held {
			jar.names = append(jar.names, name)
		}
		jar.values[name] = value
	}
	return jar.header()
}

func deleteName(names []string, name string) []string {
	out := names[:0:0]
	for _, each := range names {
		if each != name {
			out = append(out, each)
		}
	}
	return out
}
