import type { Page } from "@playwright/test";

// The device: Chromium's virtual authenticator over CDP, one per page, which keeps its passkeys
// for that page. It holds discoverable credentials and verifies the person, as a phone or a
// laptop's fingerprint reader does, and answers without anyone touching it.

export async function addDevice(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}
