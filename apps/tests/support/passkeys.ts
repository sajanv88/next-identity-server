import type { Page } from "@playwright/test";

// The device: Chromium's virtual authenticator over CDP, one per page, which keeps its passkeys
// for that page. It holds discoverable credentials and verifies the person, as a phone or a
// laptop's fingerprint reader does, and answers without anyone touching it. That includes the
// browser's autofill offer, as if the person picked their passkey there, so a page that should
// sign in only through the button is told autofill isn't available.

export async function addDevice(page: Page, { autofill = false } = {}): Promise<void> {
  if (!autofill) {
    await page.addInitScript(() => {
      if (typeof PublicKeyCredential === "function") {
        PublicKeyCredential.isConditionalMediationAvailable = async () => false;
      }
    });
  }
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
