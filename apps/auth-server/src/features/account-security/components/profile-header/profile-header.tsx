import { Badge } from "@nuvui/react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { UserAvatar } from "@/shared/ui/user-avatar/user-avatar";
import type { AccountUser } from "../../types";
import "./profile-header.scss";

/**
 * The top of the profile pages: who's signed in, and the facts the tabs below change. The
 * picture is decoration beside the name, so it's hidden from screen readers.
 */
export function ProfileHeader({
  user,
  signInWith,
  locale,
  t,
}: {
  user: AccountUser;
  /** "Password and Google": how the account signs in. */
  signInWith: string;
  locale: string;
  t: Dictionary["profile"];
}) {
  const name = user.name.trim() || user.email;
  const joined = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const facts = [
    { label: t.memberSince, value: joined.format(user.createdAt) },
    { label: t.twoFactor, value: user.twoFactorEnabled ? t.on : t.off },
    { label: t.signsInWith, value: signInWith },
  ];
  return (
    <header className="profile-header">
      <div className="profile-header__who">
        <UserAvatar user={user} size="lg" />
        <div className="profile-header__about">
          <div className="profile-header__heading">
            <h1 className="profile-header__title">{name}</h1>
            {user.role === "admin" ? <Badge variant="outline">{t.admin}</Badge> : null}
          </div>
          <p className="profile-header__text">{format(t.signedInAs, { email: user.email })}</p>
        </div>
      </div>
      <dl className="profile-header__facts">
        {facts.map((fact) => (
          <div key={fact.label} className="profile-header__fact">
            <dt className="profile-header__label">{fact.label}</dt>
            <dd className="profile-header__value">{fact.value}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}
