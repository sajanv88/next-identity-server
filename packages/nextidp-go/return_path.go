package nextidp

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
)

// What sign-in takes from the browser, each by the npm and Python packages' rules.

// maxReturnPath is the longest return path taken: a long search URL fits, and anything longer
// is refused before it's parsed.
const maxReturnPath = 8 << 10

// safePath is a path of this app, or false. Where a sign-in returns to comes from the browser,
// so anything that could lead to another site is refused: //evil.example, /\evil.example,
// https://..., javascript:... and control characters.
func safePath(value string) (string, bool) {
	if len(value) > maxReturnPath || !strings.HasPrefix(value, "/") ||
		len(value) > 1 && (value[1] == '/' || value[1] == '\\') ||
		strings.Contains(value, `\`) || strings.ContainsFunc(value, isControl) {
		return "", false
	}
	u, err := url.Parse(value)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil {
		return "", false
	}
	// Dot segments are removed here, by RFC 3986 5.2.4, not by url.ResolveReference, whose
	// handling of empty segments differs between Go releases.
	path := removeDotSegments(u.EscapedPath())
	// Checked again once normalised: /.//host and /a/..//host become //host here.
	if strings.HasPrefix(path, "//") {
		return "", false
	}
	if u.RawQuery != "" {
		path += "?" + u.RawQuery
	}
	if u.Fragment != "" {
		path += "#" + u.EscapedFragment()
	}
	return path, true
}

func isControl(r rune) bool { return r < 0x20 || r == 0x7f }

// removeDotSegments is RFC 3986 5.2.4, as a browser's URL parser applies it: empty segments
// are kept, so /a/..//host is //host. One pass, appending to and cutting one buffer.
func removeDotSegments(input string) string {
	output := make([]byte, 0, len(input))
	dropLast := func() {
		if at := lastSlash(output); at >= 0 {
			output = output[:at]
		} else {
			output = output[:0]
		}
	}
	for input != "" {
		switch {
		case strings.HasPrefix(input, "../"):
			input = input[3:]
		case strings.HasPrefix(input, "./"):
			input = input[2:]
		case strings.HasPrefix(input, "/./"):
			input = input[2:]
		case input == "/.":
			input = "/"
		case strings.HasPrefix(input, "/../"):
			input = input[3:]
			dropLast()
		case input == "/..":
			input = "/"
			dropLast()
		case input == "." || input == "..":
			input = ""
		default:
			end := strings.IndexByte(input[1:], '/')
			if end < 0 {
				output = append(output, input...)
				input = ""
			} else {
				output = append(output, input[:end+1]...)
				input = input[end+1:]
			}
		}
	}
	return string(output)
}

func lastSlash(b []byte) int {
	for at := len(b) - 1; at >= 0; at-- {
		if b[at] == '/' {
			return at
		}
	}
	return -1
}

var prompts = []string{"login", "consent", "select_account", "create"}

// promptFrom is prompt when every value in it is login, consent, select_account or create,
// each once; else "". none isn't allowed: its errors would need handling here.
func promptFrom(value string) string {
	values := strings.Fields(value)
	if len(values) == 0 {
		return ""
	}
	var kept []string
	for _, each := range values {
		if !slices.Contains(prompts, each) {
			return ""
		}
		if !slices.Contains(kept, each) {
			kept = append(kept, each)
		}
	}
	return strings.Join(kept, " ")
}

// maxLoginHint is the longest an email address may be (RFC 5321).
const maxLoginHint = 254

// loginHintFrom is login_hint as an app may pass it on: one line, no longer than an email
// address; else "".
func loginHintFrom(value string) string {
	hint := strings.TrimSpace(value)
	if hint == "" || len([]rune(hint)) > maxLoginHint || strings.ContainsFunc(hint, unicode.IsControl) {
		return ""
	}
	return hint
}

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// organizationFrom is organization: a UUID, lowercased, as Next-Identity Server keeps
// organizations; else "".
func organizationFrom(value string) string {
	organization := strings.TrimSpace(value)
	if !uuidPattern.MatchString(organization) {
		return ""
	}
	return strings.ToLower(organization)
}

const (
	maxUILocales      = 10
	maxLanguageTagLen = 35
)

var languageTag = regexp.MustCompile(`^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$`)

// uiLocalesFrom is ui_locales: up to 10 tags shaped like nl or nl-BE, space-separated, each
// once; anything else and "".
func uiLocalesFrom(tags []string) string {
	var kept []string
	for _, tag := range tags {
		if tag == "" {
			continue
		}
		if len(tag) > maxLanguageTagLen || !languageTag.MatchString(tag) {
			return ""
		}
		kept = append(kept, tag)
	}
	if len(kept) == 0 || len(kept) > maxUILocales {
		return ""
	}
	var unique []string
	for _, tag := range kept {
		if !slices.Contains(unique, tag) {
			unique = append(unique, tag)
		}
	}
	return strings.Join(unique, " ")
}
