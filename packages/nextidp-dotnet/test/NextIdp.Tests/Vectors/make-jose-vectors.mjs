// Writes jose-ed25519.json. From packages/nextidp-dotnet:
// node test/NextIdp.Tests/Vectors/make-jose-vectors.mjs ../nextidp/node_modules/jose/dist/webapi/index.js test/NextIdp.Tests/Vectors/jose-ed25519.json

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [joseEntry, out] = process.argv.slice(2);
const { generateKeyPair, exportJWK, SignJWT } = await import(pathToFileURL(joseEntry).href);

const ISSUER = "https://auth.example.test";
const API_URL = "https://api.example.test";
const iat = Date.UTC(2026, 11, 16, 9, 0, 0) / 1000;
const { publicKey, privateKey } = await generateKeyPair("Ed25519");
const jwk = { ...(await exportJWK(publicKey)), kid: "jose-1", use: "sig" };

const sign = (alg) =>
  new SignJWT({
    sub: "user-1",
    client_id: "client-123",
    azp: "client-123",
    scope: "openid orders:read",
    jti: "jose-vector",
  })
    .setProtectedHeader({ alg, kid: "jose-1", typ: "at+jwt" })
    .setIssuer(ISSUER)
    .setAudience([API_URL])
    .setIssuedAt(iat)
    .setExpirationTime(iat + 600)
    .sign(privateKey);

const vectors = {
  description:
    "Ed25519 JWT access tokens signed by jose (the auth server's JOSE library), to check that nextidp accepts exactly what it produces.",
  jose: "6.2.18",
  issuedAt: iat,
  jwk,
  ed25519: await sign("Ed25519"),
  eddsa: await sign("EdDSA"),
};
writeFileSync(out, `${JSON.stringify(vectors, null, 2)}\n`);
