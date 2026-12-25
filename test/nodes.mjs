// Nodes in real seedkernel hosts, linked by the real transport, for the tests: each one
// stood up as seedshell's page stands its node up (the browser platform over seedkernel's
// host blob, the shipped transport at boot), and linked to the others over in-memory
// channels the transport authenticates end to end. The test plays the shell: it installs
// signed bundles, tells their guests the context, and calls them as a view or the shell
// would, through the same ops (browser/app-api.js). scripts/smoke.mjs links its own shells
// with the same channels.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadCrypto } from "seedkernel-wasm";
import { browserPlatform } from "seedkernel-wasm/platform-web";
import { platformHost } from "seedkernel-wasm/platform";
import { writeOp, OpArgs } from "seedkernel-wasm/op-frame";
import { authorBundle, guestOpFraming, hybridAuthorKeysFromSeed } from "seedkernel-wasm/bundle-author";
import { APP_OP_BOOT, APP_OP_CONTEXT, APP_OP_NEXT, APP_OP_UI, NET_PROTO, contextJson } from "../browser/app-api.js";
import { REQUEST_MS, worker } from "../browser/peers.js";
import { readAppSource } from "../scripts/app-source.mjs";

export const sodium = await loadCrypto();
const HOST_BLOB = new Uint8Array(readFileSync(fileURLToPath(import.meta.resolve("seedkernel-wasm/host-web.skb"))));
const hex = (b) => Buffer.from(b).toString("hex");
const utf8 = (s) => new TextEncoder().encode(s);
const CONTACT = new Uint8Array(32).fill(7);

/** The author the tests sign with. */
export const author = hybridAuthorKeysFromSeed(sodium, new Uint8Array(32).fill(3));
const ASSEMBLY = fileURLToPath(new URL("../assembly/", import.meta.url));

/** The app `label` signed from its source, assembly/<label>-app, as the builder signs it, with
 *  `patch` ([from, to]), or each of `patches`, changed in its guest's. */
export async function appBundle(label, { patch, patches = patch ? [patch] : [] } = {}) {
  const source = await readAppSource(join(ASSEMBLY, `${label}-app`), guestOpFraming);
  for (const [from, to] of patches) {
    if (source.guestSource.split(from).length !== 2) throw new Error("patch: " + from);
    source.guestSource = source.guestSource.replace(from, () => to);
  }
  return authorBundle(sodium, author, { ...source, version: 1 }).blob;
}

/** An app that asks the app service `service`, as another app on the node does: its op
 *  `ask` hands its bytes on, and answers the answer. */
export const probeOf = (service) => authorBundle(sodium, author, {
  app: "probe", version: 1, modules: [], protocols: [], guestRequires: [service], guestConfig: {},
  guestSource: `${guestOpFraming()}
async function onHost(body) {
  const { op, args } = readOp(body);
  return op === "ask" ? await host.call(${JSON.stringify(service)}, args) : new Uint8Array(0);
}`,
}).blob;

/** A channel pair, as seedkernel's wirePair: one send is one delivery, as on an
 *  RTCDataChannel, so `stream` stays absent and the transport frames nothing. */
export function wirePair() {
  const mk = () => ({
    dead: false, msg: null, cls: null, peer: null,
    send(bytes) {
      if (this.dead) return;
      const copy = new Uint8Array(bytes);
      queueMicrotask(() => { if (!this.peer.dead) this.peer.msg?.(copy); });
    },
    onData(cb) { this.msg = cb; },
    onClose(cb) { this.cls = cb; },
    close() { if (this.dead) return; this.dead = true; queueMicrotask(() => this.peer.cls?.()); },
  });
  const a = mk(), b = mk();
  a.peer = b; b.peer = a;
  return [a, b];
}

/** A ChannelFactory over channels the test built: one end of a pair handed in as an accept,
 *  the other answered to the dial a node's transport makes for the peer it was taught at
 *  that destination, so every dial goes through the transport's own address book. */
export class InjectedChannels {
  #onAccept = null;
  #dials = new Map();
  async listen(addrs, onAccept) { this.#onAccept = onAccept; return addrs.map(() => 0); }
  connect(dest) { const c = this.#dials.get(dest) ?? null; this.#dials.delete(dest); return c; }
  give(channel, arrival = {}) {
    if (!this.#onAccept) throw new Error("channel factory has no transport sink");
    this.#onAccept(channel, arrival);
  }
  /** Teach `shell`'s transport `peer` at a destination this factory answers with
   *  `channel`, presenting `secret`, and set the dial off with `ready`. */
  async dial(shell, peer, channel, secret = CONTACT) {
    const dest = `inject://${peer}`;
    this.#dials.set(dest, channel);
    const taught = shell.call(NET_PROTO, new OpArgs("addr").blob(Buffer.from(peer, "hex")).blob(secret).text(dest).build());
    if (!taught) throw new Error(`nothing claims ${NET_PROTO}`);
    await taught;
    void shell.call(NET_PROTO, new OpArgs("ready").u32(1).build())?.catch(() => {});
  }
  close() { this.#onAccept = null; }
}

/** Wait until `fn` answers true. It is awaited: a promise is truthy on the first tick, so an
 *  async predicate polled by value would make the wait a silent no-op. */
export async function until(fn, ms = 8000, what = "condition") {
  const start = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - start > ms) throw new Error("timeout waiting for " + what);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** The peers `shell` holds an authenticated link to, as key hex: asked of the transport
 *  guest through the host's door into its claim (`Shell.call`, seedkernel §12.10). None
 *  when nothing claims the transport. */
export async function peersOf(shell) {
  const answer = shell.call(NET_PROTO, new OpArgs("peers").build());
  if (!answer) return [];
  const b = await answer;
  const out = [];
  for (let o = 0; o + 32 <= b.length; o += 32) out.push(hex(b.slice(o, o + 32)));
  return out;
}

/** A node. `identity` is its keypair, as seedkernel's deriveNodeKey gives one; random if
 *  left out. `guestDeadlineMs` is the operator's, as seedshell's page leaves it; `requestMs`
 *  is how long a peer's answer is waited for, the shell's unless given. */
export async function standUp(name, { identity, requestMs = REQUEST_MS } = {}) {
  const kp = identity ?? sodium.crypto_sign_keypair();
  const channels = new InjectedChannels();
  const { shell } = await platformHost(browserPlatform({ hostBlob: HOST_BLOB })).standUp({
    dir: `node-${name}`, identity: { publicKey: kp.publicKey, privateKey: kp.privateKey },
    // In-memory links: no idle timeout and no keepalive, whose timer would keep the test alive.
    transport: { channels, config: { contactSecret: hex(CONTACT), linkIdleTimeoutMs: 0,
      linkKeepaliveMs: 0, requestTimeoutMs: requestMs } },
    admit: () => true,
  });
  const node = {
    name, shell, channels, key: kp.publicKey, me: hex(kp.publicKey), apps: new Map(), renders: new Map(),
    linked: [], works: new Map(), busy: new Set(),
    /** Have `label` do what there is to do with the peer `key`, as the shell does
     *  (peers.js). */
    work(label, key) {
      const stops = Promise.resolve(node.works.get(label)?.(key));
      node.busy.add(stops);
      void stops.then(() => node.busy.delete(stops));
    },
    /** Once no app has more to do with a peer. */
    async idle() { while (node.busy.size) await Promise.all(node.busy); },
    workAll(label) { for (const key of node.linked) node.work(label, key); },
    /** Install a signed bundle, its renders kept for the test to read, on a copy of what node
     *  `from` keeps for it, if any, and send it `boot` with `note`, as the shell does. Answers
     *  the guest's answer to that. */
    async install(blob, { replaces, from, note = new Uint8Array(0) } = {}) {
      const renders = [];
      const app = await shell.install(blob, { replaces, onInbound: (claim, from, answer, oneWay) => {
        if (node.works.has(claim)) node.work(claim, hex(from));
        if (oneWay && answer.length) renders.push({ from: hex(from), bytes: new Uint8Array(answer) });
      } });
      const { app: label, services = [], guest: { config } } = app.manifest;
      if (config?.shell) node.works.set(label, worker({
        next: (key) => app.invoke(writeOp(APP_OP_NEXT, Buffer.from(key, "hex"))),
        linked: (key) => node.linked.includes(key) && node.apps.get(label) === app,
        deliver: (bytes) => renders.push({ bytes: new Uint8Array(bytes) }),
        done: () => {
          for (const [other, { manifest }] of node.apps) {
            if (manifest.guest.requires.some((name) => services.includes(name))) node.workAll(other);
          }
        },
      }));
      const kept = from?.apps.get(app.manifest.app).fs;
      for (const k of kept ? await kept.list("") : []) await app.fs.put(k, await kept.get(k));
      node.apps.set(app.manifest.app, app);
      node.renders.set(app.manifest.app, renders);
      return await node.op(app.manifest.app, APP_OP_BOOT, note).catch(() => new Uint8Array(0));
    },
    /** Call an app's guest with a shell op. */
    async op(label, op, bytes = new Uint8Array(0)) {
      return await node.apps.get(label).invoke(writeOp(op, bytes));
    },
    /** What the app's view would call (`ui`). */
    async ui(label, bytes) {
      try { return await node.op(label, APP_OP_UI, bytes); } finally { node.workAll(label); }
    },
    /** Tell every app the context, as the shell does when it changes, and have them catch
     *  up. */
    async context({ rooms = [], nicks = {}, lost = 0 } = {}) {
      const linked = await peersOf(shell);
      node.linked = linked;
      const json = contextJson({ me: node.me, nick: name, rooms, linked, contacts: [], nicks: new Map(Object.entries(nicks)), lost });
      for (const label of node.apps.keys()) {
        await node.op(label, APP_OP_CONTEXT, utf8(json)).catch(() => {});
        node.workAll(label);
      }
      await node.idle();
      return linked;
    },
    peers: () => peersOf(shell),
  };
  return node;
}

/** Link two nodes, and wait until each counts the other as a peer. Answers what parts them again. */
export async function link(a, b) {
  const [ca, cb] = wirePair();
  b.channels.give(cb);
  await a.channels.dial(a.shell, b.me, ca);
  const linked = async () => [(await a.peers()).includes(b.me), (await b.peers()).includes(a.me)];
  await until(async () => (await linked()).every(Boolean), 8000, `${a.name} ⇄ ${b.name}`);
  return async () => {
    for (const end of [ca, cb]) end.close();
    await until(async () => !(await linked()).some(Boolean), 8000, `${a.name} and ${b.name} apart`);
  };
}
