import "reflect-metadata";
import * as x509 from "@peculiar/x509";

const ALGORITHM = {
  name: "RSASSA-PKCS1-v1_5",
  hash: "SHA-256",
  publicExponent: new Uint8Array([1, 0, 1]),
  modulusLength: 2048,
};

const TEN_YEARS_MS = 10 * 365 * 86_400_000;

function pemOf(label: string, der: ArrayBuffer): string {
  const lines =
    Buffer.from(der)
      .toString("base64")
      .match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

/**
 * An RSA key and a self-signed certificate for it, in PEM: what this server signs a company's
 * SAML sign-in requests with when its identity provider asks for that, and what the IdP
 * checks them with. It signs requests only, so it can't sign anyone in.
 */
export async function selfSignedSigningKey(
  commonName: string,
  notAfter = new Date(Date.now() + TEN_YEARS_MS),
): Promise<{ privateKey: string; certificate: string }> {
  x509.cryptoProvider.set(crypto);
  const keys = (await crypto.subtle.generateKey(ALGORITHM, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: Date.now().toString(16),
    name: `CN=${commonName.replace(/[,=+<>#;"\\]/g, " ")}`,
    notBefore: new Date(Date.now() - 86_400_000),
    notAfter,
    signingAlgorithm: ALGORITHM,
    keys,
  });
  return {
    privateKey: pemOf("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", keys.privateKey)),
    certificate: certificate.toString("pem"),
  };
}
