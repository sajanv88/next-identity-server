"use client";

import { Badge, NavbarLink, VisuallyHidden } from "@nuvui/react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** A link of the bar; `waiting` is how many things there wait for the person, as a badge. */
export type ShellLink = {
  href: Route;
  label: string;
  waiting?: number;
  /** "waiting", after the count, for screen readers, in the page's language. */
  waitingLabel?: string;
};

/**
 * The shell's links, marked `current` from the router. Rendered twice by PageShell, in the bar
 * and in the narrow-screen panel, as nuvui's Navbar expects. The client part is only this.
 */
export function PageShellLinks({ links }: { links: ShellLink[] }) {
  const pathname = usePathname();
  return links.map((link) => (
    <NavbarLink
      key={link.href}
      asChild
      current={pathname === link.href || pathname.startsWith(`${link.href}/`)}
    >
      <Link href={link.href}>
        {link.label}
        {link.waiting ? (
          <Badge intent="primary" className="page-shell__waiting">
            {link.waiting}
            <VisuallyHidden> {link.waitingLabel ?? "waiting"}</VisuallyHidden>
          </Badge>
        ) : null}
      </Link>
    </NavbarLink>
  ));
}
