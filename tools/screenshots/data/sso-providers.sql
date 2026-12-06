-- Acme, a company that signs its people in through its own OpenID Connect provider: verified,
-- required, and three people who came through it. Written as the SSO plugin writes a provider;
-- the production image only fetches a discovery document from a public https address.
insert into sso_providers (provider_id, issuer, domain, domain_verified, oidc_config, name, enforced, created_at, updated_at)
values (
  'acme',
  'https://login.acme.com',
  'acme.com',
  true,
  '{"issuer":"https://login.acme.com","clientId":"0oa9sajan2Acme","clientSecret":"not-a-real-secret","authorizationEndpoint":"https://login.acme.com/oauth2/v1/authorize","tokenEndpoint":"https://login.acme.com/oauth2/v1/token","tokenEndpointAuthentication":"client_secret_basic","jwksEndpoint":"https://login.acme.com/oauth2/v1/keys","pkce":true,"discoveryEndpoint":"https://login.acme.com/.well-known/openid-configuration","scopes":["openid","email","profile"],"overrideUserInfo":false}',
  'Acme',
  true,
  '2026-11-02 09:30Z',
  '2026-11-02 09:30Z'
);

insert into users (name, email, email_verified, role, created_at, updated_at)
values
  ('Alan Turing', 'alan@acme.com', true, 'user', '2026-11-03 10:00Z', '2026-11-03 10:00Z'),
  ('Katherine Johnson', 'katherine@acme.com', true, 'user', '2026-11-04 10:00Z', '2026-11-04 10:00Z'),
  ('Edsger Dijkstra', 'edsger@acme.com', true, 'user', '2026-11-05 10:00Z', '2026-11-05 10:00Z');

insert into accounts (account_id, provider_id, user_id, created_at, updated_at)
select 'acme-' || split_part(email, '@', 1), 'acme', id, created_at, created_at
from users where email like '%@acme.com';
