import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@nuvui/react";
import { db } from "@repo/db";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { CopyableValue } from "@/shared/ui/copyable-value/copyable-value";
import {
  MakeDirectoryToken,
  RevokeDirectoryToken,
} from "@/shared/ui/directory-token/directory-token";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { PageShell } from "@/shared/ui/page-shell/page-shell";
import {
  finishSetupAction,
  makeDirectoryTokenAction,
  revokeDirectoryTokenAction,
  startSetupAction,
} from "../actions/setup";
import { currentPlatform, currentSetup, setupDeps } from "../server/session";
import { linkTarget, type SetupProvider, type SetupView, setupView } from "../server/setup";
import {
  AddProviderForm,
  CheckRecordsForm,
  RequireSsoForm,
  TestSignInForm,
  TurnOnForm,
} from "./setup-forms/setup-forms";
import "./setup-page.scss";

const until = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});

function Notice({ title, children }: { title: string; children: string }) {
  return (
    <div lang="en">
      <AuthCard title={title}>
        <p className="setup-page__text">{children}</p>
      </AuthCard>
    </div>
  );
}

/** A link opened: what it's for, and a button to start, so a link preview can't use it up. */
async function Start({ token }: { token: string }) {
  const target = await linkTarget(db, token, await currentPlatform());
  if (!target) {
    return (
      <Notice title="This setup link can't be used">
        It has been used already, or it has expired. Ask for a new setup link where you got this
        one.
      </Notice>
    );
  }
  return (
    <div lang="en">
      <AuthCard
        title={`Set up company sign-in for ${target.organizationName}`}
        description="Connect your company's identity provider, so your people sign in with it."
      >
        <form action={startSetupAction} className="setup-page__start">
          <input type="hidden" name="token" value={token} />
          <p className="setup-page__text">
            The link works once. Starting here keeps this browser on the setup page until{" "}
            {until.format(target.expiresAt)} UTC.
          </p>
          <Button type="submit">Start</Button>
        </form>
      </AuthCard>
    </div>
  );
}

function Domains({ view }: { view: SetupView }) {
  const waiting = view.domains.filter((domain) => !domain.verified);
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>1. Prove your domains</h2>
        </CardTitle>
        <CardDescription>
          Add a TXT record in each domain's DNS. Your identity provider signs in people at the
          domains you've proven.
        </CardDescription>
      </CardHeader>
      <CardContent className="setup-page__section">
        {view.domains.length === 0 ? (
          <p className="setup-page__text">
            {view.organizationName} has no domains yet. They're set where you got this link.
          </p>
        ) : (
          <ul className="setup-page__domains">
            {view.domains.map(({ domain, verified, record }) => (
              <li key={domain} className="setup-page__domain">
                <div className="setup-page__domain-head">
                  <span className="setup-page__domain-name">{domain}</span>
                  {verified ? (
                    <Badge intent="success">Proven</Badge>
                  ) : (
                    <Badge intent="warning">Waiting for its record</Badge>
                  )}
                </div>
                {verified ? null : (
                  <>
                    <CopyableValue label={`the record name for ${domain}`} value={record.name} />
                    <CopyableValue label={`the record value for ${domain}`} value={record.value} />
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {waiting.length > 0 ? <CheckRecordsForm /> : null}
      </CardContent>
    </Card>
  );
}

function ProviderDetails({ provider, proven }: { provider: SetupProvider; proven: boolean }) {
  return (
    <div className="setup-page__section">
      <div className="setup-page__domain-head">
        <span className="setup-page__provider-name">{provider.name}</span>
        <Badge variant="outline">{provider.protocol === "saml" ? "SAML" : "OpenID Connect"}</Badge>
        {provider.on ? <Badge intent="success">On</Badge> : <Badge>Off</Badge>}
      </div>
      {provider.redirectUri ? (
        <CopyableValue label="the redirect URI" value={provider.redirectUri} />
      ) : null}
      {provider.acsUrl ? (
        <CopyableValue label="the reply (ACS) URL" value={provider.acsUrl} />
      ) : null}
      {provider.entityId ? <CopyableValue label="the entity ID" value={provider.entityId} /> : null}
      {provider.requestSigningCertificate ? (
        <>
          <p className="setup-page__text">
            Your provider asks for signed sign-in requests. Give it this certificate to check them:
          </p>
          <CopyableValue
            label="the signing certificate"
            value={provider.requestSigningCertificate}
          />
        </>
      ) : null}
      {provider.on ? null : !provider.awaitsSetup ? (
        <p className="setup-page__text">
          This server's admins turned it off. Ask them, or whoever gave you this link, to turn it on
          again.
        </p>
      ) : (
        <>
          <p className="setup-page__text">
            {proven
              ? "Sign in through it once, as yourself, to check it works. Nobody else signs in through it until it's on."
              : "Prove a domain first: the test signs you in at one of them."}
          </p>
          <div className="setup-page__actions">
            <TestSignInForm providerId={provider.providerId} ready={proven} />
            <TurnOnForm providerId={provider.providerId} ready={provider.signedIn} />
          </div>
          {provider.signedIn ? null : (
            <p className="setup-page__text">You can turn it on once a test sign-in has worked.</p>
          )}
        </>
      )}
    </div>
  );
}

function Provider({ view }: { view: SetupView }) {
  const [provider] = view.providers;
  const proven = view.domains.some((domain) => domain.verified);
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>2. Your identity provider</h2>
        </CardTitle>
        <CardDescription>
          Okta, Entra ID, Google Workspace, Keycloak or any other, over OpenID Connect or SAML.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {provider ? (
          <ProviderDetails provider={provider} proven={proven} />
        ) : (
          <AddProviderForm next={view.next} organizationName={view.organizationName} />
        )}
      </CardContent>
    </Card>
  );
}

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

/** Directory sync: its identity provider keeps its people's accounts in step over SCIM. */
function DirectorySync({ view }: { view: SetupView }) {
  const directory = view.directory;
  if (!directory) return null;
  const proven = view.domains.some((domain) => domain.verified);
  const { token } = directory;
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>4. Directory sync</h2>
        </CardTitle>
        <CardDescription>
          Optional. Your identity provider creates your people's accounts before their first
          sign-in, keeps their names and emails up to date, and turns an account off when someone
          leaves. It reaches only the people at your proven domains.
        </CardDescription>
      </CardHeader>
      <CardContent className="setup-page__section">
        {proven ? (
          <>
            <CopyableValue label="the SCIM base URL" value={directory.url} />
            <p className="setup-page__text">
              {token
                ? `A token is in force: made ${day.format(token.createdAt)}, working until ${day.format(token.expiresAt)}, ${token.lastUsedAt ? `last used ${day.format(token.lastUsedAt)}` : "not used yet"}.`
                : "There's no token yet. Make one, then paste it with the URL into your identity provider."}
            </p>
            <div className="setup-page__actions">
              <MakeDirectoryToken
                make={makeDirectoryTokenAction}
                url={directory.url}
                organizationName={view.organizationName}
                replacing={token !== null}
              />
              {token ? (
                <RevokeDirectoryToken
                  revoke={revokeDirectoryTokenAction}
                  organizationName={view.organizationName}
                />
              ) : null}
            </div>
            <div className="setup-page__guides">
              <div>
                <h3 className="setup-page__guide-title">Okta</h3>
                <ol className="setup-page__guide">
                  <li>In your app's General tab, turn on SCIM provisioning.</li>
                  <li>
                    In Provisioning, Integration: the SCIM connector base URL is the URL above, the
                    unique identifier field is userName, and the authentication mode is HTTP Header
                    with the token.
                  </li>
                  <li>
                    In Provisioning, To App: turn on creating users, updating their attributes and
                    deactivating them.
                  </li>
                </ol>
              </div>
              <div>
                <h3 className="setup-page__guide-title">Microsoft Entra ID</h3>
                <ol className="setup-page__guide">
                  <li>In your enterprise application, open Provisioning and choose Automatic.</li>
                  <li>
                    The Tenant URL is the URL above and the Secret Token is the token. Test the
                    connection, then save.
                  </li>
                  <li>Assign the users and groups to provision, then start provisioning.</li>
                </ol>
              </div>
            </div>
          </>
        ) : (
          <p className="setup-page__text">
            Prove a domain first: the directory only reaches people at proven domains.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

const DONE = {
  proven: { title: "Every domain is proven", text: undefined },
  added: { title: "Identity provider added", text: "Test signing in through it next." },
  on: { title: "Your identity provider is on", text: "Your people can sign in through it now." },
} as const;

function Outcome({
  tested,
  done,
  error,
}: {
  tested: boolean;
  done: string | undefined;
  error: string | undefined;
}) {
  if (done && done in DONE) {
    const { title, text } = DONE[done as keyof typeof DONE];
    return (
      <Alert intent="success" role="status">
        <AlertTitle>{title}</AlertTitle>
        {text ? <AlertDescription>{text}</AlertDescription> : null}
      </Alert>
    );
  }
  if (error) {
    return (
      <Alert intent="danger">
        <AlertTitle>The test sign-in didn't finish</AlertTitle>
        <AlertDescription>
          Your identity provider answered with {error}. Check the app's settings there, then test
          again.
        </AlertDescription>
      </Alert>
    );
  }
  if (tested) {
    return (
      <Alert intent="success" role="status">
        <AlertTitle>The test sign-in worked</AlertTitle>
        <AlertDescription>You can turn your identity provider on now.</AlertDescription>
      </Alert>
    );
  }
  return null;
}

/**
 * /setup: an organization's admin, from the link the platform gave them, sets up its company
 * sign-in. Without a session or a link there's nothing here but how to get a new link.
 */
export async function SetupPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const one = (name: string) => {
    const value = searchParams[name];
    return typeof value === "string" ? value : undefined;
  };
  const token = one("token");
  if (token) return <Start token={token} />;
  if (one("finished")) {
    return (
      <Notice title="Setup finished">
        This browser has left the setup page. To change something later, ask for a new setup link.
      </Notice>
    );
  }
  const target = await currentSetup();
  if (!target) {
    return (
      <Notice title="Your setup session has ended">
        Setup links work for a day. Ask for a new one where you got the last.
      </Notice>
    );
  }
  const view = await setupView(setupDeps(), target);
  const on = view.providers.some((provider) => provider.on);
  return (
    <div lang="en">
      <PageShell
        links={[]}
        actions={
          <form action={finishSetupAction}>
            <Button type="submit" intent="secondary" size="sm">
              I'm done
            </Button>
          </form>
        }
      >
        <PageHeader
          title={`Company sign-in for ${view.organizationName}`}
          description={`This page shows ${view.organizationName}'s settings only. It works in this browser until ${until.format(view.expiresAt)} UTC.`}
        />
        <div className="setup-page__steps">
          <Outcome tested={one("tested") !== undefined} done={one("done")} error={one("error")} />
          <Domains view={view} />
          <Provider view={view} />
          <Card>
            <CardHeader>
              <CardTitle asChild>
                <h2>3. Require it</h2>
              </CardTitle>
              <CardDescription>
                Optional. Until then, your people can also sign in with a password.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <RequireSsoForm
                requireSso={view.requireSso}
                ready={on}
                organizationName={view.organizationName}
              />
            </CardContent>
          </Card>
          <DirectorySync view={view} />
        </div>
      </PageShell>
    </div>
  );
}
