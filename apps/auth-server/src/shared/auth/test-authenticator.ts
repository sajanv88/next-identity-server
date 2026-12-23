// A software WebAuthn authenticator for tests, written from the spec rather than from the
// library the server uses: an ES256 key from node:crypto, authenticator data, a "none"
// attestation and signatures built by hand.
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";

type CborValue = number | string | Uint8Array | Map<CborValue, CborValue> | CborValue[];

function head(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 0x100) return Buffer.from([(major << 5) | 24, length]);
  if (length < 0x10000) {
    const out = Buffer.alloc(3);
    out[0] = (major << 5) | 25;
    out.writeUInt16BE(length, 1);
    return out;
  }
  const out = Buffer.alloc(5);
  out[0] = (major << 5) | 26;
  out.writeUInt32BE(length, 1);
  return out;
}

function cbor(value: CborValue): Buffer {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  const entries = [...value.entries()].flatMap(([key, item]) => [cbor(key), cbor(item)]);
  return Buffer.concat([head(5, value.size), ...entries]);
}

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKUP_ELIGIBLE = 0x08;
const FLAG_BACKED_UP = 0x10;
const FLAG_ATTESTED_DATA = 0x40;

export type CreationOptions = { challenge: string; rp: { id?: string }; user: { id: string } };
export type RequestOptions = { challenge: string; rpId?: string };

/**
 * One passkey on one device. `origin` and `rpId` are what the browser would report; a test
 * changes them to play a phishing site. `userVerified: false` plays a key that only checks
 * presence, and `counter` can be set back to play a cloned one.
 */
export function createAuthenticator({
  origin,
  rpId,
  aaguid = Buffer.from("fbfc3007154e4ecc8c0b6e020557d7bd", "hex"),
}: {
  origin: string;
  rpId: string;
  aaguid?: Buffer;
}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const credentialId = randomBytes(16);
  let userHandle = "";
  const state = { origin, rpId, userVerified: true, counter: 0 };

  function authenticatorData(rp: string, attested?: Buffer): Buffer {
    const flags =
      FLAG_USER_PRESENT |
      (state.userVerified ? FLAG_USER_VERIFIED : 0) |
      FLAG_BACKUP_ELIGIBLE |
      FLAG_BACKED_UP |
      (attested ? FLAG_ATTESTED_DATA : 0);
    const count = Buffer.alloc(4);
    count.writeUInt32BE(state.counter);
    return Buffer.concat([sha256(rp), Buffer.from([flags]), count, attested ?? Buffer.alloc(0)]);
  }

  function clientData(type: string, challenge: string): Buffer {
    return Buffer.from(
      JSON.stringify({ type, challenge, origin: state.origin, crossOrigin: false }),
      "utf8",
    );
  }

  return {
    state,
    credentialId: b64url(credentialId),

    /** navigator.credentials.create(), as the browser hands it to the server. */
    create(options: CreationOptions) {
      userHandle = options.user.id;
      const coseKey = new Map<CborValue, CborValue>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x ?? "", "base64url")],
        [-3, Buffer.from(jwk.y ?? "", "base64url")],
      ]);
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(credentialId.length);
      const attested = Buffer.concat([aaguid, idLength, credentialId, cbor(coseKey)]);
      const attestationObject = cbor(
        new Map<CborValue, CborValue>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authenticatorData(state.rpId, attested)],
        ]),
      );
      return {
        id: b64url(credentialId),
        rawId: b64url(credentialId),
        type: "public-key",
        authenticatorAttachment: "platform",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(clientData("webauthn.create", options.challenge)),
          attestationObject: b64url(attestationObject),
          transports: ["internal", "hybrid"],
        },
      };
    },

    /** navigator.credentials.get() for a discoverable credential. */
    get(options: RequestOptions) {
      state.counter += 1;
      const data = authenticatorData(state.rpId);
      const client = clientData("webauthn.get", options.challenge);
      const signature = sign("sha256", Buffer.concat([data, sha256(client)]), {
        key: createPrivateKey(privateKey.export({ format: "pem", type: "pkcs8" })),
        dsaEncoding: "der",
      });
      return {
        id: b64url(credentialId),
        rawId: b64url(credentialId),
        type: "public-key",
        authenticatorAttachment: "platform",
        clientExtensionResults: {},
        response: {
          authenticatorData: b64url(data),
          clientDataJSON: b64url(client),
          signature: b64url(signature),
          userHandle,
        },
      };
    },
  };
}
