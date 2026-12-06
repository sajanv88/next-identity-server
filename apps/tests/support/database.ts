import pg from "pg";

// The one place the suite touches the database itself: what an admin can't do from a browser.
// A domain's DNS record can't exist for a test domain, so its check is marked passed here.

let pool: pg.Pool | undefined;

function database(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  return pool;
}

/** As if the company's TXT record were in place and an admin had checked it. */
export async function markSsoDomainVerified(providerId: string): Promise<void> {
  const result = await database().query(
    "update sso_providers set domain_verified = true where provider_id = $1",
    [providerId],
  );
  if (result.rowCount !== 1) throw new Error(`No SSO provider ${providerId} to verify.`);
}

/** Removes a provider an earlier run left, with its accounts and sessions, so it can be added again. */
export async function removeSsoProvider(providerId: string): Promise<void> {
  const client = await database().connect();
  try {
    await client.query("begin");
    await client.query("delete from sessions where sso_provider_id = $1", [providerId]);
    await client.query("delete from accounts where provider_id = $1", [providerId]);
    await client.query("delete from sso_providers where provider_id = $1", [providerId]);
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
