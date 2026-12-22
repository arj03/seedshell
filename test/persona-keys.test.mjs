// Which keys of a persona count, tried at random: the rules as Persona's guest has them (`judge`
// and `sayAgain`, PERSONA.md, Which keys count), against a thief who signs anything with the
// keys they hold. They can copy any post of the persona's, as its id does not say who signed it,
// and make their own; they cannot sign with a key they do not have.
//
//   node --test test/persona-keys.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const guest = readFileSync(fileURLToPath(
  new URL("../assembly/persona-app/guest.js", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
/** The guest's function `name`, by its source. */
function sourceOf(name) {
  const from = guest.indexOf(`function ${name}(`);
  assert.ok(from >= 0, name);
  return guest.slice(from, guest.indexOf("\n}\n", from) + 3);
}
const OWN = "0".repeat(16), DEVICE = 1, ROUNDS = 30000;
const { judge, sayAgain } = new Function("retiring", "toHex", `
  const DEVICE = 1, ENDS = 2, OWN = "${OWN}", MAX_KEYS = 64, CLOSING = 0x7fffffff;
  const isDevice = (ref) => ref >= "8", numberOf = (ref) => parseInt(ref.slice(0, 8), 16);
  ${sourceOf("judge")} ${sourceOf("sayAgain")} return { judge, sayAgain };
`)((key) => ({ over: key.ref, key: null }), (b) => b);

let seed = 1;
const random = (n) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = (list) => list[random(list.length)];

/** A persona's posts about keys, and who signed which: `trees`, a signer's ref -> post refs. */
class World {
  constructor(from = null) {
    this.posts = new Map(from?.posts);
    this.trees = new Map([...(from?.trees ?? [[OWN, []]])].map(([k, v]) => [k, [...v]]));
  }
  make({ by = OWN, over = null, key = null }) {
    const ref = "8" + String(this.posts.size + 1).padStart(15, "0");
    this.posts.set(ref, { kind: DEVICE, ref, by, over, key, post: ref, thread: 0, name: "" });
    return ref;
  }
  sign(signer, ref) { this.trees.set(signer, [...(this.trees.get(signer) ?? []), ref]); }
  read() {
    const signed = [...this.trees].flatMap(([signer, refs]) =>
      refs.map((ref) => ({ ...this.posts.get(ref), signer })));
    return judge(OWN, signed);
  }
  live() { return [...this.read().keys.values()].filter((k) => k.live).map((k) => k.ref); }
  /** `signer` retires `ref`, and says of the keys below it, or with the phrase of all there are,
   *  what the user `says`. */
  retire(signer, ref, says) {
    const { places } = this.read();
    const own = places.find((p) => p.keys.some((k) => k.ref === ref));
    const below = places.filter((p) => p !== own && (signer === OWN || p.above.includes(ref)));
    if (signer === OWN) this.trees.set(OWN, own.keys.map((k) => k.ref));
    const { again, items } = sayAgain(below, says);
    for (const { post } of again) this.sign(signer, post);
    for (const item of [{ over: own.keys.at(-1).ref }, ...items]) this.sign(signer, this.make(item));
  }
}

/** A persona its owner has used for a while: the world, and the keys of theirs. */
function used() {
  const w = new World(), honest = new Set();
  const add = (signer, more) => {
    const ref = w.make({ by: signer, key: "honest", ...more });
    honest.add(ref);
    w.sign(signer, ref);
  };
  add(OWN);
  for (let i = random(6); i > 0; i--) {
    const { keys } = w.read(), ref = pick(w.live());
    if (!ref) break;
    if (random(3)) {
      add(random(4) ? ref : OWN);
      continue;
    }
    const signer = pick(keys.get(ref).place.above), says = {};
    for (const { keys: held, end } of w.read().places) says[held.at(-1).ref] = end ? "retired" : "use";
    w.retire(signer, ref, says);
    if (random(2)) add(signer, { over: ref });
  }
  return { w, honest };
}

test("a thief with a device's key: nothing above or beside it moves, and retired they are out", () => {
  let thefts = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const { w, honest } = used(), before = w.read(), live = w.live();
    if (!live.length) continue;
    thefts++;
    const stolen = pick(live), old = [...honest].filter((r) => !live.includes(r));
    // At times an old key, retired before, is in the thief's hands too.
    const hands = [stolen, ...(old.length && random(2) ? [pick(old)] : [])];
    const t = new World(w), taken = hands.slice();
    for (let i = 1 + random(7); i > 0; i--) {
      const signer = pick(hands), all = [...t.posts.keys()], what = random(4);
      if (what === 0) {
        t.sign(signer, pick(all));
        continue;
      }
      const ref = t.make(what === 1 ? { by: pick([OWN, ...all]), key: "thief" }
        : { by: pick([OWN, ...all]), over: pick(all), key: what === 2 ? "thief" : null });
      t.sign(signer, ref);
      if (t.posts.get(ref).key) hands.push(ref);
    }
    const place = before.keys.get(stolen).place, now = t.read();
    const holds = (fine, why) => {
      if (fine) return;
      const trees = [...t.trees], posts = [...t.posts.values()];
      assert.fail(`round ${round}: ${why} ${JSON.stringify({ stolen, taken, posts, trees })}`);
    };
    const isBelow = (k) => k.place.above.includes(stolen);
    for (const k of before.keys.values()) {
      holds(isBelow(k) || now.keys.get(k.ref)?.live === k.live, `${k.ref} moved`);
    }
    for (const k of now.keys.values()) {
      holds(before.keys.has(k.ref) || isBelow(k), `${k.ref} came`);
    }

    // A key above it retires it, and the user says which of the others are theirs.
    const says = {};
    for (const k of before.keys.values()) {
      const last = k.place.keys.at(-1).ref === k.ref;
      if (last) says[k.ref] = k.place.end ? "retired" : "use";
    }
    t.retire(pick(place.above), stolen, says);
    const after = t.read();
    for (const k of after.keys.values()) {
      holds(honest.has(k.ref), `${k.ref}, the thief's, is still there`);
      holds(!k.live || (live.includes(k.ref) && k.ref !== stolen), `${k.ref} is in use`);
    }
    for (const ref of live) {
      holds(ref === stolen || after.keys.get(ref)?.live, `${ref}, the user's, was lost`);
    }
  }
  assert.ok(thefts > ROUNDS / 2, `${thefts} thefts`);
});
