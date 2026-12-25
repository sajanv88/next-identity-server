-- Who has access to the CRM and what happened, for the guide's activity shots: Ada and Margaret
-- allowed the CRM, the nightly jobs get tokens as themselves and were refused one API.
-- Times are relative to now, so the newest stay on top.
insert into users (name, email, email_verified, role, created_at, updated_at)
values ('Margaret Hamilton', 'margaret@example.com', true, 'user', '2026-10-20 10:00Z', '2026-10-20 10:00Z');

insert into oauth_consents (client_id, user_id, scopes, resources, created_at, updated_at)
select crm.client_id, u.id, '{openid,profile,email,offline_access,crm}', '{https://crm.localtest.me}',
  now() - u.ago, now() - u.ago
from (select client_id from oauth_clients where name = 'Sajan''s Org CRM') crm,
  (select id, interval '3 hours' as ago from users where email = 'ada@example.com'
   union all select id, interval '26 hours' from users where email = 'margaret@example.com') u;

insert into oauth_refresh_tokens (token, client_id, user_id, scopes, resources, expires_at, created_at)
select 'shots-ada-crm-refresh', crm.client_id, ada.id, '{openid,profile,email,offline_access,crm}',
  '{https://crm.localtest.me}', now() + interval '30 days', now() - interval '40 minutes'
from (select client_id from oauth_clients where name = 'Sajan''s Org CRM') crm,
  (select id from users where email = 'ada@example.com') ada;

insert into activity_events (at, type, user_id, client_id, resources, scopes, outcome, detail, ip, user_agent)
select now() - e.ago, e.type::activity_event_type,
  (select id from users where email = e.person),
  (select client_id from oauth_clients where name = e.app),
  e.resources::text[], e.scopes::text[], e.outcome, e.detail, e.ip, null
from (values
  (interval '1562 minutes', 'sign_in', 'margaret@example.com', null, '{}', '{}', 'ok', 'pwd', '198.51.100.40'),
  (interval '1561 minutes', 'consent_granted', 'margaret@example.com', 'Sajan''s Org CRM', '{https://crm.localtest.me}', '{openid,profile,email,offline_access,crm}', 'ok', null, '198.51.100.40'),
  (interval '1560 minutes', 'token_issued', 'margaret@example.com', 'Sajan''s Org CRM', '{https://crm.localtest.me}', '{openid,profile,email,offline_access,crm}', 'ok', 'authorization_code', '198.51.100.40'),
  (interval '301 minutes', 'token_issued', null, 'Nightly jobs', '{https://crm.localtest.me}', '{crm}', 'ok', 'client_credentials', '192.0.2.15'),
  (interval '300 minutes', 'token_refused', null, 'Nightly jobs', '{https://billing.localtest.me}', '{crm}', 'invalid_target', 'client_credentials', '192.0.2.15'),
  (interval '4 hours', 'sign_in_failed', 'ada@example.com', null, '{}', '{}', 'INVALID_EMAIL_OR_PASSWORD', 'sign-in.email', '198.51.100.7'),
  (interval '182 minutes', 'sign_in', 'ada@example.com', null, '{}', '{}', 'ok', 'pwd otp mfa', '203.0.113.24'),
  (interval '181 minutes', 'consent_granted', 'ada@example.com', 'Sajan''s Org CRM', '{https://crm.localtest.me}', '{openid,profile,email,offline_access,crm}', 'ok', null, '203.0.113.24'),
  (interval '180 minutes', 'token_issued', 'ada@example.com', 'Sajan''s Org CRM', '{https://crm.localtest.me}', '{openid,profile,email,offline_access,crm}', 'ok', 'authorization_code', '203.0.113.24'),
  (interval '40 minutes', 'token_issued', 'ada@example.com', 'Sajan''s Org CRM', '{https://crm.localtest.me}', '{openid,profile,email,offline_access,crm}', 'ok', 'refresh_token', '203.0.113.24'),
  (interval '20 minutes', 'sign_out', 'grace@example.com', null, '{}', '{}', 'ok', 'self', '192.0.2.44')
) as e(ago, type, person, app, resources, scopes, outcome, detail, ip);
