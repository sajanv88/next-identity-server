import { ScanLineIcon } from "@nuvui/icons";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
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
import { MAX_PASSKEYS } from "@/shared/auth/passkeys";
import { format } from "@/shared/i18n/format";
import { getI18n } from "@/shared/i18n/server";
import type { PasskeyRow } from "../../types";
import { AddPasskeyDialog } from "./add-passkey-dialog";
import { PasskeyActions } from "./passkey-actions";
import "./passkey-settings.scss";

/** The account's passkeys, each with Rename and Remove, and Add a passkey behind the password. */
export async function PasskeySettings({ passkeys }: { passkeys: PasskeyRow[] }) {
  const { locale, t } = await getI18n();
  const text = t.passkeySettings;
  const added = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const full = passkeys.length >= MAX_PASSKEYS;
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2 id="passkeys-title">{text.title}</h2>
        </CardTitle>
        <CardDescription>{text.description}</CardDescription>
      </CardHeader>
      <CardContent>
        {passkeys.length === 0 ? (
          <p className="passkey-settings__empty">{text.empty}</p>
        ) : (
          <ItemGroup variant="outline" aria-labelledby="passkeys-title">
            {passkeys.map((passkey) => {
              const label = passkey.label || text.unnamed;
              return (
                <Item key={passkey.id}>
                  <ItemMedia variant="icon">
                    <ScanLineIcon size={16} aria-hidden="true" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle id={`passkey-${passkey.id}`}>
                      {label}
                      <Badge intent="neutral" variant="outline" className="passkey-settings__badge">
                        {passkey.synced ? text.synced : text.oneDevice}
                      </Badge>
                    </ItemTitle>
                    <ItemDescription>
                      {format(text.added, { date: added.format(new Date(passkey.createdAt)) })}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <PasskeyActions id={passkey.id} label={label} name={passkey.label} t={text} />
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
        )}
      </CardContent>
      <CardFooter>
        {full ? (
          <p className="passkey-settings__empty">{text.full}</p>
        ) : (
          <AddPasskeyDialog t={text} />
        )}
      </CardFooter>
    </Card>
  );
}
