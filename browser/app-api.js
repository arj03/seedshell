// The contract between this shell and the apps it hosts. shell.js gates and drives every
// bundle through this file, and scripts/build-app-bundle.mjs uses it to refuse to sign a
// bundle the shell would refuse to run.
//
// An app is a signed bundle (seedkernel §12.4) with three parts:
//
//   guest     the app's behaviour. The shell hands it opaque bytes: a peer's frame under a
//             protocol the app claims, the node's context (`ctx`), and calls from the app's
//             view (`ui`). Answers go to the view, as renders or as the reply to a call.
//             Other apps on the node may call it too, under the local services it claims.
//   view      the app's UI, an HTML page in a sandboxed iframe. It talks to the shell only by
//             postMessage: `ready`, `call`, `conv`, `contact`, `keys`, `sign` and `boot`. The shell
//             sends it `render`, `answer`, `keys`, `sign` and `shown`.
//   modules   optional pure-compute wasm the guest drives. The shell never sees them.
//
// Frame, render and call formats are all the app's own, so a new app version never needs a
// shell change. What the shell owns is the node's identity, rooms, peers and contacts, which
// every app is told as the context, and calls, since a sandboxed view cannot get the camera
// or microphone. Nicks are the app's that serves `names` (`NAMES_SERVICE`).
//
// An app goes in only after the apps serving what it requires, and out only before them
// (`installRefusal`, `removalRefusal`).
//
// A bundle with no `shell` entry in its signed config has no contract with the shell: it is
// installed and run like any other, with no view, and the shell never calls its guest. That
// is a bundle that serves other apps, such as storage, built by whoever wrote it.
//
// It imports nothing of seedkernel's: both the browser and the offline builder load this
// file. What only seedkernel knows, which names are its host services, the caller passes in.

import { fromJson, toHex } from "./bytes.js";

/** The contract version. An app's manifest names the version it was built for
 *  (`guest.config.shell.api`), and the shell refuses any other. */
export const APP_API = 3;

/** The local service name the transport bundle serves. `smoke.mjs` checks it against the
 *  transport bundle's own `services` claim. */
export const NET_PROTO = "_net";

/** The host services an app may list in `manifest.guest.requires`, and the transport's
 *  `_net`, with the words its consent row uses. Any other host service is refused: `link`
 *  would let it be the network. Every other name is a service another app claims (`appFacts`).
 *
 *  `identity` signs only in the app's own scope, its label (seedkernel §12.2): a signature
 *  it makes verifies as that app's and nothing else's, never as a handshake or as another
 *  app's record, and the key never reaches it. */
export const APP_GRANTS = {
    [NET_PROTO]: "the network",
    identity: "signing its own records",
    fs: "its own storage",
    timer: "a timer",
};

/** The shell's ops into an app's guest, sent by name with seedkernel's op-frame:
 *
 *    ctx   the node's context as UTF-8 JSON (`contextJson`). Sent after install and whenever
 *          it changes, and to the app's view at once, as a render. The answer is render bytes,
 *          or empty: a guest may wait on peers first, so it tells the view what came. The last
 *          of either is kept for a view that is not ready yet.
 *    ui    opaque bytes from the app's view (its `call`). The answer goes back to that call.
 *    boot  how this node booted: the note this app left with the seed it was booted from
 *          (`boot`, below), or empty when its key is the node's own or another app's seed
 *          gave it. Sent once after each install, before the context. The answer is render
 *          bytes, or empty. */
export const APP_OP_CONTEXT = "ctx";
export const APP_OP_UI = "ui";
export const APP_OP_BOOT = "boot";

/** Nicks are an app's. One with a `shell` entry that claims the service `names` is asked
 *  with the `names` op, no body, and answers UTF-8 JSON `{ [key hex]: nick }`, this node's
 *  own among them. The shell asks again after telling it the context, after a one-way frame
 *  reaches it and after each call from its view. With none, nobody has a nick. */
export const NAMES_SERVICE = "names";
export const APP_OP_NAMES = "names";

/** The most characters of a nick the context carries, with a device's name; a longer one is cut. */
export const MAX_NICK = 80;
/** The most nicks the context carries. */
export const MAX_NICKS = 4096;

/** A names app's answer (`APP_OP_NAMES`) as `{ nick, nicks }` for the context: this node's
 *  own nick ("" for none), and the others' by key hex; and its `version`, a number it moves
 *  when what it knows of keys does, and as it starts. Anything malformed is left out. */
export function readNames(bytes, me) {
    let said = null;
    try { said = fromJson(bytes); } catch {}
    const nicks = new Map();
    let nick = "";
    if (typeof said !== "object" || said === null || Array.isArray(said)) return { nick, nicks, version: 0 };
    const version = Number.isSafeInteger(said.version) ? said.version : 0;
    for (const [key, value] of Object.entries(said)) {
        if (!/^[0-9a-f]{64}$/.test(key) || typeof value !== "string") continue;
        const called = [...value.trim()].slice(0, MAX_NICK).join("");
        if (!called) continue;
        if (key === me) nick = called;
        else if (nicks.size < MAX_NICKS) nicks.set(key, called);
    }
    return { nick, nicks, version };
}

/** A view may have the node's key come from a seed of its own (an app's `boot` message): the
 *  shell asks the user, keeps the seed on the device and a note of
 *  at most MAX_BOOT_NOTE bytes, and reloads as the node seedkernel derives from that seed
 *  (deriveNodeKey), with an empty store, or with `keep` the one there is.
 *  What a seed is for is the app's: the shell knows only that one app chose this node's key,
 *  and which. A view may also ask the public node keys of up to
 *  MAX_KEY_SEEDS seeds (`keys`), which only the shell's crypto can derive, and a hybrid
 *  signature over at most MAX_SIGN_BYTES by the key a seed gives, under its app's own scope
 *  (`sign`), as that app's guest would sign: so a key the view derives, and keeps nowhere,
 *  signs what the guest checks. */
export const MAX_BOOT_NOTE = 16 * 1024;
export const MAX_KEY_SEEDS = 16;
export const MAX_SIGN_BYTES = 16 * 1024;

/** Renders held for a view (or head) that is not ready yet. Bounded because peer frames keep
 *  arriving whether or not anything is drawing them; the oldest are dropped. */
export const MAX_QUEUED_RENDERS = 512;

/** Read what the shell needs from a verified manifest, or throw saying why the bundle will
 *  not run. `isHostService(name)` says whether a required name is one of seedkernel's host
 *  services (`isHostService` from seedkernel-wasm/bundle), since only those are the shell's
 *  to grant: every other name is a local service another app claims (§12.10).
 *
 *  The row's text and the view come from the signed `guest.config.shell` entry, truncated to
 *  fit a row. A bundle without one is still installed: it has no view, its label is its
 *  name, and `speaksShell` is false, so the shell never calls its guest. */
export function appFacts(manifest, isHostService) {
    for (const r of manifest.guest.requires) {
        if (isHostService(r) && !Object.hasOwn(APP_GRANTS, r))
            throw new Error(`this app reaches ${JSON.stringify(r)}, which this shell grants no app`);
    }
    const s = manifest.guest.config?.shell;
    const speaksShell = typeof s === "object" && s !== null && !Array.isArray(s);
    if (speaksShell && s.api !== APP_API)
        throw new Error(`this app was built for shell API ${JSON.stringify(s.api)}, and this shell speaks ${APP_API}`);
    const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
    return {
        name: (speaksShell && text(s.name, 64)) || manifest.app,
        version: speaksShell ? text(s.version, 32) : "",
        description: speaksShell ? text(s.description, 200) : "",
        ui: speaksShell && typeof s.ui === "string" && s.ui !== "" ? s.ui : null,
        speaksShell,
        // Installing the bundle routes each claimed protocol to it, and each claimed local
        // service (§12.10).
        protocols: [...(manifest.protocols ?? [])],
        services: [...(manifest.services ?? [])],
        requires: [...manifest.guest.requires],
    };
}

/** The app services `app` requires, past the shell's own grants, that neither it nor any of
 *  `apps` serves. `app` and `apps` are `appFacts`. */
export function missingServices(app, apps) {
    const served = new Set([...app.services, ...[...apps].flatMap((a) => a.services)]);
    return app.requires.filter((r) => !Object.hasOwn(APP_GRANTS, r) && !served.has(r));
}

/** The apps of `apps` that taking `gone` away, and putting `next` in its place (null for a
 *  removal), would leave needing a service nothing serves: `[{ app, missing }]`. */
function strandedBy(gone, next, apps) {
    const left = [...apps].filter((a) => a !== gone);
    const after = next ? [...left, next] : left;
    return left.map((a) => ({ app: a, missing: missingServices(a, after.filter((b) => b !== a)) }))
        .filter((d) => d.missing.length > 0);
}

const serviceList = (ids) => [...new Set(ids)].map((r) => `the “${r}” service`).join(" and ");
const appNames = (stranded) => stranded.map((d) => d.app.name).join(", ");
const needs = (stranded) => `${stranded.length === 1 ? "needs" : "need"} ${serviceList(stranded.flatMap((d) => d.missing))}`;

/** Why `app` may not be installed beside `apps`, or null: an app service it requires is not
 *  served, or, replacing `standing`, it drops one another app requires. All are `appFacts`. */
export function installRefusal(app, apps, standing = null) {
    const missing = missingServices(app, [...apps].filter((a) => a !== standing));
    if (missing.length > 0) {
        return `${app.name} ${needs([{ missing }])}, which no installed app serves: install ` +
            `${missing.length === 1 ? "the app that serves it" : "the apps that serve them"} first`;
    }
    const stranded = standing ? strandedBy(standing, app, apps) : [];
    if (stranded.length > 0) return `${appNames(stranded)} ${needs(stranded)}, which this ${app.name} no longer serves`;
    return null;
}

/** Why the app `gone` may not be removed from `apps`, or null: another app needs a service
 *  only it serves. */
export function removalRefusal(gone, apps) {
    const stranded = strandedBy(gone, null, apps);
    if (stranded.length === 0) return null;
    return `${appNames(stranded)} ${needs(stranded)}, which ${gone.name} serves: remove ${stranded.length === 1 ? "it" : "them"} first`;
}

/** The hash a consent names: author, manifest, guest source and every module. Hashing the
 *  whole bundle means new guest code is a new consent, even if the modules are unchanged.
 *  `hash` is seedkernel's `genesisHash` with its crypto bound. */
export function bundleDigest(v, hash) {
    const enc = new TextEncoder();
    const parts = [v.author, enc.encode(JSON.stringify(v.manifest)), enc.encode(v.guestSource),
        ...v.modules.map((m) => m.wasm)];
    const all = new Uint8Array(32 * parts.length);
    parts.forEach((p, i) => all.set(hash(p), 32 * i));
    return hash(all);
}

/** The node's `admit` predicate (§12.5). A bundle is admitted if it matches one of `pins`
 *  (the shell's own boot bundles, `{ author, app }` with the author in hex), or if its digest
 *  is in `consents`. A consent is consumed when used, so one consent is one install. */
export function admitGate(pins, consents, hash) {
    return (v) => pins.some((p) => p.author === toHex(v.author) && p.app === v.manifest.app)
        || consents.delete(toHex(bundleDigest(v, hash)));
}

/** The op that has an app's guest do one thing there is to do with a peer, by its 32-byte key:
 *  the answer is empty where there is nothing, one byte where it did something no view has to
 *  know, or else render bytes. The shell sends it until there is no more (peers.js `worker`):
 *  with each peer once it is linked or a frame of its came, and with all after a call of the
 *  app's view. */
export const APP_OP_NEXT = "next";

/** The context as the `ctx` op carries it, with all keys and ids in lowercase hex:
 *
 *    { type: "context", api, me, nick, rooms: [{ id, name, members: [key] }], linked: [key],
 *      contacts: [key], nicks: { [key]: nick }, namesVersion, lost }
 *
 *  Its `type` is what a view tells a render by (view-lib/app.js).
 *  Nicks are what the names app says (`NAMES_SERVICE`), empty without one; the key is what
 *  the channel authenticated. `namesVersion` is that app's `version` (`readNames`), so every
 *  app is told again once it moves. `lost` is when an app that signs with this node's key last lost
 *  what it kept here, in ms, or 0.
 *  Everything is sorted so the same context always gives the same string, which lets the
 *  shell detect changes by comparing strings. Contact secrets are never included. */
export function contextJson({ me, nick, rooms, linked, contacts, nicks, namesVersion = 0, lost = 0 }) {
    const sorted = (keys) => [...keys].sort();
    return JSON.stringify({
        type: "context", api: APP_API, me, nick,
        rooms: rooms.map((r) => ({ id: r.id, name: r.name, members: sorted(r.members) })),
        linked: sorted(linked),
        contacts: sorted(contacts),
        nicks: Object.fromEntries([...nicks].sort(([a], [b]) => (a < b ? -1 : 1))),
        namesVersion,
        lost,
    });
}
