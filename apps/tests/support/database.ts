import pg from "pg";

// The one place the suite touches the database itself: what an admin can't do from a browser.
// A domain's DNS record can't exist for a test domain, so its check is marked passed here.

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
  const client = await database().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ organization_id: string | null }>(
      "select organization_id from sso_providers where provider_id = $1",
      [providerId],
    );
    const organizationId = rows[0]?.organization_id;
    if (!organizationId) throw new Error(`No SSO provider ${providerId} to verify.`);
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
