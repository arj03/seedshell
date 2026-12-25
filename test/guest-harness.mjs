// Nodes running the shared guest drivers in-process, threadstore's and blobstore's, for tests
// that need to see inside a sync: count its round trips, forge what a peer serves, or run
// hundreds of posts quickly.
//
// Each node is guest-lib/base.js and both drivers (threadstore.js, blobstore/blobs.js)
// behind a `host.call` made of seedkernel's own handlers: `fs` over a MemoryFs in the app's
// scope, `identity` under the app's signing scope with a real Ed25519 + ML-DSA-65 key, and
// `crypto/sha256`. Both drivers answer frames under one protocol, as an app's do, and frames
// between nodes are delivered on a later turn. What this leaves out is the realm itself, one
// invocation at a time; test/*.test.mjs run the bundles in real seedkernel hosts.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import { loadCrypto } from "seedkernel-wasm";
import { identityService, appSignScope } from "seedkernel-wasm/identity";
import { fsService, scopedFs, validatedFs } from "seedkernel-wasm/fs";
import { MemoryFs } from "seedkernel-wasm/fs-memory";
import { toJson, fromJson } from "../browser/bytes.js";

const source = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const BASE = source("../assembly/guest-lib/base.js");
const THREADSTORE = source("../assembly/threadstore/threadstore.js");
const RESTORE = source("../assembly/guest-lib/persona-restore.js");
const BLOBS = source("../assembly/blobstore/blobs.js");
export const sodium = await loadCrypto();
export const hex = (b) => Buffer.from(b).toString("hex");
export const sha = (b) => new Uint8Array(createHash("sha256").update(b).digest());

/** Flatten a call's parts. */
const flat = (v) => (Array.isArray(v) ? Uint8Array.from(Buffer.concat(v.map((p) => Buffer.from(p)))) : new Uint8Array(v));

/** The drivers as a factory: each node gets its own copy bound to its own host, with what the
 *  guest prelude gives them (seedkernel's op-frame, browser/bytes.js, guest-lib/net.js). `patch` ([from, to])
 *  changes threadstore's source. */
function drivers(patch) {
  let store = THREADSTORE;
  if (patch) {
    if (store.split(patch[0]).length !== 2) throw new Error("patch: " + patch[0]);
    store = store.replace(patch[0], () => patch[1]);
  }
  return new Function("host", "HOST", "utf8Encode", "utf8Decode", "toHex", "fromHex", "concat",
    "EMPTY", "toJson", "fromJson", "netSend",
    `${BASE}\n${store}\n${RESTORE}\n${BLOBS}\nreturn { Threadstore, Restore, Blobs };`);
}
const plain = drivers();
const later = () => new Promise((r) => setImmediate(r));
const prelude = [(s) => new TextEncoder().encode(s), (b) => new TextDecoder().decode(b), hex,
  (h) => new Uint8Array(Buffer.from(h, "hex")), flat, new Uint8Array(0), toJson, fromJson];

/** A world of nodes that can send each other frames. `stats` counts the frames that crossed and
 *  their bytes, and `received` the bytes of replies. When set, `tamper(frame, to)` may change
 *  a frame on its way, `rewrite(reply, from)` a reply, and `arrives()` says when a reply
 *  comes. */
export function network() {
  const nodes = new Map();
  // `ever` is every node there has been: names keep a key once seen, linked or not.
  const ever = [];
  return { nodes, ever, stats: { frames: 0, bytes: 0, received: 0 }, rewrite: null, arrives: null, add: (n) => { nodes.set(hex(n.key), n); ever.push(n); } };
}

/** Names as persona answers them for nodes without a recovery phrase: each node is a persona
 *  of its own key, its only key, and any node's key can be looked up, as persona fetches it
 *  from a peer. Here the id is just a hash of the key. */
const OWN = "0000000000000000";
const ownKeys = (net) => (self) => {
  const keyOfNode = (n) => n.host.call("identity/hybrid-key", new Uint8Array(0));
  const idOfKey = (key) => sha(Buffer.concat([Buffer.from("persona of a key\0"), key]));
  const keyOf = async (id, ref = null) => {
    if (ref !== null && ref !== OWN) return null;
    for (const n of net.ever) {
      const key = await keyOfNode(n);
      if (hex(idOfKey(key)) === hex(id)) return { key };
    }
    return null;
  };
  return {
    async self() {
      const key = await keyOfNode(self);
      return { id: idOfKey(key), ref: OWN, key };
    },
    keyOf,
    async admit(id, ref) { return ref === OWN && !!(await keyOf(id)); },
    async standing(groups) { return groups.map(([, , refs]) => refs); },
  };
};

/** One node in `net`, running an app labelled `app`. `seed` makes its key the same every run,
 *  so two nodes of one seed are one author's two devices. `mayRead(self, peer, context)`
 *  decides what peers may read of either store, `names` replaces the trivial names,
 *  `patch` ([from, to]) changes threadstore's source, `blobs` are Blobs.open's own options,
 *  `restores` opens its store with persona-restore.js, `quick` takes any signature, and the
 *  rest are Threadstore.open's. */
export function node(net, { name, patch, app = "forum", seed = sha(new TextEncoder().encode(name)), mayRead, names, blobs = {}, restores = false, quick = false, ...options } = {}) {
  const kp = sodium.crypto_sign_seed_keypair(seed);
  const store = new MemoryFs();
  const handlers = {
    ...fsService(scopedFs(validatedFs(store), `${app}.`)),
    ...identityService(sodium, appSignScope({ publicKey: kp.publicKey, privateKey: kp.privateKey }, app)),
    "crypto/sha256": (b) => sha(b),
    // For histories by the hundred: any signature will do, as nobody there signs for another.
    ...(quick ? { "identity/sign-hybrid": () => new Uint8Array(3373), "identity/verify-hybrid": () => Uint8Array.of(1),
      "identity/hybrid-key": () => new Uint8Array(1984).fill(kp.publicKey[0]) } : {}),
  };
  let calls = 0, verifies = 0;
  const host = {
    async call(nameOf, bytes) {
      calls++;
      if (nameOf === "identity/verify-hybrid") verifies++;
      const h = handlers[nameOf];
      if (!h) throw new Error(`refused: ${nameOf} is not declared`);
      return flat(await h(flat(bytes)));
    },
  };
  /** The transport's send (seedshell guest-lib/net.js): with `reply`, `[1][reply]`, or `[0]`
   *  for a peer not linked; without, `[1]` once the frame is on its way. */
  const netSend = async (peer, proto, payload, reply = false) => {
    const to = net.nodes.get(hex(peer));
    if (!to) return Uint8Array.of(0);
    net.stats.frames++;
    net.stats.bytes += payload.length;
    let copy = new Uint8Array(payload);
    if (net.tamper) copy = net.tamper(copy, to) ?? copy;
    if (!reply) {
      setImmediate(() => to.onFrame(kp.publicKey, copy).catch((e) => console.error(`${to.name}: ${e.stack}`)));
      return Uint8Array.of(1);
    }
    await later();
    let answer = await to.onFrame(kp.publicKey, copy);
    answer = answer instanceof Uint8Array ? answer : new Uint8Array(0);
    net.stats.received += answer.length;
    if (net.rewrite) answer = net.rewrite(answer, to);
    if (net.arrives) await net.arrives();
    const out = new Uint8Array(1 + answer.length);
    out[0] = 1;
    out.set(answer, 1);
    return out;
  };
  const made = patch ? drivers(patch) : plain;
  const { Threadstore, Restore, Blobs } = made(host, {}, ...prelude, netSend);
  const self = { name, key: kp.publicKey, fs: store, host, Threadstore, Blobs, calls: () => calls, verifies: () => verifies };
  const send = (peer, frame, reply) => netSend(peer, app, frame, reply);
  // An app names whose a frame is; here blobstore's are told by a first byte of 0xff.
  const sendBlobs = (peer, frame, reply) => send(peer, Uint8Array.from([0xff, ...frame]), reply);
  const may = mayRead && ((peer, context) => mayRead(self, peer, context));
  self.blobs = Blobs.open({ send: sendBlobs, mayRead: may, ...blobs });
  self.open = (more = {}) => (restores ? Restore : Threadstore).open({
    blobs: self.blobs, describe: (post, body) => (body ? new TextDecoder().decode(body) : null),
    send,
    mayRead: may,
    names: (names ?? ownKeys(net))(self),
    ...options,
    ...more,
  });
  self.store = self.open();
  /** A peer's frame, as an app answers it: blobstore's request, else threadstore's. */
  self.onFrame = async (peer, frame) => (frame[0] === 0xff
    ? await self.blobs.onFrame(peer, frame.subarray(1)) : await self.store.onFrame(peer, frame));
  net.add(self);
  return self;
}

/** Crash `n` at its `dies`th write to threadstore's keys: that write and every one after fail,
 *  and `n.died` says whether it came to that. Answers the restart: the store opened afresh. */
export function crashAt(n, dies) {
  let writes = 0;
  n.died = false;
  for (const op of ["put", "append", "delete"]) {
    const real = n.fs[op].bind(n.fs);
    n.fs[op] = (key, value) => {
      if (/^forum\.(side\.)?(t|tl|d)\./.test(key) && ++writes >= dies) {
        n.died = true;
        throw new Error("crash");
      }
      return real(key, value);
    };
  }
  return () => {
    for (const op of ["put", "append", "delete"]) delete n.fs[op];
    n.store = n.open();
  };
}
