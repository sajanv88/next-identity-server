package nextidp

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

const testSecret = "a test secret that is at least thirty-two characters long"

func TestOpenWhatTheNpmPackageSealed(t *testing.T) {
	raw, err := os.ReadFile("testdata/sealed_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Secret  string `json:"secret"`
		Vectors []struct {
			Purpose string         `json:"purpose"`
			Payload map[string]any `json:"payload"`
			Sealed  string         `json:"sealed"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	s := newSealer([]string{file.Secret})
	for _, vector := range file.Vectors {
		opened := s.open(vector.Sealed, vector.Purpose, time.Now())
		if opened == nil {
			t.Fatalf("%s didn't open", vector.Purpose)
		}
		var payload map[string]any
		if err := json.Unmarshal(opened, &payload); err != nil {
			t.Fatal(err)
		}
		delete(payload, "iat")
		delete(payload, "exp")
		if !reflect.DeepEqual(payload, vector.Payload) {
			t.Errorf("%s: %v, want %v", vector.Purpose, payload, vector.Payload)
		}
		switch vector.Purpose {
		case purposeSession:
			if stored := parseStoredSession(opened); stored == nil || stored.RefreshToken != "rt" || stored.Profile == nil {
				t.Errorf("the session didn't parse: %+v", stored)
			}
		case purposeFlow:
			if flow := parseFlow(opened); flow == nil || flow.ReturnTo != "/after?x=1" {
				t.Errorf("the flow didn't parse: %+v", flow)
			}
		}
	}
}

func TestSealForOnePurposeAndNothingAlteredOrExpired(t *testing.T) {
	s := newSealer([]string{testSecret})
	now := time.Now()
	sealed, err := s.seal(map[string]any{"a": 1}, purposeFlow, now, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if opened := s.open(sealed, purposeFlow, now); !strings.Contains(string(opened), `"a":1`) {
		t.Fatalf("%s", opened)
	}
	if s.open(sealed, purposeSession, now) != nil {
		t.Error("opened for another purpose")
	}
	if s.open(sealed[:len(sealed)-3]+"AAA", purposeFlow, now) != nil {
		t.Error("opened an altered value")
	}
	if s.open(sealed, purposeFlow, now.Add(61*time.Second)) != nil {
		t.Error("opened an expired value")
	}
	parts := strings.Split(sealed, ".")
	for _, header := range []string{`{"alg":"dir","enc":"A128GCM"}`, `{"alg":"dir","enc":"A256GCM","zip":"DEF"}`, `{"alg":"none"}`} {
		parts[0] = b64(header)
		if s.open(strings.Join(parts, "."), purposeFlow, now) != nil {
			t.Errorf("opened with the header %s", header)
		}
	}
}

func TestSealWithTheFirstSecretAndOpenWithAny(t *testing.T) {
	now := time.Now()
	old, _ := newSealer([]string{testSecret}).seal(map[string]any{"a": 1}, "p", now, time.Minute)
	rotated := newSealer([]string{"a new secret that is at least thirty-two characters", testSecret})
	if rotated.open(old, "p", now) == nil {
		t.Error("a rotated sealer didn't open what the old secret sealed")
	}
	fresh, _ := rotated.seal(map[string]any{"a": 1}, "p", now, time.Minute)
	if newSealer([]string{testSecret}).open(fresh, "p", now) != nil {
		t.Error("sealed with a secret that isn't first")
	}
}

func TestParseCookiesKeepsTheFirstOfANameSentTwice(t *testing.T) {
	jar := parseCookies(`a=1; b="2"; a=3; =x; c`)
	if !reflect.DeepEqual(jar.values, map[string]string{"a": "1", "b": "2"}) || !slices.Equal(jar.names, []string{"a", "b"}) {
		t.Fatalf("%+v", jar)
	}
}

func TestSplitABigValueReadItBackAndExpireWhatItReplaces(t *testing.T) {
	big := strings.Repeat("x", cookieChunkSize*2+10)
	options := cookieOptions{secure: true, maxAge: 60}
	written, err := parseCookies("s=old").writeCookie("s", big, options)
	if err != nil {
		t.Fatal(err)
	}
	if got := namesOf(written); !slices.Equal(got, []string{"s.0", "s.1", "s.2", "s"}) {
		t.Fatalf("%v", got)
	}
	held := applySetCookies("", written)
	if parseCookies(held).readCookie("s") != big {
		t.Fatal("the chunks didn't read back whole")
	}
	small, _ := parseCookies(held).writeCookie("s", "new", options)
	if !strings.HasPrefix(small[0], "s=new; Path=/; Max-Age=60; HttpOnly; SameSite=Lax; Secure") {
		t.Fatal(small[0])
	}
	stale := namesOf(small[1:])
	slices.Sort(stale)
	if !slices.Equal(stale, []string{"s.0", "s.1", "s.2"}) {
		t.Fatalf("%v", stale)
	}
	if _, err := parseCookies("").writeCookie("s", strings.Repeat("x", cookieChunkSize*maxCookieChunks+1), options); err == nil {
		t.Fatal("a value past ten chunks")
	}
}

func TestClearEveryChunkTheBrowserHolds(t *testing.T) {
	cleared := parseCookies("s.0=a; s.1=b; other=c; s.x=d").clearCookie("s", cookieOptions{})
	if got := namesOf(cleared); !slices.Equal(got, []string{"s", "s.0", "s.1"}) {
		t.Fatalf("%v", got)
	}
	for _, line := range cleared {
		if !strings.Contains(line, "Max-Age=0") {
			t.Fatal(line)
		}
	}
}

func namesOf(lines []string) []string {
	var names []string
	for _, line := range lines {
		name, _, _ := strings.Cut(line, "=")
		names = append(names, name)
	}
	return names
}

func b64(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
