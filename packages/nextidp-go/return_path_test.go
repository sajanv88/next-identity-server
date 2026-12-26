package nextidp

import (
	"strings"
	"testing"
	"time"
)

func TestSafePath(t *testing.T) {
	cases := []struct{ value, want string }{
		{"/orders?page=2#top", "/orders?page=2#top"},
		{"/a/../b", "/b"},
		{"/with space", "/with%20space"},
		{"/%2e%2e//evil.example/login", "/%2e%2e//evil.example/login"},
		{"//evil.example", ""},
		{`/\evil.example`, ""},
		{"https://evil.example", ""},
		{"javascript:alert(1)", ""},
		{"/line\nbreak", ""},
		{"/tab\there", ""},
		// GHSA-5v47-8g5f-9wqx: these become //evil.example once normalised.
		{"/.//evil.example/login", ""},
		{"/a/..//evil.example/login", ""},
		{"/a/./b/../..//evil.example", ""},
		{"relative", ""},
		{"", ""},
		{"/%zz", ""},
	}
	for _, c := range cases {
		got, ok := safePath(c.value)
		if got != c.want || ok != (c.want != "") {
			t.Errorf("safePath(%q) = %q, %v; want %q", c.value, got, ok, c.want)
		}
	}
}

func TestRemoveDotSegments(t *testing.T) {
	// RFC 3986 5.4's examples, and the empty segments a browser keeps.
	cases := map[string]string{
		"/a/b/c/./../../g":   "/a/g",
		"mid/content=5/../6": "mid/6",
		"/./g":               "/g",
		"/../g":              "/g",
		"/g/.":               "/g/",
		"/g/..":              "/",
		"/a/..//evil":        "//evil",
		"/.//evil":           "//evil",
		"/a//b/../c":         "/a//c",
		"/%2e%2e/x":          "/%2e%2e/x",
		"":                   "",
	}
	for in, want := range cases {
		if got := removeDotSegments(in); got != want {
			t.Errorf("removeDotSegments(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestALongReturnPathIsRefusedAtOnceAndAShortOneKept(t *testing.T) {
	long := "/search?q=" + strings.Repeat("a", maxReturnPath-len("/search?q="))
	if got, ok := safePath(long); !ok || got != long {
		t.Fatal("a long search URL within the limit was refused")
	}
	if _, ok := safePath(long + "a"); ok {
		t.Fatal("a return path past the limit was taken")
	}
	huge := strings.Repeat("/a", 1<<19)
	started := time.Now()
	removeDotSegments(huge)
	if took := time.Since(started); took > time.Second {
		t.Fatalf("1 MB of segments took %v: removing dot segments isn't linear", took)
	}
}

func TestPromptFrom(t *testing.T) {
	cases := map[string]string{
		"login":                  "login",
		"login consent login":    "login consent",
		" select_account create": "select_account create",
		"none":                   "",
		"login none":             "",
		"":                       "",
		"LOGIN":                  "",
	}
	for value, want := range cases {
		if got := promptFrom(value); got != want {
			t.Errorf("promptFrom(%q) = %q, want %q", value, got, want)
		}
	}
}

func TestLoginHintFrom(t *testing.T) {
	cases := map[string]string{
		"  pat@example.com ":     "pat@example.com",
		"":                       "",
		"   ":                    "",
		"pat@example.com\nx":     "",
		"pat\u0085@example.com":  "",
		strings.Repeat("a", 254): strings.Repeat("a", 254),
		strings.Repeat("a", 255): "",
		strings.Repeat("é", 254): strings.Repeat("é", 254),
	}
	for value, want := range cases {
		if got := loginHintFrom(value); got != want {
			t.Errorf("loginHintFrom(%q) = %q, want %q", value, got, want)
		}
	}
}

func TestUILocalesFrom(t *testing.T) {
	cases := []struct {
		tags []string
		want string
	}{
		{[]string{"nl-BE", "nl", "nl-BE", "en"}, "nl-BE nl en"},
		{[]string{"", "ta"}, "ta"},
		{[]string{"nl", "not a tag"}, ""},
		{[]string{"x"}, ""},
		{[]string{"nl-<script>"}, ""},
		{strings.Fields("a1 b"), ""},
		{strings.Fields("aa ab ac ad ae af ag ah ai aj ak"), ""},
		{nil, ""},
	}
	for _, c := range cases {
		if got := uiLocalesFrom(c.tags); got != c.want {
			t.Errorf("uiLocalesFrom(%q) = %q, want %q", c.tags, got, c.want)
		}
	}
}

func TestOrganizationFrom(t *testing.T) {
	cases := map[string]string{
		" 0F8FAD5B-D9CB-469F-A165-70867728950E ": "0f8fad5b-d9cb-469f-a165-70867728950e",
		"0f8fad5b-d9cb-469f-a165-70867728950":    "",
		"acme":                                   "",
		"0f8fad5b-d9cb-469f-a165-70867728950e/x": "",
	}
	for value, want := range cases {
		if got := organizationFrom(value); got != want {
			t.Errorf("organizationFrom(%q) = %q, want %q", value, got, want)
		}
	}
}
