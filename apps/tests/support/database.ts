import pg from "pg";

// The one place the suite touches the database itself: what an admin can't do from a browser.
// A domain's DNS record can't exist for a test domain, so its check is marked passed here, and
// what an earlier local run left is removed, so it can be made again.

let pool: pg.Pool | undefined;

function database(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  return pool;
}

/**
 * As if the company's TXT records were in place and an admin had checked them: its
 * organization's domains, and the provider's copy of them, which sign-in reads.
 */
export async function markSsoDomainVerified(providerId: string): Promise<void> {
  await verifyOrganization(
    "select organization_id from sso_providers where provider_id = $1",
    providerId,
    `No SSO provider ${providerId} to verify.`,
  );
}

/** The same, for the organization claiming the domain. */
export async function markOrganizationDomainVerified(domain: string): Promise<void> {
  await verifyOrganization(
    "select organization_id from organization_domains where domain = $1",
    domain,
    `No organization claims ${domain}.`,
  );
}

async function verifyOrganization(find: string, value: string, missing: string): Promise<void> {
  const client = await database().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ organization_id: string | null }>(find, [value]);
    const organizationId = rows[0]?.organization_id;
    if (!organizationId) throw new Error(missing);
    await client.query(
      "update organization_domains set verified_at = now() where organization_id = $1 and verified_at is null",
      [organizationId],
    );
    await client.query(
      `update sso_providers set domain_verified = true,
         domain = (select string_agg(domain, ',' order by domain) from organization_domains where organization_id = $1)
       where organization_id = $1`,
      [organizationId],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Removes a provider an earlier run left, with its accounts, sessions and organization, so it can be added again. */
export async function removeSsoProvider(providerId: string): Promise<void> {
  const client = await database().connect();
  try {
    await client.query("begin");
    await client.query("delete from sessions where sso_provider_id = $1", [providerId]);
    await client.query("delete from accounts where provider_id = $1", [providerId]);
    // Its organization goes with it when nothing else uses it, so its domains are free again.
    const { rows } = await client.query<{ organization_id: string | null }>(
      "delete from sso_providers where provider_id = $1 returning organization_id",
      [providerId],
    );
    const organizationId = rows[0]?.organization_id;
    if (organizationId) {
      await client.query(
        `delete from organizations where id = $1 and created_by_client is null
           and not exists (select 1 from sso_providers where organization_id = $1)`,
        [organizationId],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Removes the organization claiming a domain, its providers, and the accounts at the domain.
 * With `id`, also that organization's directory and history, which outlive a raw delete (the
 * server checks the history before it takes the id again).
 */
export async function removeOrganizationAt(domain: string, id?: string): Promise<void> {
  const client = await database().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ organization_id: string }>(
      "select organization_id from organization_domains where domain = $1",
      [domain],
    );
    const organizationId = rows[0]?.organization_id;
    if (organizationId) {
      const providers = "select provider_id from sso_providers where organization_id = $1";
      await client.query(`delete from sessions where sso_provider_id in (${providers})`, [
        organizationId,
      ]);
      await client.query(`delete from accounts where provider_id in (${providers})`, [
        organizationId,
      ]);
      await client.query("delete from sso_providers where organization_id = $1", [organizationId]);
      await client.query("delete from organizations where id = $1", [organizationId]);
    }
    // As the server's own delete does: its directory (connections with their credentials,
    // bindings, groups with their members) and its history. None has a foreign key to it.
    for (const each of new Set([organizationId, id].filter(Boolean))) {
      for (const table of ["scim_managed_connections", "scim_connection_bindings", "scim_groups"]) {
        await client.query(`delete from ${table} where provisioning_domain_id = $1`, [each]);
      }
      await client.query("delete from organization_actions where organization_id = $1", [each]);
    }
    await client.query("delete from users where email like $1", [`%@${domain}`]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Whether the person's email counts as confirmed. */
export async function emailVerified(email: string): Promise<boolean | undefined> {
  const { rows } = await database().query<{ email_verified: boolean }>(
    "select email_verified from users where email = $1",
    [email],
  );
  return rows[0]?.email_verified;
}

/** Deletes someone an earlier run left, so they can sign up again. */
export async function removeUser(email: string): Promise<void> {
  await database().query("delete from users where email = $1", [email]);
}

/** Deletes the webhooks an earlier run left at `url`, so one can be added there again. */
export async function removeWebhooksAt(url: string): Promise<void> {
  await database().query("delete from webhooks where url = $1", [url]);
}
