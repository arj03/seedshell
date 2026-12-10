// The headless shell: a node with no page, as browser/shell.js is one with a page. It has an
// identity, a relay and rooms (browser/peers.js), but no contacts, offers or calls. What
// peers are called comes from an app that serves `names`, as in the page (app-api.js
// `NAMES_SERVICE`), when the node hosts one. It hosts apps in one of two ways:
//
//   hostApp   one app with a "head": plain scripts run in order behind the same interface a
//             view gets, assembly/view-lib/app.js, which runs unchanged with a `window` whose
//             parent is this shell. So a head has `app`, `toHex`, `fromHex` and `concat` just
//             like a view. The radio is one.
//   hostNode  several apps and no head: each is told the context as it changes, and whoever
//             started the node drives their ops by `invoke`. A storage box is one. An app
//             goes in only after the apps serving what it requires, as in the page.
//
// An app is a signed bundle, admitted because whoever started the node named it. Its guest
// is driven through the same ops as in the browser (browser/app-api.js).
//
// A head isn't part of the bundle and isn't confined: it's this node's own code, and gets
// whatever is passed in `grants` (the radio gets a music directory). Anything it sends still
// goes out through the app's guest, under the bundle's protocols.
//
// The store is in memory unless `fs` names another: seedkernel's NodeFs (seedkernel-wasm/
// fs-node) on a directory keeps every app's data across restarts. Each app reaches only its
// own scope of it, so the same bundles over the same directory find their data again.
//
// It installs the shell app, as the page does, for one thing only: room proofs, which make
// it a member of its rooms at the other end (peers.js). Contacts, offers and calls stay the
// page's, so what else comes under the shell app's protocols is dropped.
//
// Node has no WebRTC, so all links stay relayed (§12.7). Needs Node 22+ for WebSocket.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInThisContext } from "node:vm";

import { bootShell } from "seedkernel-wasm/shell-core";
import { transportBundleBytes } from "seedkernel-wasm/transport-bundle";
import { writeOp } from "seedkernel-wasm/op-frame";
import { verifyBundle, genesisHash, isHostService } from "seedkernel-wasm/bundle";
import { WsNetwork } from "seedkernel-wasm/net-ws";
import { MemoryFs } from "seedkernel-wasm/fs-memory";

import {
  APP_OP_BOOT, APP_OP_CONTEXT, APP_OP_NAMES, APP_OP_UI, MAX_QUEUED_RENDERS, NAMES_SERVICE,
  admitGate, appFacts, bundleDigest, installRefusal, toHex, fromHex,
} from "../browser/app-api.js";
import { Peers } from "../browser/peers.js";
import { SHELL_OP_TELL, SHELL_PROTO } from "../browser/shell-app.js";
import { shellBundleBytes, SHELL_AUTHOR_HEX, SHELL_APP } from "../browser/shell-bundle.js";

export { toHex, fromHex };

/** A node's keypair, from the key file at `path`, minted there if there is none: an Ed25519
 *  secret key in hex, which holds its public half. So a node started again on the same file
 *  is the same peer. `whose` names it when one is minted. */
export function identityAt(sodium, path, whose, say = console.log) {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, toHex(sodium.crypto_sign_keypair().privateKey) + "\n", { mode: 0o600 });
    say(`minted the ${whose} key → ${path}`);
  }
  const privateKey = fromHex(readFileSync(path, "utf8").trim());
  if (privateKey.length !== 64) throw new Error(`${path} does not hold a key`);
  return { publicKey: privateKey.slice(32), privateKey };
}

/** The relay at `address`, as the relay prints it (`ws[s]://<relay key>.<secret>@host:port`),
 *  the way `hostApp` and `hostNode` take it. Throws why it is not one a node can dial. */
export function relayAt(address) {
  let url;
  try { url = new URL(address); } catch { throw new Error(`${address} is not a relay's address`); }
  if (url.protocol !== "ws:" && url.protocol !== "wss:")
    throw new Error("a relay's address is ws:// or wss://");
  if (!/^[0-9a-f]{64}(?:\.[0-9a-f]{64})?$/i.test(url.username))
    throw new Error("a relay's address names its key and secret, ws://<relay key>.<secret>@host:port");
  if (Number(process.versions.node.split(".")[0]) < 22)
    throw new Error("a node dials the relay with the platform's WebSocket, which is Node 22's and later's");
  return `${url.protocol}//${url.username}@${url.host}`;
}

/** The view interface, which heads use too. */
const VIEW_LIB = join(dirname(fileURLToPath(import.meta.url)), "../assembly/view-lib/app.js");

/** Strip control characters from what a peer chose before printing it to a terminal. */
const printable = (s) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, "");

/** What both kinds of node share: the node booted on `fs`, its peers, and the relay and
 *  rooms, joined last (`join`). `onContext()` is called whenever the context apps are told
 *  may have changed, once the node stands. `names` is as `Peers` takes it. */
async function standNode({ sodium, identity, fs, say, onContext, names }) {
  const short = (key) => key.slice(0, 8);

  // Ignore transport status until the apps are installed, and don't report relay state during
  // the first join (it would look like a dropped relay).
  let standing = false;
  let joining = true;
  let relay = null;
  const sayRelay = () => say(peers.relayState === 1 ? `on the relay at ${relay}` : peers.relayState === 2 ? `the relay at ${relay} is unreachable; retrying` : "on no relay");
  const label = (key) => {
    const called = printable((key === peers.me ? peers.nick : peers.nicks.get(key)) ?? "");
    return called ? `${called} (${short(key)})` : short(key);
  };

  // Relay state and linked peers (§12.6). All links here are relayed, so that isn't reported.
  function onStatus(status) {
    const relayWas = peers.relayState, linkedWas = [...peers.linked.keys()];
    peers.status(status);
    if (!standing) return;
    if (peers.relayState !== relayWas && !joining) sayRelay();
    for (const key of peers.linked.keys()) if (!linkedWas.includes(key)) say(`linked to ${label(key)}`);
    for (const key of linkedWas) if (!peers.linked.has(key)) say(`${label(key)} is gone`);
  }

  // Same gate as the page: the shell app by its pin, and a consent for each app named.
  const consents = new Set();
  const digest = (bytes) => genesisHash(sodium, bytes);
  const { shell } = await bootShell({
    sodium, identity,
    services: {
      fs: fs ?? new MemoryFs(),
      // Never idle out links (rooms keep members linked).
      transport: {
        bundle: transportBundleBytes(), channels: new WsNetwork(), onStatus: (s) => onStatus(s),
        config: { linkIdleTimeoutMs: 0 },
      },
    },
    admit: admitGate([{ author: SHELL_AUTHOR_HEX, app: SHELL_APP }], consents, digest),
  });

  // Only room proofs are told: contacts are the page's.
  let shellApp = null;
  const tell = async (key, bytes) => {
    if (!shellApp) return false;
    const arg = new Uint8Array(32 + bytes.length);
    arg.set(fromHex(key), 0);
    arg.set(bytes, 32);
    return (await shellApp.invoke(writeOp(SHELL_OP_TELL, arg)))[0] === 1;
  };
  const peers = new Peers({
    shell, identity, sodium, tell, names,
    changed: () => { if (standing) onContext(); },
    onRefused: (name) => say(`the room ${name} is full`),
  });
  shellApp = await shell.install(shellBundleBytes(), {
    onInbound: (claim, from, answer) => {
      if (claim === SHELL_PROTO && answer.length > 0) peers.onNotice(toHex(from), answer);
    },
  });

  return {
    shell, peers,
    /** Verify an app's bundle and consent to its install, once: its label, and what the
     *  shell needs of it. Refused when it requires an app service none of `beside` serves. */
    admit(bundle, beside = []) {
      const verified = verifyBundle(sodium, bundle);
      const facts = appFacts(verified.manifest, isHostService);
      const refusal = installRefusal(facts, beside);
      if (refusal) throw new Error(refusal);
      consents.add(toHex(bundleDigest(verified, digest)));
      return { label: verified.manifest.app, facts };
    },
    /** The apps stand, `named` in a line: report from now on, then join `rooms` and the
     *  relay. */
    async join({ relay: origin, relaySecret, rooms, named }) {
      standing = true;
      // Nicks the names app gave meanwhile.
      onContext();
      relay = origin;
      say(`${named} ${named.includes(", ") ? "are" : "is"} ${label(peers.me)}`);
      for (const name of rooms) await peers.joinRoom(name);
      await peers.joinRelay(origin, relaySecret);
      joining = false;
      sayRelay();
    },
    close() {
      peers.relay?.client.close();
      shell.close();
    },
  };
}

const nameOf = (facts) => [facts.name, facts.version].filter(Boolean).join(" ");

/** The `boot` op (app-api.js). A headless node's key is its own, so the note is empty. */
const tellBooted = (guest) => guest.invoke(writeOp(APP_OP_BOOT, new Uint8Array(0)));

/** Run a node hosting the app in `bundle` (.skb bytes). `head` lists the head's script
 *  paths in order; `grants` are extra globals for it. It runs alone, so it may require no
 *  other app's service, and nobody has a nick. The node uses `identity`, stores in `fs` (in
 *  memory if not given), registers on `relay` (`ws[s]://<key>@host[:port]`, `relaySecret` in
 *  hex if private) and joins `rooms`. `say` receives status messages. Returns
 *  `{ key, close }`. */
export async function hostApp({ sodium, identity, relay, relaySecret = null, rooms, bundle, head, grants = {}, fs = null, say = console.log }) {
  const node = await standNode({ sodium, identity, fs, say, onContext: () => void tellContext() });
  const { shell, peers } = node;

  // ── the app, and its head ─────────────────────────────────────────────────
  const { facts } = node.admit(bundle);
  // A head drives its app through the shell's two ops, which a bundle with no `shell` entry
  // does not answer.
  if (!facts.speaksShell) throw new Error(`${facts.name} has no shell entry, so there is nothing for a head to drive`);
  // A guest's answer to a one-way peer frame is render bytes for the head; its answer to a
  // request is the peer's reply, and the head never sees it (§12.10).
  const guest = await shell.install(bundle, { onInbound: (claim, from, answer, oneWay) => { if (oneWay) render(answer); } });

  // The head's `window`. Its parent is this shell: what the head posts goes to `fromHead`,
  // and `toHead` delivers messages to its listeners as if from the parent.
  const listeners = [];
  const parent = { postMessage: (msg) => queueMicrotask(() => fromHead(msg)) };
  const toHead = (msg) => {
    for (const fn of listeners) {
      try { fn({ source: parent, data: msg }); }
      catch (err) { say(`${facts.name}'s head: ${err.stack ?? err}`); }
    }
  };
  const window = { parent, addEventListener: (type, fn) => { if (type === "message") listeners.push(fn); } };

  let ready = false;
  const queued = [];
  /** Deliver a guest's render to the head. Before it's ready, renders are queued, except
   *  context renders, since it gets a fresh context on ready. */
  function render(payload, isContext = false) {
    if (payload.length === 0) return;
    if (ready) { toHead({ type: "render", payload }); return; }
    if (isContext) return;
    queued.push(payload);
    if (queued.length > MAX_QUEUED_RENDERS) queued.shift();
  }

  /** Send the guest the context if it changed, and pass the answer to the head. */
  let told = null;
  async function tellContext() {
    const json = peers.context();
    if (!ready || json === told) return;
    told = json;
    try { render(await guest.invoke(writeOp(APP_OP_CONTEXT, new TextEncoder().encode(json))), true); }
    catch (err) {
      say(`${facts.name}: ${err.message}`);
      // Not delivered: forget it, so the next change tries again.
      if (told === json) told = null;
    }
  }

  /** Handle a message from the head, as the page handles a view's: `ready`, and `call`
   *  (answered under its id). `conv` and `contact` don't apply here. */
  function fromHead(msg) {
    if (msg?.type === "ready") {
      ready = true;
      void tellContext().then(() => { for (const p of queued.splice(0)) render(p); });
    } else if (msg?.type === "call") {
      guest.invoke(writeOp(APP_OP_UI, msg.bytes)).then((payload) => toHead({ type: "answer", id: msg.id, payload }), (err) => {
        say(`${facts.name}: ${err.message}`);
        toHead({ type: "answer", id: msg.id, error: err.message });
      });
    }
  }

  // Told how the node booted before the head can ask for the context, and its answer queued.
  try { render(await tellBooted(guest)); } catch (err) { say(`${facts.name}: ${err.message}`); }

  // The head's scripts share this process's global scope, as a page's scripts share the
  // page's, so a process runs one head.
  Object.assign(globalThis, { window, ...grants });
  for (const path of [VIEW_LIB, ...head]) {
    try { runInThisContext(readFileSync(path, "utf8"), { filename: path }); }
    catch (err) { say(`${facts.name}'s head: ${err.stack ?? err}`); throw err; }
  }

  // ── the relay and its rooms ───────────────────────────────────────────────
  await node.join({ relay, relaySecret, rooms, named: nameOf(facts) });
  return { key: peers.me, close: () => node.close() };
}

/** Run a node hosting the apps in `bundles` (.skb bytes each), installed in order, so an app
 *  that serves another goes before it. None has a head: each that speaks the shell's ops is
 *  told an empty `boot` once installed, then the context whenever it changes, and
 *  `invoke(label, op, bytes)` calls an app's guest with an op, `ui` say, and answers its
 *  answer. `onRender(label, bytes)` receives what a guest renders: its answers to `boot`, to
 *  the context and to one-way peer frames.
 *
 *  An app that requires an app service none before it serves is refused, and the node with
 *  it. One that serves `names` names peers, as in the page.
 *
 *  The node uses `identity`, stores in `fs` (in memory if not given), registers on `relay`
 *  (`ws[s]://<key>@host[:port]`, `relaySecret` in hex if private) and joins `rooms`.
 *  `ready(node)` is awaited once the apps are installed and told the first context, before
 *  the node meets anyone, with the node as returned. `say` receives status messages.
 *  Returns `{ key, apps, invoke, close }`, `apps` being the labels installed. */
export async function hostNode({ sodium, identity, relay, relaySecret = null, rooms, bundles, fs = null, ready = null, onRender = () => {}, say = console.log }) {
  const servesNames = (app) => app.facts.speaksShell && app.facts.services.includes(NAMES_SERVICE);
  const node = await standNode({
    sodium, identity, fs, say,
    onContext: () => { for (const app of apps.values()) void tellContext(app); },
    names: async () => {
      const namer = [...apps.values()].find(servesNames);
      if (!namer) return null;
      try { return await namer.guest.invoke(writeOp(APP_OP_NAMES, new Uint8Array(0))); }
      catch (err) { say(`${namer.facts.name}: ${err.message}`); throw err; }
    },
  });
  const { shell, peers } = node;

  /** label → { label, facts, guest, told, busy, again } */
  const apps = new Map();
  for (const bundle of bundles) {
    const { label, facts } = node.admit(bundle, [...apps.values()].map((a) => a.facts));
    const guest = await shell.install(bundle, {
      onInbound: (claim, from, answer, oneWay) => {
        if (!oneWay) return;
        if (answer.length) onRender(label, answer);
        if (servesNames(apps.get(label))) void peers.rename();
      },
    });
    apps.set(label, { label, facts, guest, told: null, busy: false, again: false });
    if (!facts.speaksShell) continue;
    try {
      const answer = await tellBooted(guest);
      if (answer.length) onRender(label, answer);
    } catch (err) { say(`${facts.name}: ${err.message}`); }
  }

  /** Tell one app the context, if it changed since it was last told. One telling at a time
   *  per app, since an app may wait on peers while it takes one in: a change meanwhile is
   *  told once that is done, as the context then. */
  async function tellContext(app) {
    if (!app.facts.speaksShell) return;
    if (app.busy) { app.again = true; return; }
    app.busy = true;
    try {
      do {
        app.again = false;
        const json = peers.context();
        if (json === app.told) continue;
        try {
          const answer = await app.guest.invoke(writeOp(APP_OP_CONTEXT, new TextEncoder().encode(json)));
          app.told = json;
          if (answer.length) onRender(app.label, answer);
        } catch (err) { say(`${app.facts.name}: ${err.message}`); }
      } while (app.again);
    } finally {
      app.busy = false;
      // What a names app calls peers may change with who is linked.
      if (servesNames(app)) void peers.rename();
    }
  }

  const out = {
    key: peers.me,
    apps: [...apps.keys()],
    /** Call app `label`'s guest with op `op` and `bytes`, and answer its answer. */
    async invoke(label, op, bytes = new Uint8Array(0)) {
      const app = apps.get(label);
      if (!app) throw new Error(`no app ${label} on this node`);
      try { return await app.guest.invoke(writeOp(op, bytes)); }
      finally { if (servesNames(app)) void peers.rename(); }
    },
    close: () => node.close(),
  };

  for (const app of apps.values()) await tellContext(app);
  if (ready) await ready(out);

  // ── the relay and its rooms ───────────────────────────────────────────────
  await node.join({ relay, relaySecret, rooms, named: [...apps.values()].map((a) => nameOf(a.facts)).join(", ") });
  return out;
}
