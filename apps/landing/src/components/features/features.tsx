import {
  ActivityIcon,
  ArrowLeftRightIcon,
  BotIcon,
  BuildingIcon,
  CpuIcon,
  GaugeIcon,
  KeyIcon,
  LanguagesIcon,
  LayoutDashboardIcon,
  LinkIcon,
  LogOutIcon,
  PaletteIcon,
  PlugIcon,
  SendIcon,
  ServerIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  TerminalIcon,
  UserPlusIcon,
  UsersIcon,
  WorkflowIcon,
} from "@nuvui/icons";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@nuvui/react";
import "./features.scss";

/** What's new, in a row of its own above the rest, each with what it's built on. */
const MCP_FEATURES = [
  {
    Icon: WorkflowIcon,
    title: "MCP clients sign in on their own",
    text: "MCP clients follow your MCP server's 401 here, register themselves with a metadata document or Dynamic Client Registration, and ask the person on a consent screen that says the app added itself.",
    builtOn: ["RFC 9728", "CIMD", "RFC 7591"],
  },
  {
    Icon: ArrowLeftRightIcon,
    title: "Agents act for people, not as them",
    text: "Token exchange trades the person's token for one meant for the next API, with the agent named in act, and only where that client's rules allow it.",
    builtOn: ["RFC 8693", "RFC 8707"],
  },
  {
    Icon: TerminalIcon,
    title: "An MCP server in a few lines",
    text: "nextidp publishes your MCP server's metadata, answers with the challenges MCP clients follow, and swaps tokens with exchangeToken().",
    builtOn: [
      "nextidp",
      "Express",
      "Hono",
      "Next.js",
      "FastAPI",
      "MCP Python SDK",
      "MCP C# SDK",
      "MCP Go SDK",
    ],
  },
];

const FEATURES = [
  {
    Icon: KeyIcon,
    title: "Sign-in, done properly",
    text: "Email and password, magic links and resets, plus Google, Microsoft, GitHub or your own OIDC provider when you set their keys.",
  },
  {
    Icon: SmartphoneIcon,
    title: "Two-factor and passkeys",
    text: "Authenticator apps with backup codes, or a passkey: a fingerprint, face or PIN on the person's own device instead of a password and a code. Each change asks for the password first.",
  },
  {
    Icon: ShieldCheckIcon,
    title: "Account security",
    text: "Change the password, see every device that's signed in, and sign out one of them or all of them.",
  },
  {
    Icon: UserPlusIcon,
    title: "Several accounts in one browser",
    text: "Up to five accounts signed in at once, switched from the top bar. When an app signs someone in, they pick which account, and Sign out signs out of all of them.",
  },
  {
    Icon: PlugIcon,
    title: "OpenID Connect",
    text: "Authorization code with PKCE, pushed authorization requests, rotating refresh tokens, discovery, a consent screen and token revocation.",
  },
  {
    Icon: ServerIcon,
    title: "Tokens for your APIs",
    text: "JWT access tokens for each API you list (RFC 8707), with your own scopes, only for the apps you linked to it.",
  },
  {
    Icon: CpuIcon,
    title: "Services, too",
    text: "Client credentials for jobs and queue consumers, each limited to the scopes its client was given.",
  },
  {
    Icon: LogOutIcon,
    title: "Sign out everywhere",
    text: "When a session ends, every app that holds a token for it gets a signed back-channel logout token.",
  },
  {
    Icon: LayoutDashboardIcon,
    title: "An admin for your apps",
    text: "Register clients on the admin page, or declare them in a file and run one command. Secrets are hashed and shown once.",
  },
  {
    Icon: BuildingIcon,
    title: "Company sign-in and organizations",
    text: "A company's people sign in through its own Okta, Entra ID, Google Workspace or Keycloak, over SAML or OpenID Connect. Your product can keep its customers here as organizations, each set up by its own admin from a link, with its directory creating and turning off accounts over SCIM.",
  },
  {
    Icon: UsersIcon,
    title: "People, managed",
    text: "Disable accounts, sign people out everywhere, require two-factor or change roles, with a history. Your products can ask too, and an admin approves.",
  },
  {
    Icon: ActivityIcon,
    title: "Who has access, and what happened",
    text: "See which apps hold access to someone and take it away. An activity log of sign-ins, failed sign-ins, consent and tokens, filtered by person, app and outcome, and exported to Excel.",
  },
  {
    Icon: SendIcon,
    title: "Webhooks",
    text: "Your services hear when someone signs up, is disabled or deleted, or loses an app's access, and when an app changes. Each event is signed with the server's keys, so there's no secret to share, and retried until it's delivered.",
  },
  {
    Icon: LinkIcon,
    title: "Shared session",
    text: "One sign-in across your subdomains, through a session cookie on the parent domain, for the apps you trust.",
  },
  {
    Icon: BotIcon,
    title: "Bot protection",
    text: "Cloudflare Turnstile on every form and on the endpoints behind them. On when its two keys are set, off otherwise.",
  },
  {
    Icon: GaugeIcon,
    title: "Rate limits",
    text: "Per client IP on sign-in, sign-up, codes, tokens and every email, behind a proxy you name.",
  },
  {
    Icon: LanguagesIcon,
    title: "In their language",
    text: "Sign-in, consent, the profile pages and the emails in English, Dutch or Tamil. You choose which are on; apps ask with ui_locales, and people pick in a menu.",
  },
  {
    Icon: PaletteIcon,
    title: "Themes",
    text: "Light, dark or the system's, six color themes from nuvui, and moving gradients on the sign-in pages.",
  },
];

export function Features() {
  return (
    <section className="section" id="features" aria-labelledby="features-title">
      <div className="section__inner">
        <div className="section__intro">
          <p className="section__eyebrow">Everything included</p>
          <h2 className="section__title" id="features-title">
            Everything between “Sign in” and a verified ID token, nothing sold separately
          </h2>
          <p className="section__lead">
            Social sign-in, two-factor, passkeys, company sign-in and organizations, directory sync,
            API tokens, sign-in for MCP servers, webhooks, an activity log, back-channel logout, bot
            protection and other languages aren't add-ons or paid tiers: they're in the image, on
            when you set their keys.
          </p>
        </div>
        <div className="features__spotlight">
          <p className="features__label" id="mcp">
            <Badge intent="primary">New</Badge>
            Built for MCP servers and the agents that call them
          </p>
          <ul className="features" aria-labelledby="mcp">
            {MCP_FEATURES.map(({ Icon, title, text, builtOn }) => (
              <li key={title}>
                <Card className="features__card features__card--new">
                  <CardHeader>
                    <span className="features__icon features__icon--new">
                      <Icon size={20} />
                    </span>
                    <CardTitle asChild>
                      <h3>{title}</h3>
                    </CardTitle>
                    <CardDescription>{text}</CardDescription>
                  </CardHeader>
                  <CardContent className="features__built-on">
                    <ul className="features__tags" aria-label="Built on">
                      {builtOn.map((tag) => (
                        <li key={tag}>
                          <Badge variant="outline">{tag}</Badge>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        </div>
        <ul className="features">
          {FEATURES.map(({ Icon, title, text }) => (
            <li key={title}>
              <Card className="features__card">
                <CardHeader>
                  <span className="features__icon">
                    <Icon size={20} />
                  </span>
                  <CardTitle asChild>
                    <h3>{title}</h3>
                  </CardTitle>
                  <CardDescription>{text}</CardDescription>
                </CardHeader>
              </Card>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
