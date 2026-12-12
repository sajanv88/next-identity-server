import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import adminLanguages from "@/content/docs/admin-languages.png";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable } from "../content/content";
import { Shot } from "../shot/shot";

export function Languages() {
  return (
    <Section id="languages" title="Languages">
      <p className="article__text">
        The sign-in pages, the consent screen, My profile and the emails people get come in English,
        Dutch and Tamil. English is on by default. Turn others on with <C>LOCALES</C>, or on{" "}
        <C>/admin/languages</C>, where an admin's choice then wins over the setting. The admin
        screens stay in English.
      </p>
      <Code
        language="dotenv"
        title=".env"
        label="Languages"
        code={`LOCALES=en,nl,ta
DEFAULT_LOCALE=en`}
      />
      <Shot
        src={adminLanguages}
        alt="The Languages screen: English, Nederlands and Tamil each with a switch, all on, and English as the default language."
        caption="/admin/languages: which languages are on, and the default."
      />
      <p className="article__text">Of the languages that are on, the first that applies wins:</p>
      <DataTable
        caption="Which language someone sees"
        head={["", "From"]}
        rows={[
          ["1", "The language menu, beside the appearance menu: what they chose in this browser"],
          [
            "2",
            <>
              The app's request: <C key="u">ui_locales</C> (OpenID Connect)
            </>,
          ],
          ["3", "Their account: the language they signed up in, or chose on My profile"],
          [
            "4",
            <>
              Their browser's <C key="a">Accept-Language</C>
            </>,
          ],
          [
            "5",
            <>
              <C key="d">DEFAULT_LOCALE</C>, or the default chosen on the admin screen
            </>,
          ],
        ]}
      />
      <p className="article__text">
        Emails go out in the account's language, including those an admin's action sends. The
        address of a page never changes with the language: <C>/login</C> is <C>/login</C> in every
        one.
      </p>
      <Alert intent="warning" role="note">
        <AlertTitle>Read a translation before you turn it on</AlertTitle>
        <AlertDescription>
          The Dutch and Tamil translations are new. Have someone who speaks the language read the
          sign-in pages and the emails first.
        </AlertDescription>
      </Alert>

      <Subheading id="languages-apps">Asking from an app</Subheading>
      <p className="article__text">
        An app sends <C>ui_locales</C> with its sign-in, a space-separated list in order of
        preference. It's kept through sign-up, two-factor, the email round trip and consent.
      </p>
      <Code
        language="http"
        title="The authorization request"
        label="ui_locales"
        code={"GET /api/auth/oauth2/authorize?client_id=…&scope=openid&ui_locales=ta%20en&…"}
      />

      <Subheading id="languages-add">Adding a language</Subheading>
      <p className="article__text">
        Every string is in <C>apps/auth-server/src/shared/i18n/dictionaries/en.json</C>. Copy it to
        a file named after the language's code, translate the values (keep every{" "}
        <C>{"{placeholder}"}</C> as it is), add the code to <C>SHIPPED_LOCALES</C> and the
        dictionaries list, and run the tests: they fail on a missing string, an extra one, or a lost
        placeholder. Pull requests with a new language are welcome.
      </p>
    </Section>
  );
}
