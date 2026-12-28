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
//             started the node drives their ops by `invoke`. The tests' members are. An app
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
  APP_OP_BOOT, APP_OP_NAMES, APP_OP_NEXT, APP_OP_UI, MAX_QUEUED_RENDERS, NAMES_SERVICE,
  admitGate, appFacts, bundleDigest, installRefusal,
} from "../browser/app-api.js";
import * as bytes from "../browser/bytes.js";
import { EMPTY, concat, fromHex, toHex } from "../browser/bytes.js";
import { Peers, REQUEST_MS, worker } from "../browser/peers.js";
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
        config: { linkIdleTimeoutMs: 0, requestTimeoutMs: REQUEST_MS },
      },
    },
    admit: admitGate([{ author: SHELL_AUTHOR_HEX, app: SHELL_APP }], consents, digest),
  });

  // Only room proofs are told: contacts are the page's.
  let shellApp = null;
  const tell = async (key, bytes) => {
    if (!shellApp) return false;
    return (await shellApp.invoke(writeOp(SHELL_OP_TELL, concat([fromHex(key), bytes]))))[0] === 1;
  };
  const peers = new Peers({
    shell, identity, tell, names,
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
    async join({ relay: origin, rooms, named }) {
      standing = true;
      // Nicks the names app gave meanwhile.
      onContext();
      relay = origin;
      say(`${named} ${named.includes(", ") ? "are" : "is"} ${label(peers.me)}`);
      for (const name of rooms) await peers.joinRoom(name);
      await peers.joinRelay(origin);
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

/** Run a node hosting one app, in `bundle` (.skb bytes), behind a head. `head` lists the
 *  head's script paths in order, and `grants` are extra globals for it; the rest is as
 *  `hostNode` takes it. The app runs alone, so it may require no other app's service, and
 *  nobody has a nick. Returns `{ key, close }`. */
export async function hostApp({ bundle, head, grants = {}, say = console.log, ...options }) {
  const listeners = [];
  const toHead = (msg) => {
    for (const fn of listeners) {
      try { fn({ source: parent, data: msg }); }
      catch (err) { say(`the head: ${err.stack ?? err}`); }
    }
  };
  let node = null, live = false, context = null;
  const queued = [];
  /** A render for the head. Until it is ready, they wait: the last context, then the rest. */
  const onRender = (_, payload, isContext) => {
    if (live) toHead({ type: "render", payload });
    else if (isContext) context = payload;
    else if (queued.push(payload) > MAX_QUEUED_RENDERS) queued.shift();
  };
  /** Handle a message from the head, as the page handles a view's: `ready`, and `call`
   *  (answered under its id). `conv` and `contact` don't apply here. */
  const fromHead = (msg) => {
    if (msg?.type === "ready") {
      live = true;
      for (const payload of [context, ...queued.splice(0)]) {
        if (payload) toHead({ type: "render", payload });
      }
    } else if (msg?.type === "call") {
      node.invoke(node.apps[0], APP_OP_UI, msg.bytes).then((payload) => toHead({ type: "answer", id: msg.id, payload }), (err) => {
        say(`${node.apps[0]}: ${err.message}`);
        toHead({ type: "answer", id: msg.id, error: err.message });
      });
    }
  };
  // The head's `window`. Its parent is this shell: what the head posts goes to `fromHead`,
  // and `toHead` delivers messages to its listeners as if from the parent.
  const parent = { postMessage: (msg) => queueMicrotask(() => fromHead(msg)) };
  const window = { parent, addEventListener: (type, fn) => { if (type === "message") listeners.push(fn); } };

  const { key, close } = await hostNode({
    ...options, say, bundles: [bundle], onRender,
    // The head's scripts share this process's global scope, as a page's scripts share the
    // page's, so a process runs one head.
    ready: (hosted) => {
      node = hosted;
      Object.assign(globalThis, bytes, { window, ...grants });
      for (const path of [VIEW_LIB, ...head]) runInThisContext(readFileSync(path, "utf8"), { filename: path });
    },
  });
  return { key, close };
}

/** Run a node hosting the apps in `bundles` (.skb bytes each), installed in order, so an app
 *  that serves another goes before it. None has a head: each that speaks the shell's ops is
 *  told an empty `boot` once installed, then the context whenever it changes, and
 *  `invoke(label, op, bytes)` calls an app's guest with an op, `ui` say, and answers its
 *  answer. `onRender(label, bytes, isContext)` receives what an app's view would: each context,
 *  and what its guest answers to that, to `boot` and to one-way peer frames.
 *
 *  An app that requires an app service none before it serves is refused, and the node with
 *  it. One that serves `names` names peers, as in the page.
 *
 *  The node uses `identity`, stores in `fs` (in memory if not given), registers on `relay`
 *  (`relayAt`'s) and joins `rooms`.
 *  `ready(node)` is awaited once the apps are installed and told the first context, before
 *  the node meets anyone, with the node as returned. `say` receives status messages.
 *  Returns `{ key, apps, invoke, addContact, close }`, `apps` being the labels installed. */
export async function hostNode({ sodium, identity, relay, rooms, bundles, fs = null, ready = null, onRender = () => {}, say = console.log }) {
  const servesNames = (app) => app.facts.speaksShell && app.facts.services.includes(NAMES_SERVICE);
  const node = await standNode({
    sodium, identity, fs, say,
    onContext: () => {
      for (const app of apps.values()) void app.tell();
    },
    names: async () => {
      const namer = [...apps.values()].find(servesNames);
      if (!namer) return null;
      try { return await namer.guest.invoke(writeOp(APP_OP_NAMES, EMPTY)); }
      catch (err) { say(`${namer.facts.name}: ${err.message}`); throw err; }
    },
  });
  const { shell, peers } = node;

  /** Call op `op` on an app's guest. What an app that serves names heard may change a nick. */
  const invokeApp = async (app, op, bytes = EMPTY) => {
    const call = app.guest.invoke(writeOp(op, bytes));
    if (servesNames(app)) void call.then(() => peers.heard(), () => peers.rename());
    return await call;
  };

  /** label → { label, facts, guest, tell, work }, the last two as peers.js gives them. */
  const apps = new Map();
  const workAll = (app) => { for (const key of peers.linked.keys()) void app.work(key); };
  for (const bundle of bundles) {
    const { label, facts } = node.admit(bundle, [...apps.values()].map((a) => a.facts));
    const guest = await shell.install(bundle, {
      onInbound: (claim, from, answer, oneWay) => {
        void apps.get(label)?.work?.(toHex(from));
        if (!oneWay) return;
        if (answer.length) onRender(label, answer);
        if (servesNames(apps.get(label))) peers.heard();
      },
    });
    const app = { label, facts, guest }, failed = (err) => say(`${facts.name}: ${err.message}`);
    const render = (answer, isContext) => { if (answer.length) onRender(label, answer, isContext); };
    // One with no shell entry is told nothing.
    app.tell = !facts.speaksShell ? async () => {} : peers.teller({
      invoke: (op, bytes) => invokeApp(app, op, bytes),
      deliver: (answer) => render(answer, true),
      failed,
      took: () => workAll(app),
    });
    // As in the page (browser/shell.js).
    app.work = !facts.speaksShell ? async () => {} : worker({
      next: (key) => guest.invoke(writeOp(APP_OP_NEXT, fromHex(key))),
      linked: (key) => peers.linked.has(key),
      deliver: (answer) => render(answer, false),
      done: () => {
        if (servesNames(app)) peers.heard();
        const stands = (a) => a.facts.requires.some((name) => facts.services.includes(name));
        for (const a of apps.values()) if (stands(a)) workAll(a);
      },
    });
    apps.set(label, app);
    // A headless node's key is its own, so the note is empty.
    if (facts.speaksShell) await invokeApp(app, APP_OP_BOOT).then(render, failed);
  }

  const out = {
    key: peers.me,
    apps: [...apps.keys()],
    /** Call app `label`'s guest with op `op` and `bytes`, and answer its answer. */
    async invoke(label, op, bytes) {
      const app = apps.get(label);
      if (!app) throw new Error(`no app ${label} on this node`);
      try { return await invokeApp(app, op, bytes); }
      finally { workAll(app); }
    },
    /** Link to the peer `key`, in hex, whatever room it is in, by its contact secret. */
    addContact: (key, secret) => peers.addContact(key, secret),
    close: () => node.close(),
  };

  for (const app of apps.values()) await app.tell();
  if (ready) await ready(out);

  // ── the relay and its rooms ───────────────────────────────────────────────
  await node.join({ relay, rooms, named: [...apps.values()].map((a) => nameOf(a.facts)).join(", ") });
  return out;
}
