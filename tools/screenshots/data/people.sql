-- The people on the guide's admin user page: Ada, whose page it is, and Grace, the admin in
-- her history. Written straight to the screenshots' throwaway database.
insert into users (name, email, email_verified, role, two_factor_enabled, two_factor_required, created_at, updated_at)
values
  ('Grace Hopper', 'grace@example.com', true, 'admin', false, false, '2026-09-01 08:00Z', '2026-09-01 08:00Z'),
  ('Ada Lovelace', 'ada@example.com', true, 'user', true, true, '2026-10-03 09:12Z', '2026-11-25 14:05Z');

insert into two_factors (secret, backup_codes, user_id, verified)
select 'not-a-real-secret', 'not-real-codes', id, true from users where email = 'ada@example.com';

insert into sessions (token, user_id, expires_at, ip_address, user_agent, created_at, updated_at)
select 'shots-ada-1', id, now() + interval '30 days', '203.0.113.24',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_2) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  '2026-11-24 08:41Z', '2026-11-25 14:05Z'
from users where email = 'ada@example.com';
insert into sessions (token, user_id, expires_at, ip_address, user_agent, created_at, updated_at)
select 'shots-ada-2', id, now() + interval '30 days', '198.51.100.7',
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  '2026-11-19 17:20Z', '2026-11-23 19:48Z'
from users where email = 'ada@example.com';

insert into admin_actions (action, target_user_id, actor_user_id, created_at)
select a.action::admin_action_kind, ada.id, grace.id, a.at::timestamptz
from (values
  ('user.two_factor.require', '2026-10-10 10:02Z'),
  ('user.sign_out', '2026-11-18 16:31Z'),
  ('user.two_factor.reset', '2026-11-18 16:33Z')
) as a(action, at),
  (select id from users where email = 'ada@example.com') ada,
  (select id from users where email = 'grace@example.com') grace;
