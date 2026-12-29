package management_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/management"
)

const (
	userID  = fakeissuer.ManagedUserID
	orgID   = fakeissuer.OrganizationID
	groupID = fakeissuer.GroupID
)

var ctx = context.Background()

func setup(t *testing.T, opts ...management.Option) (*management.Client, *fakeissuer.Issuer) {
	t.Helper()
	issuer := fakeissuer.New(t)
	client, err := management.New(config(issuer), opts...)
	if err != nil {
		t.Fatal(err)
	}
	return client, issuer
}

func config(issuer *fakeissuer.Issuer) nextidp.Config {
	return nextidp.Config{Issuer: issuer.URL, ClientID: fakeissuer.ClientID, ClientSecret: fakeissuer.ClientSecret}
}

func scopesAsked(issuer *fakeissuer.Issuer) []string {
	var scopes []string
	for _, form := range issuer.TokenForms {
		scopes = append(scopes, form.Get("scope"))
	}
	return scopes
}

func refusal(t *testing.T, err error) *management.Error {
	t.Helper()
	var e *management.Error
	if !errors.As(err, &e) {
		t.Fatalf("not a management error: %v", err)
	}
	return e
}

func misconfigured(t *testing.T, err error) {
	t.Helper()
	var e *nextidp.Error
	if !errors.As(err, &e) || e.Code != nextidp.CodeMisconfigured {
		t.Fatalf("not misconfigured: %v", err)
	}
}

type sent struct {
	Method string
	Path   string
	Body   map[string]any
}

func sentOf(calls []fakeissuer.ManagementCall) []sent {
	var all []sent
	for _, call := range calls {
		all = append(all, sent{call.Method, call.Path, call.Body})
	}
	return all
}

func TestAnIssuerWithATrailingSlashFindsTheManagementAPI(t *testing.T) {
	issuer := fakeissuer.New(t)
	settings := config(issuer)
	settings.Issuer += "/"
	client, err := management.New(settings)
	if err != nil {
		t.Fatal(err)
	}
	if user, err := client.FindUser(ctx, management.ByEmail("ada@example.com")); err != nil || user.ID != userID {
		t.Fatalf("%v %+v", err, user)
	}
	if resource := issuer.TokenForm(0).Get("resource"); resource != issuer.URL+management.Path {
		t.Fatalf("token asked for %q", resource)
	}
}

func TestFindUserAsksForTheReadScopeForTheManagementAPI(t *testing.T) {
	client, issuer := setup(t)
	user, err := client.FindUser(ctx, management.ByEmail("ada@example.com"))
	if err != nil || user.ID != userID || user.Email != "ada@example.com" {
		t.Fatalf("%v %+v", err, user)
	}
	form := issuer.TokenForm(0)
	if form.Get("scope") != management.ScopeUsersRead || form.Get("resource") != issuer.URL+management.Path {
		t.Fatalf("token asked with %v", form)
	}
	call := issuer.Management.Calls()[0]
	if call.Method != http.MethodGet || call.Path != "/users" || call.Query.Get("email") != "ada@example.com" {
		t.Fatalf("%+v", call)
	}

	issuer.Management.Answer("/users", http.StatusNotFound, map[string]any{"error": "not_found"})
	if user, err := client.FindUser(ctx, management.ByID(userID)); err != nil || user != nil {
		t.Fatalf("%v %+v", err, user)
	}
	if len(issuer.TokenForms) != 1 {
		t.Fatalf("%d tokens asked for", len(issuer.TokenForms))
	}
	misconfigured(t, func() error { _, err := client.FindUser(ctx, management.Lookup{}); return err }())
}

func TestChangesAreAskedForWithTheManageScopeAndWait(t *testing.T) {
	client, issuer := setup(t)
	until := time.Date(2027, 1, 3, 0, 0, 0, 0, time.FixedZone("CET", 3600))
	request, err := client.Disable(ctx, userID, management.Until(until), management.Reason("Chargeback"))
	if err != nil || request.Status != management.RequestPending || request.Action != management.ActionDisable {
		t.Fatalf("%v %+v", err, request)
	}
	if !request.CreatedAt.Equal(time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)) || request.DecidedAt != nil || request.Until != nil {
		t.Fatalf("%+v", request)
	}
	if _, err := client.SignOut(ctx, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Enable(ctx, userID); err != nil {
		t.Fatal(err)
	}
	want := []sent{
		{"POST", "/users/disable", map[string]any{"userId": userID, "until": "2027-01-02T23:00:00.000Z", "reason": "Chargeback"}},
		{"POST", "/users/sign-out", map[string]any{"userId": userID}},
		{"POST", "/users/enable", map[string]any{"userId": userID}},
	}
	if got := sentOf(issuer.Management.Calls()); !reflect.DeepEqual(got, want) {
		t.Fatalf("%v", got)
	}
	if got := scopesAsked(issuer); !slices.Equal(got, []string{management.ScopeUsersManage}) {
		t.Fatalf("%v", got)
	}
}

func TestRequestsAreCheckedBackOnOrListedByStatusAccountAndTime(t *testing.T) {
	client, issuer := setup(t)
	request, err := client.Request(ctx, "req-9")
	if err != nil || request.ID != "req-9" {
		t.Fatalf("%v %+v", err, request)
	}
	issuer.Management.Answer("/requests/gone", http.StatusNotFound, map[string]any{"error": "not_found"})
	if request, err := client.Request(ctx, "gone"); err != nil || request != nil {
		t.Fatalf("%v %+v", err, request)
	}

	page, err := client.Requests(ctx, management.RequestFilter{
		Status: management.RequestApproved,
		UserID: userID,
		Since:  time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC),
		Page:   2,
	})
	if err != nil || page.Total != 1 || page.Requests[0].ID != "req-1" {
		t.Fatalf("%v %+v", err, page)
	}
	calls := issuer.Management.Calls()
	listed := calls[len(calls)-1]
	if listed.Path != "/requests" || listed.Query.Encode() != "page=2&since=2026-12-01T00%3A00%3A00.000Z&status=approved&userId="+userID {
		t.Fatalf("%+v", listed)
	}
	if _, err := client.Requests(ctx, management.RequestFilter{}); err != nil {
		t.Fatal(err)
	}
	calls = issuer.Management.Calls()
	if query := calls[len(calls)-1].Query; len(query) != 0 {
		t.Fatalf("%v", query)
	}
}

func TestRefusalsNameWhatTheAPIRefusedWithoutTheToken(t *testing.T) {
	client, issuer := setup(t)
	issuer.Management.Answer("/users/enable", http.StatusConflict, map[string]any{"error": "disabled_by_admin", "error_description": "An admin disabled it."})
	_, err := client.Enable(ctx, userID)
	e := refusal(t, err)
	if e.Code != management.CodeRefused || e.Refusal != management.RefusalDisabledByAdmin || e.Status != http.StatusConflict {
		t.Fatalf("%+v", e)
	}
	if !strings.Contains(err.Error(), "An admin disabled it.") || strings.Contains(err.Error(), issuer.Management.Calls()[0].Token) {
		t.Fatal(err)
	}
	if !management.IsRefusal(err, management.RefusalDisabledByAdmin) || management.IsRefusal(err, management.RefusalNotFound) {
		t.Fatal("IsRefusal")
	}

	issuer.Management.Answer("/users/sign-out", http.StatusTooManyRequests, map[string]any{"error": "too_many_pending"})
	_, err = client.SignOut(ctx, userID)
	if e := refusal(t, err); e.Refusal != management.RefusalTooManyPending {
		t.Fatalf("%+v", e)
	}
	issuer.Management.Answer("/users/sign-out", http.StatusBadGateway, "not json")
	_, err = client.SignOut(ctx, userID)
	if e := refusal(t, err); e.Refusal != "http_502" {
		t.Fatalf("%+v", e)
	}
}

func TestATokenTheAPIRefusesIsRenewedOnce(t *testing.T) {
	client, issuer := setup(t)
	if _, err := client.SignOut(ctx, userID); err != nil {
		t.Fatal(err)
	}
	first := issuer.Management.Calls()[0].Token
	issuer.Management.Refuse(first)
	if _, err := client.SignOut(ctx, userID); err != nil {
		t.Fatal(err)
	}
	calls := issuer.Management.Calls()
	if len(issuer.TokenForms) != 2 || calls[len(calls)-1].Token == first {
		t.Fatalf("%d tokens, last %s", len(issuer.TokenForms), calls[len(calls)-1].Token)
	}

	issuer.Management.RefuseEveryToken = true
	_, err := client.SignOut(ctx, userID)
	if e := refusal(t, err); e.Refusal != management.RefusalInvalidToken {
		t.Fatalf("%+v", e)
	}
	if len(issuer.TokenForms) != 3 {
		t.Fatalf("%d tokens", len(issuer.TokenForms))
	}
}

func TestNoAnswerAndAMissingSettingAreSaidSo(t *testing.T) {
	client, issuer := setup(t)
	if _, err := client.FindUser(ctx, management.ByID(userID)); err != nil {
		t.Fatal(err)
	}
	issuer.Management.Hangup = true
	_, err := client.FindUser(ctx, management.ByID(userID))
	if e := refusal(t, err); e.Code != management.CodeUnavailable || strings.Contains(err.Error(), issuer.URL) {
		t.Fatalf("%v", err)
	}

	_, err = management.New(nextidp.Config{Issuer: issuer.URL, ClientID: fakeissuer.ClientID})
	misconfigured(t, err)
	_, err = management.New(config(issuer), management.URL("ftp://example.com/x"))
	misconfigured(t, err)
	_, err = management.New(config(issuer), management.URL("http://api.example.com/management"))
	misconfigured(t, err)
	allowed := config(issuer)
	allowed.AllowHTTP = true
	if _, err := management.New(allowed, management.URL("http://api.example.com/management")); err != nil {
		t.Fatal(err)
	}
}

func TestAnotherURLAndHTTPClientAreUsed(t *testing.T) {
	issuer := fakeissuer.New(t)
	used := 0
	client, err := management.New(config(issuer),
		management.URL(issuer.URL+management.Path+"/"),
		management.HTTPClient(&http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			used++
			return http.DefaultTransport.RoundTrip(r)
		})}),
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.Request(ctx, "req-2"); err != nil || used != 1 {
		t.Fatalf("%v, used %d", err, used)
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestOrganizationsAreManagedWithTheManageScopeNamingWhoAsked(t *testing.T) {
	client, issuer := setup(t)
	orgs := client.Organizations()
	made, err := orgs.Create(ctx, management.NewOrganization{ID: orgID, Name: "Acme", Domains: []string{"acme.example"}}, management.ActingUser("platform-user-7"))
	if err != nil || made.Domains[0].Record.Name != "_next-identity.acme.example" {
		t.Fatalf("%v %+v", err, made)
	}
	first := issuer.Management.Calls()[0]
	if first.Path != "/organizations" || !slices.Equal(first.ActingUser, []string{"platform-user-7"}) ||
		!reflect.DeepEqual(first.Body, map[string]any{"id": orgID, "name": "Acme", "domains": []any{"acme.example"}}) {
		t.Fatalf("%+v", first)
	}

	if _, err := orgs.Rename(ctx, orgID, "Acme Inc."); err != nil {
		t.Fatal(err)
	}
	if _, err := orgs.SetDomains(ctx, orgID, []string{"acme.example", "acme.test"}); err != nil {
		t.Fatal(err)
	}
	if check, err := orgs.VerifyDomains(ctx, orgID); err != nil || len(check.Missing) != 0 || check.Organization.ID != orgID {
		t.Fatalf("%v %+v", err, check)
	}
	if got, err := orgs.Get(ctx, orgID); err != nil || got.ID != orgID {
		t.Fatalf("%v %+v", err, got)
	}
	on := true
	settled, err := orgs.Settings(ctx, orgID, management.Settings{RequireSSO: &on, RequireTwoFactor: &on})
	if err != nil || !settled.RequireSSO || !settled.RequireTwoFactor {
		t.Fatalf("%v %+v", err, settled)
	}
	link, err := orgs.SetupLink(ctx, orgID, management.ActingUser("platform-user-7"))
	if err != nil || link.URL != issuer.URL+"/setup?token=nsl_x" || !link.ExpiresAt.Equal(time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("%v %+v", err, link)
	}
	if ended, err := orgs.EndSetupLinks(ctx, orgID); err != nil || ended != 2 {
		t.Fatalf("%v %d", err, ended)
	}
	if deleted, err := orgs.Delete(ctx, orgID); err != nil || !deleted {
		t.Fatalf("%v %v", err, deleted)
	}
	at := "/organizations/" + orgID
	want := []sent{
		{"POST", at + "/rename", map[string]any{"name": "Acme Inc."}},
		{"POST", at + "/domains", map[string]any{"domains": []any{"acme.example", "acme.test"}}},
		{"POST", at + "/verify-domains", map[string]any{}},
		{"GET", at, nil},
		{"POST", at + "/settings", map[string]any{"requireSso": true, "requireTwoFactor": true}},
		{"POST", at + "/setup-link", map[string]any{}},
		{"POST", at + "/setup-link/end", map[string]any{}},
		{"POST", at + "/delete", map[string]any{}},
	}
	calls := issuer.Management.Calls()
	if got := sentOf(calls[1:]); !reflect.DeepEqual(got, want) {
		t.Fatalf("%v", got)
	}
	if calls[1].ActingUser != nil {
		t.Fatalf("%v", calls[1].ActingUser)
	}
	if got := scopesAsked(issuer); !slices.Equal(got, []string{management.ScopeOrganizationsManage}) {
		t.Fatalf("%v", got)
	}

	if _, err := orgs.SetupLink(ctx, orgID, management.DirectorySync()); err != nil {
		t.Fatal(err)
	}
	scopes := strings.Fields(scopesAsked(issuer)[len(issuer.TokenForms)-1])
	if !slices.Equal(scopes, []string{management.ScopeOrganizationsDirectory, management.ScopeOrganizationsManage}) {
		t.Fatalf("%v", scopes)
	}
}

func TestAnOrganizationOrAccountItDoesntHaveReadsAsNone(t *testing.T) {
	client, issuer := setup(t)
	orgs := client.Organizations()
	missing := map[string]any{"error": "not_found"}
	at := "/organizations/" + orgID
	issuer.Management.Answer(at, http.StatusNotFound, missing)
	if got, err := orgs.Get(ctx, orgID); err != nil || got != nil {
		t.Fatalf("%v %+v", err, got)
	}
	issuer.Management.Answer(at+"/delete", http.StatusNotFound, missing)
	if deleted, err := orgs.Delete(ctx, orgID); err != nil || deleted {
		t.Fatalf("%v %v", err, deleted)
	}
	issuer.Management.Answer(at+"/accounts/lookup", http.StatusNotFound, missing)
	if account, err := orgs.FindAccount(ctx, orgID, management.ByEmail("bo@elsewhere.example")); err != nil || account != nil {
		t.Fatalf("%v %+v", err, account)
	}
	issuer.Management.Answer(at+"/accounts", http.StatusNotFound, missing)
	_, err := orgs.Accounts(ctx, orgID)
	if !management.IsRefusal(err, management.RefusalNotFound) {
		t.Fatal(err)
	}
}

func TestManagedAccountsAreActedOnAtOnceWithTheAccountsScope(t *testing.T) {
	client, issuer := setup(t)
	orgs := client.Organizations()
	page, err := orgs.Accounts(ctx, orgID, management.Page(2))
	if err != nil || page.Accounts[0].Email != "ada@acme.example" {
		t.Fatalf("%v %+v", err, page)
	}
	if account, err := orgs.FindAccount(ctx, orgID, management.ByID(userID)); err != nil || account.ID != userID {
		t.Fatalf("%v %+v", err, account)
	}
	calls := issuer.Management.Calls()
	if calls[0].Query.Get("page") != "2" || calls[1].Query.Get("id") != userID {
		t.Fatalf("%v %v", calls[0].Query, calls[1].Query)
	}

	acting := management.ActingUser("platform-user-7")
	until := time.Date(2027, 1, 3, 0, 0, 0, 0, time.UTC)
	if _, err := orgs.SignOut(ctx, orgID, userID, acting); err != nil {
		t.Fatal(err)
	}
	if _, err := orgs.Disable(ctx, orgID, userID, management.Until(until), management.Reason("Left"), acting); err != nil {
		t.Fatal(err)
	}
	if _, err := orgs.Enable(ctx, orgID, userID, acting); err != nil {
		t.Fatal(err)
	}
	if account, err := orgs.ResetTwoFactor(ctx, orgID, userID, acting); err != nil || account.Status != management.StatusActive {
		t.Fatalf("%v %+v", err, account)
	}
	at := "/organizations/" + orgID + "/accounts"
	want := []sent{
		{"POST", at + "/sign-out", map[string]any{"userId": userID}},
		{"POST", at + "/disable", map[string]any{"userId": userID, "until": "2027-01-03T00:00:00.000Z", "reason": "Left"}},
		{"POST", at + "/enable", map[string]any{"userId": userID}},
		{"POST", at + "/reset-two-factor", map[string]any{"userId": userID}},
	}
	calls = issuer.Management.Calls()
	if got := sentOf(calls[2:]); !reflect.DeepEqual(got, want) {
		t.Fatalf("%v", got)
	}
	for _, call := range calls[2:] {
		if !slices.Equal(call.ActingUser, []string{"platform-user-7"}) {
			t.Fatalf("%+v", call)
		}
	}
	if got := scopesAsked(issuer); !slices.Equal(got, []string{management.ScopeOrganizationsAccounts}) {
		t.Fatalf("%v", got)
	}
}

func TestOrganizationRefusalsAndAnActingUserItCouldntSend(t *testing.T) {
	client, issuer := setup(t)
	orgs := client.Organizations()
	issuer.Management.Answer("/organizations", http.StatusForbidden, map[string]any{"error": "not_the_platform", "error_description": "Not the platform."})
	_, err := orgs.Create(ctx, management.NewOrganization{ID: orgID, Name: "Acme"})
	if e := refusal(t, err); e.Refusal != management.RefusalNotThePlatform || e.Status != http.StatusForbidden {
		t.Fatalf("%+v", e)
	}
	issuer.Management.Answer("/organizations/"+orgID+"/accounts/enable", http.StatusConflict, map[string]any{"error": "disabled_elsewhere"})
	_, err = orgs.Enable(ctx, orgID, userID)
	if !management.IsRefusal(err, management.RefusalDisabledElsewhere) {
		t.Fatal(err)
	}
	before := len(issuer.Management.Calls())
	for _, user := range []string{"ada\r\nx-evil: 1", strings.Repeat("a", 201)} {
		_, err = orgs.SignOut(ctx, orgID, userID, management.ActingUser(user))
		misconfigured(t, err)
	}
	if len(issuer.Management.Calls()) != before {
		t.Fatal("a call was sent")
	}
}

func TestDirectorySyncIsReadAndChangedWithTheDirectoryScope(t *testing.T) {
	client, issuer := setup(t)
	orgs := client.Organizations()
	directory, err := orgs.Directory(ctx, orgID)
	if err != nil || directory.URL != issuer.Management.SCIMURL() || directory.Token != nil {
		t.Fatalf("%v %+v", err, directory)
	}
	token, err := orgs.DirectoryToken(ctx, orgID, management.ActingUser("platform-user-7"))
	if err != nil || token.Token != "scim_x" || token.URL != issuer.Management.SCIMURL() {
		t.Fatalf("%v %+v", err, token)
	}
	if revoked, err := orgs.RevokeDirectoryToken(ctx, orgID); err != nil || !revoked {
		t.Fatalf("%v %v", err, revoked)
	}
	at := "/organizations/" + orgID + "/scim"
	calls := issuer.Management.Calls()
	if calls[0].Method != "GET" || calls[0].Path != at || calls[1].Path != at+"/token" || calls[2].Path != at+"/token/revoke" {
		t.Fatalf("%v", sentOf(calls))
	}
	if !slices.Equal(calls[1].ActingUser, []string{"platform-user-7"}) || calls[2].ActingUser != nil {
		t.Fatalf("%v %v", calls[1].ActingUser, calls[2].ActingUser)
	}
	if got := scopesAsked(issuer); !slices.Equal(got, []string{management.ScopeOrganizationsDirectory}) {
		t.Fatalf("%v", got)
	}
	issuer.Management.Answer(at, http.StatusNotFound, map[string]any{"error": "not_found"})
	if directory, err := orgs.Directory(ctx, orgID); err != nil || directory != nil {
		t.Fatalf("%v %+v", err, directory)
	}
}

func TestANewDirectoryTokenIsNeverPrintedOrLogged(t *testing.T) {
	client, _ := setup(t)
	token, err := client.Organizations().DirectoryToken(ctx, orgID)
	if err != nil {
		t.Fatal(err)
	}
	var logged bytes.Buffer
	slog.New(slog.NewTextHandler(&logged, nil)).Info("made", "token", token, "value", *token)
	for _, shown := range []string{
		fmt.Sprint(token), fmt.Sprint(*token), fmt.Sprintf("%+v", *token), fmt.Sprintf("%#v", *token),
		token.String(), logged.String(),
	} {
		if strings.Contains(shown, "scim_x") || !strings.Contains(shown, "api/auth/scim/v2") {
			t.Fatalf("shown as %q", shown)
		}
	}
}

func TestASetupLinkIsNeverPrintedOrLogged(t *testing.T) {
	client, _ := setup(t)
	link, err := client.Organizations().SetupLink(ctx, orgID)
	if err != nil || !strings.Contains(link.URL, "nsl_x") {
		t.Fatalf("%v %+v", err, link)
	}
	var logged bytes.Buffer
	slog.New(slog.NewTextHandler(&logged, nil)).Info("made", "link", link, "value", *link)
	for _, shown := range []string{
		fmt.Sprint(link), fmt.Sprint(*link), fmt.Sprintf("%+v", *link), fmt.Sprintf("%#v", *link),
		link.String(), logged.String(),
	} {
		if strings.Contains(shown, "nsl_x") || !strings.Contains(shown, "/setup?[hidden]") {
			t.Fatalf("shown as %q", shown)
		}
	}
}

func TestARedirectIsNotFollowed(t *testing.T) {
	issuer := fakeissuer.New(t)
	reached := false
	elsewhere := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached = true }))
	t.Cleanup(elsewhere.Close)
	redirecting := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, elsewhere.URL+r.URL.Path, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(redirecting.Close)
	caller := &http.Client{}
	client, err := management.New(config(issuer), management.URL(redirecting.URL+management.Path), management.HTTPClient(caller))
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.Request(ctx, "req-2")
	if refused := refusal(t, err); refused.Status != http.StatusTemporaryRedirect || reached || caller.CheckRedirect != nil {
		t.Fatalf("%+v, reached %v", refused, reached)
	}
}

func TestDirectoryGroupsAreReadWithTheAccountsScope(t *testing.T) {
	client, issuer := setup(t)
	orgs := client.Organizations()
	page, err := orgs.Groups(ctx, orgID, management.Page(2))
	if err != nil || page.Groups[0].Name != "Engineering" || page.Groups[0].ExternalID != "ext-engineering" || page.Groups[0].Members != 3 {
		t.Fatalf("%v %+v", err, page)
	}
	if calls := issuer.Management.Calls(); calls[0].Path != "/organizations/"+orgID+"/groups" || calls[0].Query.Get("page") != "2" {
		t.Fatalf("%+v", calls[0])
	}
	members, err := orgs.GroupMembers(ctx, orgID, groupID)
	if err != nil || members.Accounts[0].Email != "ada@acme.example" || members.Group.ID != groupID {
		t.Fatalf("%v %+v", err, members)
	}
	groups, found, err := orgs.AccountGroups(ctx, orgID, userID)
	if err != nil || !found || len(groups) != 1 || groups[0].ID != groupID {
		t.Fatalf("%v %v %+v", err, found, groups)
	}
	at := "/organizations/" + orgID
	calls := issuer.Management.Calls()
	if calls[1].Path != at+"/groups/"+groupID+"/members" || calls[2].Path != at+"/accounts/"+userID+"/groups" {
		t.Fatalf("%v", sentOf(calls))
	}
	if got := scopesAsked(issuer); !slices.Equal(got, []string{management.ScopeOrganizationsAccounts}) {
		t.Fatalf("%v", got)
	}

	missing := map[string]any{"error": "not_found"}
	issuer.Management.Answer(at+"/groups/"+groupID+"/members", http.StatusNotFound, missing)
	if members, err := orgs.GroupMembers(ctx, orgID, groupID); err != nil || members != nil {
		t.Fatalf("%v %+v", err, members)
	}
	issuer.Management.Answer(at+"/accounts/"+userID+"/groups", http.StatusNotFound, missing)
	if groups, found, err := orgs.AccountGroups(ctx, orgID, userID); err != nil || found || groups != nil {
		t.Fatalf("%v %v %+v", err, found, groups)
	}
	issuer.Management.Answer(at+"/groups", http.StatusNotFound, missing)
	if _, err := orgs.Groups(ctx, orgID); !management.IsRefusal(err, management.RefusalNotFound) {
		t.Fatal(err)
	}
}

func TestAnIDThatWouldMoveTheCallToAnotherPathIsRefused(t *testing.T) {
	client, issuer := setup(t)
	orgs := client.Organizations()
	for _, id := range []string{"", ".", ".."} {
		_, _, err := orgs.AccountGroups(ctx, orgID, id)
		misconfigured(t, err)
		_, err = orgs.GroupMembers(ctx, id, groupID)
		misconfigured(t, err)
		_, err = client.Request(ctx, id)
		misconfigured(t, err)
	}
	if _, err := client.Request(ctx, "a/../../users"); err != nil {
		t.Fatal(err)
	}
	calls := issuer.Management.Calls()
	if len(calls) != 1 || calls[0].Escaped != fakeissuer.ManagementPath+"/requests/a%2F..%2F..%2Fusers" {
		t.Fatalf("%v", sentOf(calls))
	}
}
