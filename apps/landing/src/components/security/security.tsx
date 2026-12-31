import { ActivityIcon, CheckCircleIcon, DatabaseIcon, LockIcon, PackageIcon } from "@nuvui/icons";
import "./security.scss";

/** The decisions an identity provider most often gets wrong, made for you. */
const DEFAULTS = [
  {
    title: "PKCE on every sign-in",
    text: "S256 only, no implicit flow, and every app linked by an admin to the APIs it may call.",
  },
  {
    title: "Secrets that can't leak back",
    text: "Client secrets are stored hashed and shown once. A reused refresh token revokes its whole family.",
  },
  {
    title: "A strict Content Security Policy",
    text: "A fresh nonce on every page, form-action 'self', and the usual security headers.",
  },
  {
    title: "Nothing to learn from an answer",
    text: "Sign-up, resets and magic links answer the same whether or not an email has an account.",
  },
  {
    title: "Checked on the server, every time",
    text: "Every action checks the session and validates its input; every redirect is checked too.",
  },
  {
    title: "Tested over HTTP",
    text: "The real configuration is driven over HTTP in tests, and a browser suite plays every flow.",
  },
];

/** How it's shipped and run. */
const OPERATIONS = [
  {
    Icon: PackageIcon,
    title: "One image, built once",
    text: "amd64 and arm64 on GitHub's registry, with provenance and an SBOM. A release retags it; it's never rebuilt.",
  },
  {
    Icon: DatabaseIcon,
    title: "Your PostgreSQL",
    text: "Migrations run as a job before each rollout, from the same image. Backups are your database's.",
  },
  {
    Icon: LockIcon,
    title: "Locked down",
    text: "Non-root, a read-only filesystem, every capability dropped, secrets from a Secret you create.",
  },
  {
    Icon: ActivityIcon,
    title: "Observable",
    text: "Health and readiness probes, autoscaling, a disruption budget, and traces and metrics over OpenTelemetry.",
  },
];

export function Security() {
  return (
    // Dark in either theme: nuvui's tokens follow data-theme on any element.
    <section
      className="section security"
      data-theme="dark"
      id="security"
      aria-labelledby="security-title"
    >
      <div className="section__inner">
        <div className="section__intro">
          <p className="section__eyebrow">Security and operations</p>
          <h2 className="section__title" id="security-title">
            Careful by default, and run like the rest of your stack
          </h2>
          <p className="section__lead">
            The settings that matter come set, and it deploys with the tools your platform team
            already uses: Docker, Helm, Argo CD and OpenTelemetry.
          </p>
        </div>
        <div className="security__columns">
          <ul className="security__list" aria-label="On by default">
            {DEFAULTS.map((item) => (
              <li key={item.title} className="security__item">
                <CheckCircleIcon size={20} className="security__check" />
                <div>
                  <h3 className="security__title">{item.title}</h3>
                  <p className="security__text">{item.text}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="security__ops" id="deploy">
            <h3 className="security__ops-title">Deployment</h3>
            <ul className="security__facts">
              {OPERATIONS.map(({ Icon, title, text }) => (
                <li key={title} className="security__fact">
                  <span className="security__icon">
                    <Icon size={18} />
                  </span>
                  <div>
                    <h4 className="security__title">{title}</h4>
                    <p className="security__text">{text}</p>
                  </div>
                </li>
              ))}
            </ul>
            <p className="security__registry">
              <code className="security__registry-code">ghcr.io/sajanv88/auth-server</code> and the
              chart at{" "}
              <code className="security__registry-code">
                oci://ghcr.io/sajanv88/charts/auth-server
              </code>
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
