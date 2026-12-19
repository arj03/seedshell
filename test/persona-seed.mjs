// The Persona view's phrase code (persona-app/wordlist.js and phrase.js, plain scripts) in Node,
// with the public keys a seed gives taken from seedkernel's subkeys, as seedshell's page
// derives them for a view (its `keys` message). The tests boot personas with it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deriveNodeKey, deriveHybridKey } from "seedkernel-wasm/subkeys";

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

/** What booting from the phrase at `epoch` takes: the node's identity, and the note the view
 *  keeps with its seed for the persona app. A later epoch is always a restored persona's. */
export async function bootFrom(sodium, root, epoch, restored = epoch > 0) {
  const plan = await PersonaPhrase.plan(root, epoch, keysWith(sodium));
  const note = PersonaPhrase.note(plan, restored);
  return { ...plan, identity: deriveNodeKey(sodium, plan.seed), note };
}
