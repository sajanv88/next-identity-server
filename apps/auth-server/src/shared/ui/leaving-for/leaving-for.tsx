"use client";

import { Alert, AlertActions, AlertDescription, AlertTitle, Button } from "@nuvui/react";
import { useEffect, useRef } from "react";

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
  title = "Taking you back to the app",
}: {
  url: string;
  /** Where the browser is going, in words. */
  title?: string;
}) {
  const navigated = useRef<string | null>(null);
  useEffect(() => {
    if (navigated.current === url) return;
    navigated.current = url;
    window.location.assign(url);
  }, [url]);

  return (
    <Alert intent="success" role="status">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>If nothing happens, continue yourself.</AlertDescription>
      <AlertActions>
        <Button asChild size="sm">
          <a href={url}>Continue</a>
        </Button>
      </AlertActions>
    </Alert>
  );
}
