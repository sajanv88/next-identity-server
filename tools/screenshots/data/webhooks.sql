-- Webhooks on, and one for the billing console (data/management-clients.json): what it was sent
-- over the last day, times relative to now. Nothing here waits to be sent, so the run sends
-- nothing to billing.example.com.
insert into webhook_settings (id, enabled, updated_at) values (1, true, now())
on conflict (id) do update set enabled = true;

insert into webhooks (id, client_id, url, events, include_personal_data, enabled, created_at, last_delivered_at)
select '3c9e1f20-7a4b-4d5e-9f60-1a2b3c4d5e6f', client_id, 'https://billing.example.com/identity-events',
  array['user.created', 'user.disabled', 'user.deleted', 'access.removed'], true, true,
  now() - interval '9 days', now() - interval '12 minutes'
from oauth_clients where name = 'Sajan''s Org billing console';

insert into webhook_deliveries (webhook_id, jti, event_type, payload, status, attempts, last_status, last_problem, created_at, delivered_at)
values
  ('3c9e1f20-7a4b-4d5e-9f60-1a2b3c4d5e6f', gen_random_uuid(), 'user.created',
   '{"user_id": "0b6c1e52-4f3a-4b8e-9d27-5a1c3e7f9b20", "via": "sign_up"}', 'delivered', 1, 202, null,
   now() - interval '12 minutes', now() - interval '12 minutes'),
  ('3c9e1f20-7a4b-4d5e-9f60-1a2b3c4d5e6f', gen_random_uuid(), 'access.removed',
   '{"user_id": "5d2f8a61-0c4e-4f1b-8a3d-6e9b2c7f1a40", "client_id": "sajans-org-crm"}', 'delivered', 1, 202, null,
   now() - interval '2 hours', now() - interval '2 hours'),
  ('3c9e1f20-7a4b-4d5e-9f60-1a2b3c4d5e6f', gen_random_uuid(), 'user.disabled',
   '{"user_id": "8e1a4c27-6b3d-4f90-a5e2-1c7d9b3f6a51"}', 'delivered', 2, 202, null,
   now() - interval '5 hours', now() - interval '4 hours 45 minutes'),
  ('3c9e1f20-7a4b-4d5e-9f60-1a2b3c4d5e6f', gen_random_uuid(), 'user.created',
   '{"user_id": "2f7b9d13-8a5c-4e61-b0f4-3d6a1e8c5b72", "via": "company"}', 'delivered', 1, 202, null,
   now() - interval '19 hours', now() - interval '19 hours'),
  ('3c9e1f20-7a4b-4d5e-9f60-1a2b3c4d5e6f', gen_random_uuid(), 'user.deleted',
   '{"user_id": "9c4e2a71-3d8b-4f15-a6c0-7b1e5d9f2a83"}', 'refused', 1, 400, 'refused',
   now() - interval '22 hours', null);
