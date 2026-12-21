// The Persona view's phrase code (persona-app/wordlist.js and phrase.js, plain scripts) in Node,
// with the public keys a seed gives taken from seedkernel's subkeys, and its signatures made
// under the persona app's scope, as seedshell's page does for a view (its `keys` and `sign`
// messages). The tests boot personas with it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deriveNodeKey, deriveHybridKey } from "seedkernel-wasm/subkeys";
import { appSignScope, identityService } from "seedkernel-wasm/identity";

const file = (name) => readFileSync(fileURLToPath(new URL(`../assembly/persona-app/${name}`, import.meta.url)), "utf8");
export const PersonaPhrase = new Function(`${file("wordlist.js")}\n${file("phrase.js")}\nreturn PersonaPhrase;`)();

/** The public node keys of master seeds: [ed pk 32][ml pk 1952] each. */
export const keysWith = (sodium) => async (seeds) => seeds.map((seed) => {
  const identity = deriveNodeKey(sodium, seed);
  const key = new Uint8Array(1984);
  key.set(identity.publicKey, 0);
  key.set(deriveHybridKey(sodium, identity).publicKey, 32);
  return key;
});

/** A hybrid signature by the key a master seed gives, under the persona app's scope. */
export const signWith = (sodium) => async (seed, msg) => {
  const scope = appSignScope(deriveNodeKey(sodium, seed), "persona");
  return identityService(sodium, scope)["identity/sign-hybrid"](msg);
};

/** What booting from the phrase at `epoch` takes: the node's identity, and the note the view
 *  keeps with its seed for the persona app. A later epoch is always a restored persona's. */
export async function bootFrom(sodium, root, epoch, restored = epoch > 0) {
  const plan = await PersonaPhrase.plan(root, epoch, keysWith(sodium), signWith(sodium));
  const note = PersonaPhrase.note(plan, restored);
  return { ...plan, identity: deriveNodeKey(sodium, plan.seed), note };
}

/** What booting as one of the devices of persona `id` takes, from a seed of 32 `fill` bytes. */
export function deviceOf(sodium, id, fill) {
  const seed = new Uint8Array(32).fill(fill);
  const note = PersonaPhrase.note({ id, epoch: 0xffffffff });
  return { id, seed, identity: deriveNodeKey(sodium, seed), note };
}
