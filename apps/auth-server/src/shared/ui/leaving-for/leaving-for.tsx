"use client";

import { Alert, AlertActions, AlertDescription, AlertTitle, Button } from "@nuvui/react";
import { useEffect, useRef } from "react";
import { useI18n } from "@/shared/i18n/client";

/**
 * On the way back to an app (its redirect URI, on another site). With JavaScript the browser
 * goes there at once; without it, this is a link to follow. A server redirect can't do it:
 * after a form POST, `form-action 'self'` blocks redirects to other sites.
 *
 * It navigates once per URL, even when the effect runs twice (Strict Mode in development): the
 * URL usually carries an authorization code, and a second request with it makes the auth
 * server revoke what the first one was issued (RFC 6749 4.1.2).
 */
export function LeavingFor({
  url,
  title,
}: {
  url: string;
  /** Where the browser is going, in words; "Taking you back to the app" by default. */
  title?: string;
}) {
  const { common } = useI18n();
  const navigated = useRef<string | null>(null);
  useEffect(() => {
    if (navigated.current === url) return;
    navigated.current = url;
    window.location.assign(url);
  }, [url]);

  return (
    <Alert intent="success" role="status">
      <AlertTitle>{title ?? common.leaving.title}</AlertTitle>
      <AlertDescription>{common.leaving.body}</AlertDescription>
      <AlertActions>
        <Button asChild size="sm">
          <a href={url}>{common.leaving.continue}</a>
        </Button>
      </AlertActions>
    </Alert>
  );
}
