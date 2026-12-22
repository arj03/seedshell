// A persona's keys from its recovery phrase (PERSONA.md, Keys from the phrase), for the
// Persona app's view, which is the only place the phrase is ever typed or shown. A plain
// script after wordlist.js, so a view carries it; it defines one global, `PersonaPhrase`,
// and needs nothing but WebCrypto.
//
//   root    = PBKDF2-HMAC-SHA256(phrase, salt DOMAIN_PHRASE, 600,000 rounds)    slow, once
//   seed_R  = SHA-256(DOMAIN_RECOVERY ‖ root)             the recovery key's seed
//   seed_n  = SHA-256(DOMAIN_SEED ‖ root ‖ n u32)          the node's master seed at epoch n
//   R, K_n  = the keys seedkernel derives from those seeds  (deriveNodeKey, deriveHybridKey)
//   record 0 body = [2][0 u32][R][K_0];  persona id = SHA-256(DOMAIN_ID ‖ record 0 body)
//   record n body = [2][n u32][persona id][K_n], K_n zero in the record that closes it
//
// A key is derived from its seed, and signs, only by seedkernel's crypto, which a view does
// not have, so `plan` takes `keysOf(seeds)` and `sign(seed, msg)`: the shell's (seedshell
// view-lib `app.keysOf`, `app.sign`) in a view, and seedkernel's in a test. A phrase is 12
// BIP-39 English words: 128 bits and a 4-bit checksum, so a mistyped word is caught before
// it derives some other persona.

const PersonaPhrase = (() => {
  "use strict";
  const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const DOMAIN_PHRASE = ascii("persona-phrase-v1\0");
  const DOMAIN_SEED = ascii("persona-seed-v1\0");
  const DOMAIN_RECOVERY = ascii("persona-recovery-v1\0");
  const DOMAIN_ID = ascii("persona-id-v2\0");
  const DOMAIN_RECORD = ascii("persona-record-v2\0");
  const ROUNDS = 600000;
  const KEY = 1984;

  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const u32 = (v) => Uint8Array.of(v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  const subtle = () => {
    const s = globalThis.crypto && globalThis.crypto.subtle;
    if (!s) throw new Error("persona: this page has no WebCrypto");
    return s;
  };
  const sha256 = async (...parts) => new Uint8Array(await subtle().digest("SHA-256", concat(...parts)));

  /** A new phrase from 16 random bytes. */
  async function newPhrase(entropy) {
    if (!(entropy instanceof Uint8Array) || entropy.length !== 16) throw new Error("persona: a phrase takes 16 random bytes");
    const check = (await sha256(entropy))[0] >>> 4;
    const bits = [...entropy].map((b) => b.toString(2).padStart(8, "0")).join("") + check.toString(2).padStart(4, "0");
    return Array.from({ length: 12 }, (_, i) => PERSONA_WORDS[parseInt(bits.slice(i * 11, i * 11 + 11), 2)]).join(" ");
  }

  /** The phrase as it is derived from: 12 known words, lowercase, one space apart, whose
   *  checksum holds. Throws saying what is wrong. */
  async function normalise(phrase) {
    const words = String(phrase).toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (words.length !== 12) throw new Error(`persona: a phrase is 12 words, not ${words.length}`);
    const bits = words.map((w) => {
      const i = PERSONA_WORDS.indexOf(w);
      if (i < 0) throw new Error(`persona: "${w}" is not a phrase word`);
      return i.toString(2).padStart(11, "0");
    }).join("");
    const entropy = Uint8Array.from({ length: 16 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2));
    if (((await sha256(entropy))[0] >>> 4) !== parseInt(bits.slice(128), 2)) throw new Error("persona: the phrase's checksum does not hold; a word is wrong");
    return words.join(" ");
  }

  /** The phrase's root, from which every epoch's seed derives. Slow on purpose. */
  async function root(phrase, rounds = ROUNDS) {
    const key = await subtle().importKey("raw", new TextEncoder().encode(await normalise(phrase)), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await subtle().deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: DOMAIN_PHRASE, iterations: rounds }, key, 256));
  }

  /** The master seed of the node that holds the persona at epoch `n`. One way: it gives no
   *  other epoch's seed, nor the recovery key's. */
  const seed = (rootBytes, n) => sha256(DOMAIN_SEED, rootBytes, u32(n));

  /** Record `n`'s body: tag, index, the recovery key in record 0 and the persona id in any
   *  other, and the node key it names. */
  const recordBody = (n, id, key, recovery) =>
    concat(Uint8Array.of(2), u32(n), n === 0 ? recovery : id, key);

  /** What a node booted from the phrase at epoch `n` needs: its seed (to boot with), the
   *  persona id, and with `sign`, record `n` as the recovery key signs it, for the persona app
   *  to sign too. With `closing` that record names no key, and closes the persona. */
  async function plan(rootBytes, n, keysOf, sign = null, closing = false) {
    const seeds = [await sha256(DOMAIN_RECOVERY, rootBytes), await seed(rootBytes, 0),
      await seed(rootBytes, n)];
    const [recovery, k0, kn] = await keysOf(seeds);
    const id = await sha256(DOMAIN_ID, recordBody(0, null, k0, recovery));
    const body = recordBody(n, id, closing ? new Uint8Array(KEY) : kn, recovery);
    const record = sign && concat(body, await sign(seeds[0], concat(DOMAIN_RECORD, body)));
    return { epoch: n, seed: seeds[2], id, record };
  }

  /** How a node came by its key: its persona is new, or the key was the persona's already, or
   *  is its next. After the last two there may be posts to get back. */
  const NEW = 0, AGAIN = 1, NEXT = 2;
  /** The note the persona app keeps with the seed: [id 32][epoch u32][how u8][n u32]
   *  [record n bytes], the record as the recovery key signed it, or none. */
  const note = (p, how = NEW) => {
    const record = p.record ?? new Uint8Array(0);
    return concat(p.id, u32(p.epoch), Uint8Array.of(how), u32(record.length), record);
  };

  return { newPhrase, normalise, root, seed, recordBody, plan, note, ROUNDS, NEW, AGAIN, NEXT };
})();
