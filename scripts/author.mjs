// The author key that signs every bundle here, minted by the first build. It lives in the
// repo root, not in bundle/ (which gets wiped).

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { hybridAuthorKeysFromSeed } from "seedkernel-wasm/bundle-author";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const keyPath = join(root, "author.key");

/** The author key set, minting the key file if missing. */
export function authorKeys(sodium) {
  if (!existsSync(keyPath)) {
    writeFileSync(keyPath, Buffer.from(sodium.crypto_sign_keypair().privateKey).toString("hex"), { mode: 0o600 });
    console.log(`  minted author key → ${keyPath}`);
  }
  const sk = Uint8Array.from(Buffer.from(readFileSync(keyPath, "utf8").trim(), "hex"));
  return hybridAuthorKeysFromSeed(sodium, sk.slice(0, 32));
}
