import type { Metadata } from "next";
import { SetupPage } from "@/features/organization-setup";

export const metadata: Metadata = {
  title: "Set up company sign-in",
  robots: { index: false, follow: false },
};

// Reads the setup session's cookie: blocks on it, by design.
export const instant = false;

export default async function Page({ searchParams }: PageProps<"/setup">) {
  return <SetupPage searchParams={await searchParams} />;
}
