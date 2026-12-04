-- What the billing console asked the management API to do, waiting for an admin, for the guide's
-- requests screen. Times are kept relative to now, so the requests are still waiting when the
-- shot is taken (a pending request expires after 7 days). Run after management-clients.json.
insert into users (name, email, email_verified, role, banned, created_at, updated_at)
values
  ('Alan Turing', 'alan@example.com', true, 'user', false, '2026-08-14 11:20Z', '2026-11-30 09:00Z'),
  ('Katherine Johnson', 'katherine@example.com', true, 'user', true, '2026-07-02 15:45Z', '2026-11-28 10:30Z');

-- Katherine was disabled by an earlier request of the console's, which Grace approved: a
-- service may ask to lift only such a disable.
insert into admin_actions (action, target_user_id, actor_user_id, actor_client_id, created_at)
select 'user.disable', k.id, g.id, c.client_id, '2026-11-28 10:30Z'
from (select id from users where email = 'katherine@example.com') k,
  (select id from users where email = 'grace@example.com') g,
  (select client_id from oauth_clients where name = 'Sajan''s Org billing console') c;

insert into management_requests (action, target_user_id, client_id, disable_until, reason, expires_at, created_at)
select r.action::management_request_action, u.id, c.client_id, r.until, r.reason,
  date_trunc('hour', now()) - r.ago + interval '7 days', date_trunc('hour', now()) - r.ago
from (values
  ('alan@example.com', 'user.disable', date_trunc('day', now()) + interval '30 days', 'Chargeback on invoice 2041', interval '5 hours'),
  ('ada@example.com', 'user.sign_out', null::timestamptz, 'Reported a lost laptop to support', interval '3 hours'),
  ('katherine@example.com', 'user.enable', null::timestamptz, 'Invoice paid', interval '40 minutes')
) as r(email, action, until, reason, ago)
join users u on u.email = r.email,
  (select client_id from oauth_clients where name = 'Sajan''s Org billing console') c;
