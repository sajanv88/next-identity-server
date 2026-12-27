package management

import (
	"context"
	"net/http"
)

// Organizations is the organization API, for the platform's own client. Another client, or
// any client before an admin chooses the platform on the auth server's Organizations screen,
// is refused with [RefusalNotThePlatform]. An organization the platform didn't create reads as
// none. Account calls act at once, and only on accounts the organization manages: an email at
// one of its verified domains, or below one, and never an admin's; any other account reads as
// none.
type Organizations struct{ c *Client }

func at(id, rest string) (string, error) {
	s, err := segment(id)
	if err != nil {
		return "", err
	}
	return "/organizations/" + s + rest, nil
}

// change posts to the organization API with who acted, and reads the answer into v.
func (o *Organizations) change(ctx context.Context, scopes []string, path string, body map[string]any, opts []CallOption, v any) error {
	header, err := optionsOf(opts).acting()
	if err != nil {
		return err
	}
	return o.c.post(ctx, scopes, path, body, header, v)
}

func (o *Organizations) organization(ctx context.Context, id, rest string, body map[string]any, opts []CallOption) (*Organization, error) {
	path, err := at(id, rest)
	if err != nil {
		return nil, err
	}
	var data struct {
		Organization Organization `json:"organization"`
	}
	if err := o.change(ctx, []string{ScopeOrganizationsManage}, path, body, opts, &data); err != nil {
		return nil, err
	}
	return &data.Organization, nil
}

// Create makes one under the platform's id. It reads [ActingUser]. Needs
// [ScopeOrganizationsManage].
func (o *Organizations) Create(ctx context.Context, organization NewOrganization, opts ...CallOption) (*Organization, error) {
	body := map[string]any{"id": organization.ID, "name": organization.Name}
	if organization.Domains != nil {
		body["domains"] = organization.Domains
	}
	var data struct {
		Organization Organization `json:"organization"`
	}
	if err := o.change(ctx, []string{ScopeOrganizationsManage}, "/organizations", body, opts, &data); err != nil {
		return nil, err
	}
	return &data.Organization, nil
}

// Get is one of the platform's organizations; nil when there's none.
func (o *Organizations) Get(ctx context.Context, id string) (*Organization, error) {
	path, err := at(id, "")
	if err != nil {
		return nil, err
	}
	var data struct {
		Organization Organization `json:"organization"`
	}
	found, err := o.c.get(ctx, ScopeOrganizationsManage, path, &data)
	if err != nil || !found {
		return nil, err
	}
	return &data.Organization, nil
}

// Rename changes its name. It reads [ActingUser].
func (o *Organizations) Rename(ctx context.Context, id, name string, opts ...CallOption) (*Organization, error) {
	return o.organization(ctx, id, "/rename", map[string]any{"name": name}, opts)
}

// SetDomains replaces its domains; the verified ones it keeps stay verified. It reads
// [ActingUser].
func (o *Organizations) SetDomains(ctx context.Context, id string, domains []string, opts ...CallOption) (*Organization, error) {
	if domains == nil {
		domains = []string{}
	}
	return o.organization(ctx, id, "/domains", map[string]any{"domains": domains}, opts)
}

// VerifyDomains looks for each domain's DNS record now. It reads [ActingUser].
func (o *Organizations) VerifyDomains(ctx context.Context, id string, opts ...CallOption) (*DomainCheck, error) {
	path, err := at(id, "/verify-domains")
	if err != nil {
		return nil, err
	}
	var check DomainCheck
	if err := o.change(ctx, []string{ScopeOrganizationsManage}, path, map[string]any{}, opts, &check); err != nil {
		return nil, err
	}
	return &check, nil
}

// Settings changes whether its managed accounts must use its company sign-in, and must have
// two-factor. It reads [ActingUser].
func (o *Organizations) Settings(ctx context.Context, id string, settings Settings, opts ...CallOption) (*Organization, error) {
	body := map[string]any{}
	if settings.RequireSSO != nil {
		body["requireSso"] = *settings.RequireSSO
	}
	if settings.RequireTwoFactor != nil {
		body["requireTwoFactor"] = *settings.RequireTwoFactor
	}
	return o.organization(ctx, id, "/settings", body, opts)
}

// SetupLink is a new link, valid for 24 hours. Send it to the organization's admin only. It
// reads [ActingUser] and [DirectorySync], which also needs [ScopeOrganizationsDirectory].
func (o *Organizations) SetupLink(ctx context.Context, id string, opts ...CallOption) (*SetupLink, error) {
	path, err := at(id, "/setup-link")
	if err != nil {
		return nil, err
	}
	scopes := []string{ScopeOrganizationsManage}
	if optionsOf(opts).directorySync {
		scopes = append(scopes, ScopeOrganizationsDirectory)
	}
	var link SetupLink
	if err := o.change(ctx, scopes, path, map[string]any{}, opts, &link); err != nil {
		return nil, err
	}
	return &link, nil
}

// EndSetupLinks ends every setup link it was given and the setup sessions they started: how
// many were live. It reads [ActingUser].
func (o *Organizations) EndSetupLinks(ctx context.Context, id string, opts ...CallOption) (int, error) {
	path, err := at(id, "/setup-link/end")
	if err != nil {
		return 0, err
	}
	var data struct {
		Ended int `json:"ended"`
	}
	err = o.change(ctx, []string{ScopeOrganizationsManage}, path, map[string]any{}, opts, &data)
	return data.Ended, err
}

// Delete deletes it, with its company sign-in and the accounts that came only through it;
// false when there was none. It reads [ActingUser].
func (o *Organizations) Delete(ctx context.Context, id string, opts ...CallOption) (bool, error) {
	path, err := at(id, "/delete")
	if err != nil {
		return false, err
	}
	var data struct{}
	if err := o.change(ctx, []string{ScopeOrganizationsManage}, path, map[string]any{}, opts, &data); err != nil {
		if IsRefusal(err, RefusalNotFound) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func notFound(what string) error {
	return &Error{Code: CodeRefused, Refusal: RefusalNotFound, Status: http.StatusNotFound, Message: "There's no such " + what + "."}
}

// Accounts are the accounts it manages, 50 a page. It reads [Page]. Needs
// [ScopeOrganizationsAccounts].
func (o *Organizations) Accounts(ctx context.Context, id string, opts ...CallOption) (*AccountPage, error) {
	path, err := at(id, "/accounts"+optionsOf(opts).pageQuery())
	if err != nil {
		return nil, err
	}
	var page AccountPage
	found, err := o.c.get(ctx, ScopeOrganizationsAccounts, path, &page)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, notFound("organization")
	}
	return &page, nil
}

// FindAccount is one account it manages, by email or id; nil when it manages none such.
func (o *Organizations) FindAccount(ctx context.Context, id string, by Lookup) (*User, error) {
	query, err := by.query()
	if err != nil {
		return nil, err
	}
	path, err := at(id, "/accounts/lookup?"+query)
	if err != nil {
		return nil, err
	}
	var data struct {
		Account User `json:"account"`
	}
	found, err := o.c.get(ctx, ScopeOrganizationsAccounts, path, &data)
	if err != nil || !found {
		return nil, err
	}
	return &data.Account, nil
}

func (o *Organizations) account(ctx context.Context, id, action string, body map[string]any, opts []CallOption) (*User, error) {
	path, err := at(id, "/accounts/"+action)
	if err != nil {
		return nil, err
	}
	var data struct {
		Account User `json:"account"`
	}
	if err := o.change(ctx, []string{ScopeOrganizationsAccounts}, path, body, opts, &data); err != nil {
		return nil, err
	}
	return &data.Account, nil
}

// SignOut signs the account out everywhere, at once, and revokes its apps' tokens. It reads
// [ActingUser].
func (o *Organizations) SignOut(ctx context.Context, id, userID string, opts ...CallOption) (*User, error) {
	return o.account(ctx, id, "sign-out", map[string]any{"userId": userID}, opts)
}

// Disable disables the account at once, [Until] a date (within a year) or until enabled. It
// reads [Until], [Reason] and [ActingUser].
func (o *Organizations) Disable(ctx context.Context, id, userID string, opts ...CallOption) (*User, error) {
	return o.account(ctx, id, "disable", optionsOf(opts).disableBody(userID), opts)
}

// Enable enables an account this organization disabled ([RefusalDisabledElsewhere] for any
// other). It reads [ActingUser].
func (o *Organizations) Enable(ctx context.Context, id, userID string, opts ...CallOption) (*User, error) {
	return o.account(ctx, id, "enable", map[string]any{"userId": userID}, opts)
}

// ResetTwoFactor turns the account's two-factor off, so it sets it up again. It reads
// [ActingUser].
func (o *Organizations) ResetTwoFactor(ctx context.Context, id, userID string, opts ...CallOption) (*User, error) {
	return o.account(ctx, id, "reset-two-factor", map[string]any{"userId": userID}, opts)
}

// Directory is its directory sync: the SCIM URL and the token in force; nil when there's no
// such organization, or directory sync is off on the auth server. Needs
// [ScopeOrganizationsDirectory].
func (o *Organizations) Directory(ctx context.Context, id string) (*Directory, error) {
	path, err := at(id, "/scim")
	if err != nil {
		return nil, err
	}
	var directory Directory
	found, err := o.c.get(ctx, ScopeOrganizationsDirectory, path, &directory)
	if err != nil || !found {
		return nil, err
	}
	return &directory, nil
}

// DirectoryToken makes its directory sync token, or replaces it: the one before stops at
// once. It reads [ActingUser].
func (o *Organizations) DirectoryToken(ctx context.Context, id string, opts ...CallOption) (*DirectoryToken, error) {
	path, err := at(id, "/scim/token")
	if err != nil {
		return nil, err
	}
	var token DirectoryToken
	if err := o.change(ctx, []string{ScopeOrganizationsDirectory}, path, map[string]any{}, opts, &token); err != nil {
		return nil, err
	}
	return &token, nil
}

// RevokeDirectoryToken revokes its directory sync token; false when there was none. It reads
// [ActingUser].
func (o *Organizations) RevokeDirectoryToken(ctx context.Context, id string, opts ...CallOption) (bool, error) {
	path, err := at(id, "/scim/token/revoke")
	if err != nil {
		return false, err
	}
	var data struct {
		Revoked bool `json:"revoked"`
	}
	err = o.change(ctx, []string{ScopeOrganizationsDirectory}, path, map[string]any{}, opts, &data)
	return data.Revoked, err
}

// Groups are the groups its directory pushed, by name, 50 a page. It reads [Page]. Needs
// [ScopeOrganizationsAccounts].
func (o *Organizations) Groups(ctx context.Context, id string, opts ...CallOption) (*GroupPage, error) {
	path, err := at(id, "/groups"+optionsOf(opts).pageQuery())
	if err != nil {
		return nil, err
	}
	var page GroupPage
	found, err := o.c.get(ctx, ScopeOrganizationsAccounts, path, &page)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, notFound("organization")
	}
	return &page, nil
}

// GroupMembers is a group and its managed members, 50 a page; nil when it has no such group.
// It reads [Page].
func (o *Organizations) GroupMembers(ctx context.Context, id, groupID string, opts ...CallOption) (*GroupMembers, error) {
	group, err := segment(groupID)
	if err != nil {
		return nil, err
	}
	path, err := at(id, "/groups/"+group+"/members"+optionsOf(opts).pageQuery())
	if err != nil {
		return nil, err
	}
	var members GroupMembers
	found, err := o.c.get(ctx, ScopeOrganizationsAccounts, path, &members)
	if err != nil || !found {
		return nil, err
	}
	return &members, nil
}

// AccountGroups are the groups an account it manages is in. found is false when it manages no
// such account.
func (o *Organizations) AccountGroups(ctx context.Context, id, userID string) (groups []DirectoryGroup, found bool, err error) {
	user, err := segment(userID)
	if err != nil {
		return nil, false, err
	}
	path, err := at(id, "/accounts/"+user+"/groups")
	if err != nil {
		return nil, false, err
	}
	var data struct {
		Groups []DirectoryGroup `json:"groups"`
	}
	found, err = o.c.get(ctx, ScopeOrganizationsAccounts, path, &data)
	if err != nil || !found {
		return nil, false, err
	}
	if data.Groups == nil {
		data.Groups = []DirectoryGroup{}
	}
	return data.Groups, true, nil
}
