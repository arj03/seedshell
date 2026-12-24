// A persona's keys from its recovery phrase (PERSONA.md, Keys from the phrase), for the
// Persona app's view, which is the only place the phrase is ever typed or shown. A plain
// script after wordlist.js, so a view carries it; it defines one global, `PersonaPhrase`,
// and needs nothing but WebCrypto.
//
//   root       = PBKDF2-HMAC-SHA256(phrase, salt DOMAIN_PHRASE, 600,000 rounds)    slow, once
//   top seed   = SHA-256(DOMAIN_TOP ‖ root)
//   top key    = the key seedkernel derives from that seed  (deriveNodeKey, deriveHybridKey)
//   persona id = SHA-256(top key)
//
// A key is derived from its seed, and signs, only by seedkernel's crypto, which a view does
// not have, so these take `keysOf(seeds)` and `sign(seed, msg)`: the shell's (seedshell
// view-lib `app.keysOf`, `app.sign`) in a view, and seedkernel's in a test. A phrase is 12
// BIP-39 English words: 128 bits and a 4-bit checksum, so a mistyped word is caught before
// it derives some other persona.

const PersonaPhrase = (() => {
  "use strict";
  const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const DOMAIN_PHRASE = ascii("persona-phrase-v1\0");
  const DOMAIN_TOP = ascii("persona-top-v1\0");
  const DOMAIN_DEVICE = ascii("persona-device-v3\0");
  const ROUNDS = 600000;

  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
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

  /** The phrase's root, from which the top key's seed derives. Slow on purpose. */
  async function root(phrase, rounds = ROUNDS) {
    const key = await subtle().importKey("raw", new TextEncoder().encode(await normalise(phrase)), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await subtle().deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: DOMAIN_PHRASE, iterations: rounds }, key, 256));
  }

  /** The top key a phrase's root gives, with its seed, and the persona's id: { seed, top, id }. */
  async function topOf(rootBytes, keysOf) {
    const seed = await sha256(DOMAIN_TOP, rootBytes), [top] = await keysOf([seed]);
    return { seed, top, id: await sha256(top) };
  }

  /** The request of the node key `seed` gives to be a device of persona `id`, which asks the
   *  phrase, as the persona app reads one. */
  async function request(id, seed, keysOf, sign) {
    const [key] = await keysOf([seed]), body = concat(id, key, new Uint8Array(8));
    return concat(body, await sign(seed, concat(DOMAIN_DEVICE, body)));
  }

  return { newPhrase, normalise, root, topOf, request, ROUNDS };
})();
