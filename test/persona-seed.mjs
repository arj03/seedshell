// The Persona view's phrase code (persona-app/wordlist.js and phrase.js, plain scripts) in Node,
// with the public keys a seed gives taken from seedkernel's subkeys, and its signatures made
// under the persona app's scope, as seedshell's page does for a view (its `keys` and `sign`
// messages). The tests boot personas with it, by the steps the view takes.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deriveNodeKey, deriveHybridKey } from "seedkernel-wasm/subkeys";
import { appSignScope, identityService } from "seedkernel-wasm/identity";

import { fromJson, toJson } from "../browser/bytes.js";
import { appBundle, sodium, standUp } from "./nodes.mjs";

const file = (name) => readFileSync(fileURLToPath(new URL(`../assembly/persona-app/${name}`, import.meta.url)), "utf8");
export const PersonaPhrase = new Function(`${file("wordlist.js")}\n${file("phrase.js")}\nreturn PersonaPhrase;`)();

/** The public node keys of master seeds: [ed pk 32][ml pk 1952] each. */
export const keysOf = async (seeds) => seeds.map((seed) => {
  const identity = deriveNodeKey(sodium, seed);
  const key = new Uint8Array(1984);
  key.set(identity.publicKey, 0);
  key.set(deriveHybridKey(sodium, identity).publicKey, 32);
  return key;
});

/** A hybrid signature by the key a master seed gives, under the persona app's scope. */
export async function sign(seed, msg) {
  const scope = appSignScope(deriveNodeKey(sodium, seed), "persona");
  return identityService(sodium, scope)["identity/sign-hybrid"](msg);
}

/** A call of the persona view's on node `n` that must succeed. */
export async function act(n, request) {
  const a = fromJson(await n.ui("persona", toJson(request)));
  if (!a.ok) throw new Error(a.error);
  return a;
}

let desk = null;
/** A browser that has the Persona app and is linked to nobody, where a phrase is first typed. */
async function firstDesk() {
  desk ??= (async () => {
    const n = await standUp("desk");
    await n.install(await appBundle("persona"));
    return n;
  })();
  return await desk;
}

/** What the phrase of `root` signs on node `on`, which is linked to whoever knows the persona:
 *  what `say` takes. `ask` is the rest of `draft`'s, with a request where one is added. */
export async function signed(root, ask = {}, on = null) {
  const { seed, top } = await PersonaPhrase.topOf(root, keysOf);
  const draft = { op: "draft", top, salt: new Uint8Array(randomBytes(4)), ...ask };
  const { message, ref, posts, bodies } = await act(on ?? (await firstDesk()), draft);
  return { top, ref, posts, bodies, sig: await sign(seed, message) };
}

/** What booting a new device of the phrase of `root` takes, as the view does it: the node's
 *  identity, from a random seed, the note kept with that, and the node `from` whose Persona it
 *  goes on with: `on`, where the phrase is typed, by default where nobody knows the persona
 *  yet. The new device is called `name`, or takes over from the one named `after`, which is
 *  retired as it is, or from what it did first of `cut` on. */
export async function bootFrom(root, options = {}) {
  const { on = null, name = "laptop", after = null, cut = null } = options;
  const { id } = await PersonaPhrase.topOf(root, keysOf), seed = new Uint8Array(randomBytes(32));
  const found = on ? (await act(on, { op: "find", id: hex(id) })).devices : [];
  const old = after && found.findLast((d) => d.name === after);
  const request = await PersonaPhrase.request(id, seed, keysOf, sign);
  const retire = old ? [{ ref: old.ref, count: before(old, cut) }] : [];
  const ask = { name, over: old?.ref, request, retire };
  const from = on ?? (await firstDesk());
  await act(from, { op: "say", ...(await signed(root, ask, from)) });
  return { id, seed, identity: deriveNodeKey(sodium, seed), note: id, from };
}
const hex = (b) => Buffer.from(b).toString("hex");
/** How many updates device `d` had made before it first did `text`, or with none, null for
 *  all. */
export const before = (d, text) => (text ? d.acts.find((a) => a.text === text).count - 1 : null);

/** What booting as a device that asks to be one of persona `id`'s takes. */
export function deviceOf(id) {
  const seed = new Uint8Array(randomBytes(32));
  return { id, seed, identity: deriveNodeKey(sodium, seed), note: id };
}

/** What the view's `confirm` says of `latest`, the persona app's, where the user picks a
 *  version of each tree's posts, the first unless `pick` says, and cuts it from the first post
 *  that says `from` on, if any does. */
export function cutting(latest, from = null, pick = (versions) => versions[0]) {
  const cuts = {};
  for (const { key, tree, versions } of latest) {
    const { top, end, posts } = pick(versions), first = posts.find((p) => p.text === from);
    (cuts[key] ??= {})[tree] = { top, end, count: first ? first.count - 1 : end };
  }
  return cuts;
}
