-- Two of the platform's customers on /admin/organizations: Initech, whose initech.com is proven
-- (its directory gets a token in the shot), and Hooli, still waiting on its DNS record.
insert into organizations (id, name, created_by_client, created_at, updated_at)
values
  ('6f1c2d3e-4b5a-4c6d-8e7f-90a1b2c3d4e5', 'Initech', 'sajans-org-platform', '2026-11-10 09:00Z', '2026-11-10 09:00Z'),
  ('7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', 'Hooli', 'sajans-org-platform', '2026-11-12 09:00Z', '2026-11-12 09:00Z');

insert into organization_domains (organization_id, domain, verified_at, created_at)
values
  ('6f1c2d3e-4b5a-4c6d-8e7f-90a1b2c3d4e5', 'initech.com', '2026-11-10 09:20Z', '2026-11-10 09:00Z'),
  ('7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', 'hooli.xyz', null, '2026-11-12 09:00Z');
