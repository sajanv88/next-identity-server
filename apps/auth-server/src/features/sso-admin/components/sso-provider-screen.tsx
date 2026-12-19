import { TrashIcon } from "@nuvui/icons";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@nuvui/react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyableValue } from "@/shared/ui/copyable-value/copyable-value";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { providerForAdmin, SSO_PATH } from "../server/providers";
import type { SsoProviderView } from "../types";
import { DeleteProviderDialog } from "./delete-provider-dialog/delete-provider-dialog";
import {
  DomainsForm,
  MetadataForm,
  SecretForm,
  SettingsForm,
  VerifyDomainsForm,
} from "./provider-forms/provider-forms";
import { ProviderStatus } from "./sso-providers-screen";
import "./sso-provider-screen.scss";

const dayFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

function OidcSetup({
  name,
  providerId,
  oidc,
}: {
  name: string;
  providerId: string;
  oidc: NonNullable<SsoProviderView["oidc"]>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>In the identity provider</h2>
        </CardTitle>
        <CardDescription>
          The app for this server in {name}'s identity provider needs this redirect address, and the
          openid, email and profile scopes.
        </CardDescription>
      </CardHeader>
      <CardContent className="sso-provider-screen__stack">
        <dl className="sso-provider-screen__facts">
          <dt className="sso-provider-screen__term">Redirect URI</dt>
          <dd className="sso-provider-screen__detail">
            <CopyableValue value={oidc.redirectUri} label="Redirect URI" />
          </dd>
          <dt className="sso-provider-screen__term">Issuer</dt>
          <dd className="sso-provider-screen__detail sso-provider-screen__value">{oidc.issuer}</dd>
          {oidc.clientId ? (
            <>
              <dt className="sso-provider-screen__term">Client ID</dt>
              <dd className="sso-provider-screen__detail sso-provider-screen__value">
                {oidc.clientId}
              </dd>
            </>
          ) : null}
        </dl>
        <SecretForm providerId={providerId} />
      </CardContent>
    </Card>
  );
}

function CertificateNotice({ saml }: { saml: NonNullable<SsoProviderView["saml"]> }) {
  if (!saml.certificateWarning) return null;
  return (
    <Alert intent={saml.certificateWarning === "expired" ? "danger" : "warning"}>
      <AlertTitle>
        {saml.certificateWarning === "expired"
          ? "The signing certificate has expired"
          : "The signing certificate expires soon"}
      </AlertTitle>
      <AlertDescription>
        Sign-ins stop working when it does. Once the identity provider has a new one, replace the
        metadata below.
      </AlertDescription>
    </Alert>
  );
}

function SamlSetup({
  name,
  providerId,
  saml,
}: {
  name: string;
  providerId: string;
  saml: NonNullable<SsoProviderView["saml"]>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>In the identity provider</h2>
        </CardTitle>
        <CardDescription>
          The SAML app for this server in {name}'s identity provider needs these, or our metadata
          from its address. It sends the email address as the NameID, and signs its assertions.
        </CardDescription>
      </CardHeader>
      <CardContent className="sso-provider-screen__stack">
        <CertificateNotice saml={saml} />
        <dl className="sso-provider-screen__facts">
          <dt className="sso-provider-screen__term">ACS URL</dt>
          <dd className="sso-provider-screen__detail">
            <CopyableValue value={saml.acsUrl} label="ACS URL" />
          </dd>
          <dt className="sso-provider-screen__term">Entity ID</dt>
          <dd className="sso-provider-screen__detail">
            <CopyableValue value={saml.entityId} label="Entity ID" />
          </dd>
          <dt className="sso-provider-screen__term">Our metadata</dt>
          <dd className="sso-provider-screen__detail">
            <CopyableValue value={saml.metadataUrl} label="Metadata URL" />
          </dd>
          {saml.requestSigningCertificate ? (
            <>
              <dt className="sso-provider-screen__term">Our signing certificate</dt>
              <dd className="sso-provider-screen__detail">
                <CopyableValue value={saml.requestSigningCertificate} label="Signing certificate" />
              </dd>
            </>
          ) : null}
          {saml.idpEntityId ? (
            <>
              <dt className="sso-provider-screen__term">Their entity ID</dt>
              <dd className="sso-provider-screen__detail sso-provider-screen__value">
                {saml.idpEntityId}
              </dd>
            </>
          ) : null}
          <dt className="sso-provider-screen__term">Certificate expires</dt>
          <dd className="sso-provider-screen__detail">
            {saml.certificatesExpire.map((date) => dayFormat.format(new Date(date))).join(", ")}
          </dd>
        </dl>
        <MetadataForm providerId={providerId} />
      </CardContent>
    </Card>
  );
}

function Domains({ provider }: { provider: SsoProviderView }) {
  const unverified = provider.domains.some((domain) => !domain.verified);
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Domains</h2>
        </CardTitle>
        <CardDescription>
          {unverified
            ? "Create a TXT record for each domain that isn't verified, then check them. People sign in through this provider only at verified domains."
            : "Verified: people with these addresses sign in through this provider."}
        </CardDescription>
      </CardHeader>
      <CardContent className="sso-provider-screen__stack">
        {provider.domains.map(({ domain, verified, record }) => (
          <section key={domain} className="sso-provider-screen__domain" aria-label={domain}>
            <div className="sso-provider-screen__domain-name">
              <strong>{domain}</strong>
              {verified ? (
                <Badge intent="success">Verified</Badge>
              ) : (
                <Badge intent="warning">Not verified</Badge>
              )}
            </div>
            {verified ? null : (
              <dl className="sso-provider-screen__facts">
                <dt className="sso-provider-screen__term">Record name</dt>
                <dd className="sso-provider-screen__detail">
                  <CopyableValue value={record.name} label="Record name" />
                </dd>
                <dt className="sso-provider-screen__term">Value</dt>
                <dd className="sso-provider-screen__detail">
                  <CopyableValue value={record.value} label="Record value" />
                </dd>
              </dl>
            )}
          </section>
        ))}
        {unverified ? <VerifyDomainsForm providerId={provider.providerId} /> : null}
        <DomainsForm
          providerId={provider.providerId}
          domains={provider.domains.map((d) => d.domain)}
        />
      </CardContent>
    </Card>
  );
}

function DangerZone({ provider }: { provider: SsoProviderView }) {
  return (
    <Card className="sso-provider-screen__danger">
      <CardHeader>
        <CardTitle asChild>
          <h2 id="sso-danger-heading">Danger zone</h2>
        </CardTitle>
        <CardDescription>This can't be undone.</CardDescription>
      </CardHeader>
      <CardContent>
        <ItemGroup variant="outline" aria-labelledby="sso-danger-heading">
          <Item>
            <ItemMedia variant="icon">
              <TrashIcon size={16} aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Delete the provider</ItemTitle>
              <ItemDescription>
                Signs out everyone who came through it. Their accounts stay.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <DeleteProviderDialog providerId={provider.providerId} name={provider.name} />
            </ItemActions>
          </Item>
        </ItemGroup>
      </CardContent>
    </Card>
  );
}

/** /admin/sso/[providerId]. Checks the admin session in its page. */
export async function SsoProviderScreen({ providerId }: { providerId: string }) {
  const provider = await providerForAdmin(providerId);
  if (!provider) notFound();
  const protocol = provider.protocol === "saml" ? "SAML" : "OpenID Connect";
  const accounts = provider.accounts === 1 ? "1 account" : `${provider.accounts} accounts`;
  return (
    <>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link href={SSO_PATH}>Single sign-on</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{provider.name}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <PageHeader
        title={provider.name}
        description={`${protocol} · ${accounts}`}
        action={<ProviderStatus provider={provider} />}
      />
      {provider.disabled ? (
        <Alert intent="warning">
          <AlertTitle>Disabled</AlertTitle>
          <AlertDescription>
            Nobody signs in through {provider.name} until it's enabled.
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="sso-provider-screen">
        <Domains provider={provider} />
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Sign-in</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <SettingsForm provider={provider} />
          </CardContent>
        </Card>
        {provider.oidc ? (
          <OidcSetup name={provider.name} providerId={provider.providerId} oidc={provider.oidc} />
        ) : null}
        {provider.saml ? (
          <SamlSetup name={provider.name} providerId={provider.providerId} saml={provider.saml} />
        ) : null}
        <DangerZone provider={provider} />
      </div>
    </>
  );
}
