import {
  Alert,
  AlertDescription,
  AlertTitle,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@nuvui/react";
import { db } from "@repo/db";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { RowsSkeleton } from "@/shared/ui/list-skeleton/list-skeleton";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { LANGUAGES_PATH, languagesView } from "../server/languages";
import { LanguagesForm } from "./languages-form/languages-form";

const TITLE = "Languages";
const DESCRIPTION = "The languages of the sign-in pages, My profile and the emails people get.";

/** How a language is picked, so turning one on isn't a surprise. */
function HowItsPicked() {
  return (
    <Alert intent="info" role="note">
      <AlertTitle>Which language someone sees</AlertTitle>
      <AlertDescription>
        Of the languages that are on: the one they chose in the language menu, else the one an app
        asks for (ui_locales), else their account's, else their browser's, else the default. Emails
        go out in their account's language. The admin screens stay in English.
      </AlertDescription>
    </Alert>
  );
}

/** The screen while it loads: the route's loading.tsx. */
export function LanguagesScreenSkeleton() {
  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <RowsSkeleton count={3} label="Loading the languages" />
    </>
  );
}

/** Checks the admin session itself. */
export async function LanguagesScreen() {
  await requireAdmin(LANGUAGES_PATH);
  const { rows, fromDeployment } = await languagesView(db, env().locales);
  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <HowItsPicked />
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Languages people can use</h2>
          </CardTitle>
          <CardDescription>
            {fromDeployment
              ? "As the deployment sets them (LOCALES and DEFAULT_LOCALE) until you save here."
              : "Saved here, in place of the deployment's LOCALES and DEFAULT_LOCALE."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <LanguagesForm rows={rows} />
        </CardContent>
      </Card>
    </>
  );
}
