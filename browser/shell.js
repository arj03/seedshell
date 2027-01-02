// The browser shell. Every seedkernel import is a published entry point of seedkernel-wasm
// (its package.json "exports"), resolved by the import map in shell.html to the vendored
// build, so a seedkernel change can only break the shell through its public API.
//
// The host (§12.9) runs on the browser platform using the host blob's realm engine and
// crypto; nothing is eval'd, so the CSP needs no 'unsafe-eval'. `standUp` assembles the node
// and pins the transport bundle itself, so the page's `admit` is only its consent gate.
import { browserPlatform } from "seedkernel-wasm/platform-web";
import { platformHost } from "seedkernel-wasm/platform";
import { hostBlob } from "./host-blob.js";
import { writeOp, OpArgs } from "seedkernel-wasm/op-frame";
import { deriveNodeKey, deriveHybridKey } from "seedkernel-wasm/subkeys";
import { appSignScope, identityService } from "seedkernel-wasm/identity";
import { idbRawFiles } from "seedkernel-wasm/fs-idb";
import { memoryRawFiles } from "seedkernel-wasm/fs-memory";
import { verifyBundle, genesisHash, isHostService } from "seedkernel-wasm/bundle";
// Sockets: a WebSocket for the relay, and WebRTC for the direct links the transport moves to.
import { WsNetwork } from "seedkernel-wasm/net-ws";
import { RtcNetwork } from "seedkernel-wasm/net-rtc";
import { combineChannels } from "seedkernel-wasm/socket-seam";
import { Peers, REQUEST_MS, ROOM_NAME_RE, friendlyRoom, worker } from "./peers.js";
import { MediaCalls } from "./media-rtc.js";
import { APP_GRANTS, APP_OP_BOOT, APP_OP_NAMES, APP_OP_NEXT, APP_OP_UI, MAX_BOOT_NOTE, MAX_KEY_SEEDS, MAX_SIGN_BYTES, MAX_QUEUED_RENDERS, NAMES_SERVICE, admitGate, appFacts, bundleDigest, installRefusal, removalRefusal } from "./app-api.js";
import { EMPTY, concat, fromHex, fromJson, toHex, toJson } from "./bytes.js";
import { guardView, viewOpener } from "./view-guard.js";
import { CALL_PROTO, OFFER_PROTO, SHELL_OP_TELL, SHELL_OP_SIGNAL, SHELL_OP_OFFER } from "./shell-app.js";
import { shellBundleBytes, SHELL_AUTHOR_HEX, SHELL_APP } from "./shell-bundle.js";

const shellLog = document.getElementById("shell-log");
const relayUrlInput = document.getElementById("relay-url");
const relayRoomInput = document.getElementById("relay-room");
const relayConnectBtn = document.getElementById("connect-relay");
const roomJoinBtn = document.getElementById("join-room");
const relayNewRoomBtn = document.getElementById("new-room");
const roomListEl = document.getElementById("room-list");
const contactAddInput = document.getElementById("add-contact");
const contactAddSecretInput = document.getElementById("add-contact-secret");
const contactAddBtn = document.getElementById("add-contact-btn");
const contactInput = document.getElementById("contact-secret");
const contactSetBtn = document.getElementById("set-contact");
const contactNewBtn = document.getElementById("new-contact");
const contactCopyBtn = document.getElementById("copy-contact");
const contactHint = document.getElementById("contact-hint");
const relayStatus = document.getElementById("relay-status");
const peerListEl = document.getElementById("peer-list");
const addedListEl = document.getElementById("added-list");
const appStatus = document.getElementById("app-status");
const appPanel = document.getElementById("panel-app");
const diagnostics = appPanel.querySelector("details.diagnostics");
const appEmpty = document.getElementById("app-empty");
const aboutBtn = document.getElementById("about-toggle");
const aboutPanel = document.getElementById("about");
const dropzone = document.getElementById("dropzone");
const appFileInput = document.getElementById("app-file");
const appListEl = document.getElementById("app-list");
const offerListEl = document.getElementById("offer-list");
const offersSection = document.getElementById("offers-section");
const openAppsBtn = document.getElementById("open-apps-btn");
const appsNotice = document.getElementById("apps-notice");
let appsNoticeTimer = null;

// Show what went wrong on the Apps panel (and switch to it), and in Diagnostics.
function showAppsNotice(text) {
  shellPrint(text, "err");
  appsNotice.textContent = text;
  appsNotice.hidden = false;
  if (appsNoticeTimer) clearTimeout(appsNoticeTimer);
  appsNoticeTimer = setTimeout(() => { appsNotice.hidden = true; }, 6000);
  showTab("apps");
}

// top-bar status elements
const relayPill = document.getElementById("relay-pill");
const relayPillText = document.getElementById("relay-pill-text");
const peerPill = document.getElementById("peer-pill");
const peerPillText = document.getElementById("peer-pill-text");
const identityPill = document.getElementById("identity-pill");

const tabs = {
  relay:  { btn: document.getElementById("tab-relay"),  panel: document.getElementById("panel-relay")  },
  apps:   { btn: document.getElementById("tab-apps"),   panel: document.getElementById("panel-apps")   },
  app:    { btn: document.getElementById("tab-app"),    panel: document.getElementById("panel-app")    },
};
function showTab(name) {
  if (name === "relay") void renderStore();
  for (const [k, t] of Object.entries(tabs)) {
    t.btn.classList.toggle("active", k === name);
    t.panel.classList.toggle("hidden", k !== name);
  }
  // Clear the tab's unread dot.
  tabs[name].btn.classList.remove("unread");
  tellShown();
}
document.addEventListener("visibilitychange", tellShown);
for (const [k, t] of Object.entries(tabs)) {
  t.btn.addEventListener("click", () => showTab(k));
}

aboutBtn.addEventListener("click", () => { aboutPanel.hidden = !aboutPanel.hidden; });

/** Cap on Diagnostics lines, so a failing view or a noisy peer can't grow the page forever. */
const MAX_LOG_LINES = 500;

/** An element: `tag` with `props` set as its properties, then `children` appended (nodes, or
 *  strings as text), leaving out any that are false, null or "". */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

function shellPrint(text, cls = "") {
  shellLog.appendChild(el("div", { className: cls, textContent: text }));
  while (shellLog.childElementCount > MAX_LOG_LINES) shellLog.firstElementChild.remove();
  shellLog.scrollTop = shellLog.scrollHeight;
}

/** 32 bytes as lowercase hex (a key or contact secret). */
const HEX32_RE = /^[0-9a-f]{64}$/;

/** Run `act` on Enter in `field`. */
function onEnter(field, act) {
  field.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); act(); }
  });
}

/** Mark `field` invalid with message `why`, shown at the field until it is next edited. */
function refuse(field, why) {
  field.setCustomValidity(why);
  field.reportValidity();
  field.addEventListener("input", () => field.setCustomValidity(""), { once: true });
}

/** Parse `field` as 32 bytes of hex: the bytes, null if empty, or undefined if invalid (in
 *  which case the field is refused with message `why`). */
function readHex32(field, why) {
  const typed = field.value.trim().toLowerCase();
  if (typed === "") return null;
  if (HEX32_RE.test(typed)) return fromHex(typed);
  return refuse(field, why);
}

/** A small list-row button. */
function iconButton(label, onclick, title = "") {
  return el("button", { type: "button", className: "icon", textContent: label, title, onclick });
}

shellPrint("Starting the shell...", "sys");
// The host blob holds the realm engine and the crypto (libsodium, ML-DSA-65). Its `sodium`
// is ready before anything below needs it; verifyBundle is synchronous. The browser only
// verifies bundles; signing is offline (seedkernel-wasm/bundle-author).
const host = platformHost(browserPlatform({ hostBlob: await hostBlob }));
const sodium = host.sodium;

// Digests (`bundleDigest`) of bundles the user has just consented to. `admit` consumes one
// per install. Consent, not an author allow-list, is this shell's gate.
const pendingApprovals = new Set();
/** seedkernel's SHA-256 hash. */
const digest = (bytes) => genesisHash(sodium, bytes);
// Contact notices still to send, key hex → true (added) / false (removed). Sent once the
// peer is linked (`tellPeers`).
const untoldPeers = new Map();

// ─── this node: its key, and what it keeps ────────────────────────────────
// A browser is one node. Its key is the browser's own, minted on the first start and kept
// in localStorage, unless an app had the node boot from a master seed of its own (app-api.js,
// `boot`), as the persona app does for a persona's device: the user agrees, and the seed is
// kept on the device with the app's label and a note for it. The node's key is then what
// seedkernel derives from the seed (§12.6.2b). What the seed is for is the app's; the shell
// hands its note back after each boot.
//
// The browser keeps one store in IndexedDB (seedkernel-wasm/fs-idb): the page's own state
// (`kept`), so its apps, rooms, contacts and relay are there again whenever it starts, and
// each node's apps' data in a directory of that node's key (`nodeDir`), so a key from a seed
// starts with nothing of another's, unless the app that gives it says it goes on from the one
// before (`dir`, that one's directory). One tab runs the node at a time (`holdNode`).
const SEED_STORE = "shell.seed";
const OWN_KEY = "shell.identity";
/** The seed this node boots from, if any: `{ seed, app, note, dir? }` in hex. */
function storedSeed() {
  try {
    const b = JSON.parse(localStorage.getItem(SEED_STORE) ?? "null");
    const fine = b && HEX32_RE.test(b.seed) && typeof b.app === "string" && typeof b.note === "string";
    const dirFine = b?.dir === undefined || HEX32_RE.test(b.dir);
    if (fine && dirFine && /^([0-9a-f]{2})*$/.test(b.note)) return b;
  } catch {}
  return null;
}
/** This browser's own keypair, from its Ed25519 secret key in hex, minted the first time. */
function ownKeys() {
  let sk = localStorage.getItem(OWN_KEY);
  if (!/^[0-9a-f]{128}$/.test(sk ?? "")) {
    sk = toHex(sodium.crypto_sign_keypair().privateKey);
    localStorage.setItem(OWN_KEY, sk);
  }
  const privateKey = fromHex(sk);
  return { publicKey: privateKey.slice(32), privateKey };
}
const booted = storedSeed();
/** Whether this is the browser's first start, whose store is empty as it should be. */
const firstStart = !booted && localStorage.getItem(OWN_KEY) === null;
const { publicKey, privateKey } = booted
  ? deriveNodeKey(sodium, fromHex(booted.seed))
  : ownKeys();
const myKeys = { publicKey, privateKey };
const myPkHex = toHex(myKeys.publicKey);

// Where this node's key comes from, on the Network tab.
document.getElementById("key-origin").textContent = booted
  ? `This browser's key comes from a seed ${booted.app} gave it, kept on this device.`
  : "This browser's key is its own, kept on this device.";
document.getElementById("key-own-row").hidden = !booted;
document.getElementById("key-own").addEventListener("click", () => {
  const asked = `Forget the seed ${booted.app} gave, and what this browser keeps for it, ` +
    "and restart as this browser's own key?";
  if (!confirm(asked)) return;
  forgetSeed();
  void restart();
});

/** Hold the browser's Web Lock for as long as the page lives, so one tab writes its store.
 *  Until it is free, the page says the node is open in another tab and offers to take it
 *  over: the tab that has it keeps what it wrote and stands aside (`nodeChannel`), and this
 *  one goes on. */
const STORE_NAME = "seedshell";
const PARKED = "shell.parked";
const nodeChannel = new BroadcastChannel("seedshell.node");
async function holdNode() {
  if (!navigator.locks) return;
  const take = (options) => new Promise((resolve) => {
    navigator.locks.request(STORE_NAME, options, (lock) => {
      resolve(lock !== null);
      return lock && new Promise(() => {});
    });
  });
  if (!sessionStorage.getItem(PARKED) && (await take({ ifAvailable: true }))) return;
  const parked = document.getElementById("parked");
  parked.hidden = false;
  document.getElementById("parked-take").onclick = () => {
    sessionStorage.removeItem(PARKED);
    nodeChannel.postMessage("take");
  };
  await take({});
  sessionStorage.removeItem(PARKED);
  parked.hidden = true;
}
await holdNode();

// What opens each app's view (`mountView`). Waited for here, before the page shows who it is:
// from there on it runs without a wait until it listens for all a user can do.
const openView = await viewOpener().catch((err) => {
  showAppsNotice(`The shell could not start: ${err.message}`);
  clearTimeout(appsNoticeTimer);   // nothing works until a reload, so it stays
  throw err;
});

/** The browser's files: its store in IndexedDB, or memory when it keeps nothing. */
let files;
const onError = (err) => shellPrint(`A write was not kept: ${err?.message ?? err}`, "err");
try {
  files = await idbRawFiles(STORE_NAME, { onError });
} catch (err) {
  files = memoryRawFiles();
  shellPrint(`This browser keeps nothing (${err?.message ?? err}): ` +
    "what the node holds goes when the tab closes.", "err");
}
/** Restart the page once what was written is kept. */
async function restart() {
  await files.flush?.();
  location.reload();
}
// Another tab takes the node over: keep what was written, and stand aside.
nodeChannel.onmessage = (ev) => {
  if (ev.data !== "take") return;
  sessionStorage.setItem(PARKED, "1");
  void restart();
};

/** The page's own state, beside the node's files: values by name, as text or bytes, null
 *  when absent, read as promises since IndexedDB answers later. Setting null removes one;
 *  setting says whether it was kept, and a full store is reported, not thrown. */
const PAGE_DIR = "page";
files.mkdir(PAGE_DIR);
const kept = {
  bytes: async (name) => files.read(`${PAGE_DIR}/${name}`, Number.MAX_SAFE_INTEGER),
  async get(name) {
    const b = await kept.bytes(name);
    return b && new TextDecoder().decode(b);
  },
  set(name, value) {
    const path = `${PAGE_DIR}/${name}`;
    try {
      if (value === null || value === undefined) files.remove(path);
      else files.write(path, typeof value === "string" ? new TextEncoder().encode(value) : value);
      return true;
    } catch (err) { onError(err); return false; }
  },
};

/** The directory of the node `keyHex`'s files: its apps' data and the bundle freshness marks
 *  beside them (seedkernel `freshnessPathFor`). */
const nodeDir = (keyHex) => `node.${keyHex}`;
/** The key whose directory this node's is: its own, or the one it went on from. */
const homeHex = booted?.dir ?? myPkHex;
/** When an app that signs with this node's key last lost what it kept, as every app is told
 *  (app-api.js `contextJson`): it was cleared or removed (`emptyStore`), or the browser dropped
 *  the store and not the key. Posts signed since could belie those lost. */
const LOST = `shell.lost.${myPkHex}`;
let lost = Number(await kept.get(LOST)) || 0;
// A browser keeps two nodes at most: its own key's, and the one a seed gives. The node that
// ran before this one, if it was neither, was a seed's since forgotten, and what it kept goes.
{
  const before = await kept.get("shell.node"), own = localStorage.getItem(OWN_KEY)?.slice(64);
  if (before === null && !firstStart) kept.set(LOST, String(lost = Date.now()));
  if (before && before !== homeHex && before !== own) {
    const dir = nodeDir(before);
    for (const name of files.list(dir).split("\n").filter(Boolean)) {
      files.remove(`${dir}/${name}`);
    }
    files.remove(`${dir}.freshness.json`);
  }
  kept.set("shell.node", homeHex);
}

const from = booted ? `, from a seed ${booted.app} keeps on this device` : "";
shellPrint(`I am ${myPkHex.slice(0, 8)}${from}`, "sys");

// ─── the contact secret ────────────────────────────────────────────────
// This node's contact secret (see peers.js), as the transport answers it, or null for an
// open node. By default the transport derives one from this node's key; one set here, or
// "open", is kept with the node.
const savedContact = await kept.get("shell.contactSecret");
const contactConfig = savedContact === "open" || (savedContact && HEX32_RE.test(savedContact)) ? { contactSecret: savedContact } : {};
let myContactSecret = null;

// The sockets the transport drives: the relay WebSocket and WebRTC data channels.
const net = combineChannels(new WsNetwork(), new RtcNetwork());

// Assemble the node (§12.8, §12.9). The platform supplies crypto, realm engine and workers;
// the page supplies its identity, its files, the sockets and the admit gate.
// `standUp` builds the transport from `transport` and ignores fields it doesn't know.
//
// `admit` pins the shell boot bundle by author and app, and otherwise requires a consent
// (`admitGate`). The transport bundle never goes through it.
const { shell } = await host.standUp({
  dir: nodeDir(homeHex),
  files,
  identity: myKeys,
  // Never idle out links: rooms keep members linked, and peers.js redials dropped ones.
  transport: {
    channels: net,
    onStatus: (status) => onStatus(status),
    config: { linkIdleTimeoutMs: 0, requestTimeoutMs: REQUEST_MS, ...contactConfig },
  },
  // The shell app's author and app come from the generated browser/shell-bundle.js.
  admit: admitGate([{ author: SHELL_AUTHOR_HEX, app: SHELL_APP }], pendingApprovals, digest),
});

// Peer state (peers.js). The UI redraws on `changed` (`followPeers`) and `onRooms`.
const peers = new Peers({
  shell, identity: myKeys,
  tell: tellPage,
  names: () => askNames(),
  lost,
  changed: () => followPeers(),
  onRooms: (renamed) => {
    if (renamed) kept.set("shell.rooms", JSON.stringify([...peers.rooms.keys()]));
    renderRoomList();
  },
  onRefused: (name) => shellPrint(`Room ${friendlyRoom(name)} is full; try again later.`, "err"),
});
try {
  for (const [key, secret] of Object.entries(JSON.parse((await kept.get("shell.contacts")) ?? "{}"))) {
    if (HEX32_RE.test(key)) peers.contacts.set(key, HEX32_RE.test(secret) ? fromHex(secret) : null);
  }
} catch {}

function saveContacts() {
  kept.set("shell.contacts",
    JSON.stringify(Object.fromEntries([...peers.contacts].map(([k, s]) => [k, secretHex(s)]))));
}

// ─── boot the shell app ─────────────────────────────────────────────────
// Shell-to-shell messages (shell-app.js). Incoming frames arrive via `onInbound`, routed by
// the claim they came in under; outgoing ones go through the app's ops, since only a guest
// can reach `_net`.
const shellApp = await shell.install(shellBundleBytes(), {
  onInbound: (claim, from, answer) => {
    if (answer.length === 0) return;
    if (claim === CALL_PROTO) void media.onSignal(toHex(from), answer);
    else if (claim === OFFER_PROTO) handleOffer(answer, toHex(from));
    // Room proofs are the peers' (peers.js); the rest of shell/v1 is about contacts.
    else if (!peers.onNotice(toHex(from), answer)) onPageNotice(toHex(from), answer);
  },
});

/** Send `bytes` to a peer's shell using one of the shell app's ops. */
function sendPage(op, peerId, bytes) {
  return shellApp.invoke(writeOp(op, concat([fromHex(peerId), bytes])));
}

/** Send a shell/v1 notice; resolves to whether the peer's shell got it. */
async function tellPage(peerId, notice) {
  return (await sendPage(SHELL_OP_TELL, peerId, notice))[0] === 1;
}

/** Handle a shell/v1 notice from `from`. An add carries the sender's contact secret, over the
 *  authenticated link, so each end can redial the other once they share no room. A peer is
 *  made a contact only by this node's choice: the user's, or giving it this node's contact
 *  secret, which its add shows it holds (`yours`), as one that came by this node's contact
 *  link does. Such a peer is added back, and told this node's secret in turn; anyone else's
 *  add is only shown, with Add back (`showAdded`), and gets nothing till the user adds it
 *  back. An open node gave no secret, so anyone may call it, but nobody makes itself its
 *  contact. A contact's add is answered with this node's secret, which the end that added
 *  first is owed; the answer asks nothing back. A contact's removal is mirrored. */
function onPageNotice(from, bytes) {
  let msg;
  try { msg = fromJson(bytes); } catch { return; }
  const theirs = typeof msg?.secret === "string" && HEX32_RE.test(msg.secret)
    ? msg.secret : null;
  if (!peers.contacts.has(from)) {
    if (msg?.peer !== true) return;
    const secret = theirs && fromHex(theirs);
    if (myContactSecret && msg.yours === toHex(myContactSecret)) {
      addContact(from, secret);
      shellPrint(`${peers.label(from)} added you as a peer.`, "sys");
    } else showAdded(from, secret);
    return;
  }
  if (msg?.peer === false) {
    removeContact(from, { tell: false });
    shellPrint(`${peers.label(from)} removed you as a peer.`, "sys");
    return;
  }
  const known = peers.contacts.get(from);
  if (theirs && (!known || toHex(known) !== theirs)) {
    peers.addContact(from, fromHex(theirs));
    saveContacts();
  }
  if (msg?.peer === true) void tellPage(from, peerNotice(from)).catch(() => {});
}

const media = new MediaCalls({
  myId: myPkHex,
  // Use the transport's STUN for this peer, so no third party learns who is calling.
  iceServers: (peerId) => peers.ice(peerId),
  send: (peerId, signal) => sendPage(SHELL_OP_SIGNAL, peerId, signal),
  onCallers: () => callersChanged(),
  onPeerClosed: (peerId) => {
    removeRemoteTile(peerId);
    updateCallStatus();
  },
  onTrack: (peerId, track) => {
    const tile = getOrCreateRemoteTile(peerId);
    // A track the peer turned off and on again is announced again; ignore the repeat.
    if (tile.stream.getTracks().includes(track)) return;
    tile.stream.addTrack(track);
    const draw = () => drawTile(tile.wrap, tile.stream);
    track.addEventListener("mute", draw);
    track.addEventListener("unmute", draw);
    track.addEventListener("ended", () => {
      try { tile.stream.removeTrack(track); } catch {}
      if (tile.stream.getTracks().length === 0) removeRemoteTile(peerId);
      else draw();
    });
    draw();
  },
});

// Peer identity is the transport's job: each channel runs a HELLO/AUTH handshake (§12.6),
// so every frame arrives attributed to an authenticated key. No per-message signatures.

// ─── top-bar status updates ───────────────────────────────────────────
identityPill.textContent = `id ${myPkHex.slice(0, 8)}`;
identityPill.addEventListener("click", async () => {
  if (!(await copyOrPrint(myPkHex, "", "key"))) return;
  identityPill.textContent = "copied!";
  setTimeout(() => { identityPill.textContent = `id ${myPkHex.slice(0, 8)}`; }, 1100);
});

function setRelayPill(state, label) {
  // state: "off" | "connecting" | "ok" | "err"
  relayPill.classList.remove("ok", "warn", "err");
  if (state === "ok")           relayPill.classList.add("ok");
  else if (state === "connecting") relayPill.classList.add("warn");
  else if (state === "err")     relayPill.classList.add("err");
  relayPillText.textContent = label;
}

// Transport status: relay state and linked peers, pushed on every change.
function onStatus(status) {
  peers.status(status);
  showRelay();
}

// Peer pill: linked count, and how many are relayed (green when all are direct).
function updatePeerPill() {
  const open = peers.linked.size;
  const relayed = [...peers.linked.values()].filter((direct) => !direct).length;
  peerPillText.textContent = (open === 1 ? "1 peer" : `${open} peers`) + (relayed > 0 ? ` · ${relayed} via relay` : "");
  peerPill.classList.toggle("ok", open > 0 && relayed === 0);
  peerPill.classList.toggle("warn", relayed > 0);
  peerPill.title = open === 0 ? "Connected peers"
    : relayed === 0 ? "Connected peers — all linked directly"
    : `Connected peers — ${open - relayed} direct, ${relayed} through the relay`;
}

// The Network tab's peer list: every contact, plus linked peers that share no room with us
// (they called us directly). Room-mates appear under their room instead. An unlinked
// contact shows a secret field and Connect. Rows are updated in place, never rebuilt, so a
// half-typed field survives a redraw.
const PEER_STATES = {
  direct: ["direct", "Linked peer to peer over WebRTC; the relay carries none of this traffic."],
  relayed: ["via relay", "The relay forwards this link's encrypted bytes; no direct link has been made."],
  calling: ["connecting…", "Calling this peer through the relay."],
  offline: ["no relay", "This node is on no relay, so it cannot call this peer. Connect to one."],
  silent: ["no answer", "This peer did not answer. It may be offline, or have a contact secret this node did not present."],
};
const peerRows = new Map(); // key hex to { li, name, secret, connect, remove, state, shown }
const peerListEmpty = peerListEl.querySelector(".empty-row");

function buildPeerRow(id) {
  const name = el("span", { className: "peer-row-id peer-row-name", title: id });
  const secret = el("input", { type: "password", className: "peer-secret", autocomplete: "off",
    placeholder: "contact secret, if it has one", spellcheck: false, hidden: true });
  secret.setAttribute("aria-label", `Contact secret of ${id.slice(0, 8)}`);
  const connect = iconButton("Connect", () => connectPeer(id, secret));
  const remove = iconButton("Remove peer", () => removeContact(id), "Stop being a contact: the link goes unless you share a room.");
  const state = el("span");
  onEnter(secret, () => connectPeer(id, secret));
  connect.hidden = remove.hidden = true;
  const li = el("li", { className: "peer-row" }, name, secret, connect, remove, state);
  return { li, name, secret, connect, remove, state, shown: "" };
}

function renderPeerList() {
  const { linked, wanted, contacts } = peers;
  const ids = [...new Set([...linked.keys(), ...wanted.keys()])]
    .filter((id) => contacts.has(id) || (linked.has(id) && peers.roomsOf(id).length === 0))
    .sort();
  for (const [id, row] of peerRows) {
    if (!ids.includes(id)) { row.li.remove(); peerRows.delete(id); }
  }
  peerListEmpty.hidden = ids.length > 0;
  ids.forEach((id, i) => {
    let row = peerRows.get(id);
    if (!row) peerRows.set(id, row = buildPeerRow(id));
    // Keep key order after the empty row; don't move rows already in place (keeps focus).
    if (peerListEl.children[i + 1] !== row.li) peerListEl.insertBefore(row.li, peerListEl.children[i + 1] ?? null);
    const isLinked = linked.has(id), isContact = contacts.has(id);
    const label = peers.label(id);
    const state = isLinked ? (linked.get(id) ? "direct" : "relayed")
      : !peers.relay ? "offline" : wanted.get(id).silent ? "silent" : "calling";
    const shown = `${state} ${isContact} ${label}`;
    if (shown === row.shown) return;
    // Refill the secret field whenever it becomes visible.
    const asks = isContact && !isLinked;
    if (asks && row.secret.hidden) row.secret.value = contacts.get(id) ? toHex(contacts.get(id)) : "";
    row.secret.hidden = row.connect.hidden = !asks;
    row.name.textContent = label;
    row.remove.hidden = !isContact;
    row.shown = shown;
    row.state.className = `peer-route ${state}`;
    [row.state.textContent, row.state.title] = PEER_STATES[state];
  });
}

// ─── app registry ──────────────────────────────────────────────────────
//
// An app is a signed bundle (§12.4), the same format seedstore loads. `shell.install`
// verifies the author's signatures over the whole body, so a bundle can be forwarded by any
// number of peers and still authenticate against its original author; we never re-sign.
//
// The shell reads only the signed manifest (`appFacts`). The manifest's `app` label is the
// install slot: one app per label per node, whatever its author. Labels are node-local, so
// two peers can run different authors' apps as long as both speak the same protocol.
//
// installedApps: label → AppRecord (the guest handle, the view, and the signed bundle bytes
// that "Offer" sends).
const installedApps = new Map();   // app label → AppRecord
// Label of the app whose view is in front, or null. All installed apps keep running.
let activeAppKey = null;

// There is no routing table: installing a bundle routes the protocols its manifest claims
// to it (§12.10). Each claim has one holder.

const STORE = "apps.v3";

// ── an app's guest ──────────────────────────────────────────────────────
// The shell only ever calls a guest's four ops, `boot`, `ctx`, `ui` and `names` (app-api.js),
// and only a guest whose bundle has a `shell` entry (`speaksShell`). Peer frames reach the guest
// directly under its claimed protocols, and other apps' calls under its claimed services,
// never through the shell.

/** Call op `op` on `rec`'s guest. What an app that serves names heard may change a nick, and
 *  another may have told that one something. */
async function invokeApp(rec, op, bytes) {
  const call = rec.guest.invoke(writeOp(op, bytes));
  if (servesNames(rec)) void call.then(() => peers.heard(), () => peers.rename());
  else void call.then(namesPageReads, () => {});
  return await call;
}
/** Have the names app's view, if it is the one in front, read again what it shows, by the last
 *  context: any other reads it as it is shown. */
function namesPageReads() {
  const rec = installedApps.get(activeAppKey);
  if (rec?.context && servesNames(rec)) deliverRender(rec, rec.context, { isContext: true });
}

// ── nicks ───────────────────────────────────────────────────────────────
// Nicks are the app's that serves `names` (app-api.js `NAMES_SERVICE`); with none, nobody
// has one. `peers.rename` asks it, through `askNames`.

const servesNames = (rec) => rec.speaksShell && rec.services.includes(NAMES_SERVICE);

async function askNames() {
  const rec = [...installedApps.values()].find(servesNames);
  if (!rec) return null;
  try { return await rec.guest.invoke(writeOp(APP_OP_NAMES, EMPTY)); }
  catch (err) { shellPrint(`${rec.name}: ${err.message}`, "err"); throw err; }
}

/** Have the app of `rec` do what there is to do with every peer linked. */
const workAll = (rec) => { for (const key of peers.linked.keys()) void rec.work(key); };
/** The apps that require a service `rec` serves. */
const standingOn = (rec) => [...installedApps.values()]
  .filter((r) => r.requires.some((name) => rec.services.includes(name)));

/** Tell every app's guest the context. Cheap to call often: unchanged context is skipped. */
function postContext() {
  for (const rec of installedApps.values()) void rec.tell();
}

// ── an app's view ───────────────────────────────────────────────────────
//
// Each app's view is its HTML page in a sandboxed iframe loaded from a blob: URL, created at
// install and kept until removal. Hidden views keep receiving renders, so they're current
// when shown. The sandbox keeps a view away from this page; `guardView` (view-guard.js)
// keeps it off the network, so data a view sees can only leave through its guest.
//
// allow-forms lets views use <form> (they preventDefault on submit). allow-downloads lets a
// view hand the user a file from a blob it made (jam saves tracks that way).

function mountView(rec) {
  if (!rec.ui) return;
  // In front at once if it replaces the app that was, as after an upgrade or a Clear.
  const frame = el("iframe", { className: "app-frame", title: `${rec.name} UI` });
  frame.classList.toggle("hidden", rec.key !== activeAppKey);
  frame.setAttribute("sandbox", "allow-scripts allow-forms allow-downloads");
  appPanel.insertBefore(frame, diagnostics);
  rec.blobUrl = openView(frame, guardView(rec.ui));
  rec.frame = frame;
}

function unmountView(rec) {
  if (!rec.frame) return;
  rec.frame.remove();
  URL.revokeObjectURL(rec.blobUrl);
  rec.frame = rec.blobUrl = null;
  rec.loaded = rec.shown = false;
  rec.queue.length = 0;
}

/** Forward a context, or a guest's render bytes (unread by the shell), to its view.
 *
 *  Once loaded (`viewReady`), a view's first render is a context, so it knows its rooms
 *  before drawing messages, then what was queued meanwhile. Context renders aren't queued:
 *  the last is kept for `viewReady`, and a stale one queued would undo it.
 *  `fromPeer` lights the App tab's unread dot. */
function deliverRender(rec, payload, { fromPeer = false, isContext = false } = {}) {
  if (!rec.ui || payload.length === 0) return;
  if (isContext) rec.context = payload;
  if (rec.loaded && rec.context) {
    for (const p of [payload, ...rec.queue.splice(0)]) postRender(rec.frame, p);
  } else if (!isContext) {
    rec.queue.push(payload);
    if (rec.queue.length > MAX_QUEUED_RENDERS) rec.queue.shift();
  }
  if (fromPeer && rec.key === activeAppKey && !tabs.app.btn.classList.contains("active")) {
    tabs.app.btn.classList.add("unread");
  }
}

/** Tell each view loaded whether its user sees it, as that changes: it stays loaded when
 *  hidden. */
function tellShown() {
  const inFront = !document.hidden && tabs.app.btn.classList.contains("active");
  for (const rec of installedApps.values()) {
    const shown = inFront && rec.key === activeAppKey;
    if (!rec.loaded || rec.shown === shown) continue;
    rec.shown = shown;
    rec.frame.contentWindow.postMessage({ type: "shown", shown }, "*");
  }
}

/** A view loaded: it hears whether it is shown, and gets the last context first, once there is
 *  one. */
function viewReady(rec) {
  rec.loaded = true;
  tellShown();
  if (rec.context) deliverRender(rec, rec.context, { isContext: true });
}

/** Post a render to a view. Copied, not transferred: the same bytes are also the transport's
 *  reply to the peer. */
function postRender(frame, payload) {
  frame.contentWindow.postMessage({ type: "render", payload }, "*");
}

// ── reading a bundle ────────────────────────────────────────────────────
// Verify a bundle's signatures and read its facts for the UI and the consent gate. Throws
// for anything malformed, unauthentic or not runnable here (`appFacts`); this is where a
// bundle's `requires` is checked before anyone can consent to it.
function peekBundle(bundleBytes) {
  let v;
  try { v = verifyBundle(sodium, bundleBytes); }
  catch { throw new Error("not a valid app bundle (.skb)"); }
  // The shell's own app holds its label from boot, and the page holds that app's handle.
  if (v.manifest.app === SHELL_APP) throw new Error(`its label "${SHELL_APP}" is the shell's`);
  return {
    key: v.manifest.app,
    authorPk: v.author.slice(),
    // What a consent names; also tells two bundles apart.
    hash: toHex(bundleDigest(v, digest)),
    ...appFacts(v.manifest, isHostService),
  };
}

// Installs and removals run one at a time, so two of them never race on the same label
// (e.g. accepting an offer while a dropped file for that app is still installing).
let appChanges = Promise.resolve();
function queueAppChange(change) {
  const run = appChanges.then(change);
  appChanges = run.catch(() => {});
  return run;
}

/** Install a bundle the user consented to (dropped, accepted from an offer, or restored after
 *  a reload), in turn with other changes, and return its AppRecord. `peeked` skips reading
 *  an already-read bundle again; `fresh` starts the app with nothing kept. */
async function applyAppBundle(bundleBytes, peeked = peekBundle(bundleBytes), fresh = false) {
  return queueAppChange(() => installApp(bundleBytes, peeked, fresh));
}

async function installApp(bundleBytes, peeked, fresh) {
  const { key } = peeked;
  // Taking over a label takes its data and signing scope too, and the label stays its
  // author's after a removal. The owner's bundle is an install or an upgrade; another
  // author's is a handover, which the user confirms.
  const standing = installedApps.get(key);
  const owner = shell.owner(key);
  const handover = owner !== null && toHex(owner) !== toHex(peeked.authorPk);
  // An app goes in only once the app services it requires are served, and never takes a
  // service away from an app that stands on it.
  const refusal = installRefusal(peeked, installedApps.values(), standing ?? null);
  if (refusal) throw new Error(refusal);
  const was = standing ? `${standing.name} ${standing.version}` : `the ${key} app this node had before`;
  if (handover && !confirm(`Replace ${was} with ${peeked.name} ${peeked.version} ` +
        `by a different author (${toHex(peeked.authorPk).slice(0, 12)}…)?`)) {
    throw new Error("replacing an app from a different author was declined");
  }

  const record = {
    ...peeked,
    bundleBytes,
    /** Hash of the raw bundle bytes, to spot a repeated offer before verifying it. */
    raw: toHex(digest(bundleBytes)),
    /** This app as installed: calls into its guest, and its own files as the guest reaches
     *  them. */
    guest: null,
    frame: null,
    blobUrl: null,
    /** Whether its view loaded, what waits for it, and the last context render
     *  (`deliverRender`). */
    loaded: false,
    queue: [],
    context: null,
    /** The conversation its view says is open: `{ room }` / `{ to }` (hex), null for none,
     *  undefined if the view never said. */
    conv: undefined,
  };

  /** Tell its guest and its view the context if it changed (peers.js `teller`), and the view the
   *  guest's answer; one with no shell entry is told nothing. */
  record.tell = !record.speaksShell ? async () => {} : peers.teller({
    invoke: (op, bytes) => invokeApp(record, op, bytes),
    deliver: (answer) => deliverRender(record, answer, { isContext: true }),
    failed: (err) => shellPrint(`${record.name}: ${err.message}`, "err"),
    took: () => workAll(record),
  });
  /** Do what there is to do with a peer (peers.js `worker`). Those that stand on this app may
   *  have more to do then. */
  record.work = !record.speaksShell ? async () => {} : worker({
    next: (key) => record.guest.invoke(writeOp(APP_OP_NEXT, fromHex(key))),
    linked: (key) => peers.linked.has(key) && installedApps.get(record.key) === record,
    deliver: (answer) => deliverRender(record, answer, { fromPeer: true }),
    done: () => {
      if (servesNames(record)) peers.heard();
      else namesPageReads();
      for (const rec of standingOn(record)) workAll(rec);
    },
  });

  // One-shot consent, withdrawn if the install doesn't consume it.
  pendingApprovals.add(peeked.hash);
  try {
    record.guest = await shell.install(bundleBytes, {
      // Only a handover names the label; the kernel refuses another author's bundle
      // without it (§12.5).
      replaces: handover ? key : undefined,
      // The guest's answer to a one-way peer frame is render bytes for this app's view; its
      // answer to a request is the peer's reply, and the view never sees it (§12.10).
      onInbound: (claim, from, answer, oneWay) => {
        void record.work(toHex(from));             // it is awake, and may have said there is news
        if (!oneWay) return;
        deliverRender(record, answer, { fromPeer: true });
        if (servesNames(record)) peers.heard();
        else namesPageReads();
      },
    });
  } finally {
    pendingApprovals.delete(peeked.hash);
  }
  // Emptied before its guest is first told anything, and after the one it replaced is gone.
  if (fresh) emptyStore(record);

  if (standing) unmountView(standing);
  installedApps.set(key, record);
  mountView(record);
  // Tell the new guest how this node booted, then the context, without waiting for its view.
  void tellBooted(record);
  postContext();
  keepApp(record);
  renderAppList();
  // A names app replaced by one that no longer names takes its nicks with it.
  void peers.rename();
  return record;
}

// ── persistence ────────────────────────────────────────────────────────
// The signed bundles are all the app state we need; everything else (including protocol
// routing) derives from them. They're kept with this node (`kept`), along with the install
// order and the active app, so the node has its apps again whenever it starts.
const appKey = (label) => `${STORE}.app.${label}`;
/** The install order, as kept. Read once: this tab alone writes it (`holdNode`). */
let appOrder = [];
try { appOrder = JSON.parse((await kept.get(`${STORE}.order`)) ?? "[]"); } catch {}

/** Keep `rec` with the node. If the store is full, say so; the app still runs until reload.
 *  One installed again after it was removed has the seed it gave kept again too, as this node
 *  still runs from that. */
function keepApp(rec) {
  if (booted?.app === rec.key && localStorage.getItem(SEED_STORE) === null) {
    localStorage.setItem(SEED_STORE, JSON.stringify(booted));
  }
  const order = [...appOrder.filter((k) => k !== rec.key), rec.key];
  if (!kept.set(appKey(rec.key), rec.bundleBytes)) {
    shellPrint(`${rec.name} will not be here after a reload.`, "err");
  } else if (kept.set(`${STORE}.order`, JSON.stringify(order))) appOrder = order;
}

function forgetApp(label) {
  kept.set(appKey(label), null);
  appOrder = appOrder.filter((k) => k !== label);
  kept.set(`${STORE}.order`, JSON.stringify(appOrder));
  // The seed this app gave goes with it: the browser starts next as its own key, as no app
  // is left to say whose this one is.
  if (booted?.app === label) localStorage.removeItem(SEED_STORE);
}

async function restoreInstalledApps() {
  // Read before replaying, which changes the active app.
  const saved = await kept.get(`${STORE}.active`);
  // Replaying in install order reproduces the same routing. Each was consented to when first
  // installed, so it's re-admitted with a fresh consent. An upgrade moves an app behind the
  // apps that require it, so one refused is tried again while others still go in.
  let waiting = [...appOrder];
  while (waiting.length > 0) {
    const refused = [];
    for (const label of waiting) {
      const bytes = await kept.bytes(appKey(label));
      if (!bytes) continue;
      try { await applyAppBundle(bytes); }
      catch (err) { refused.push([label, err]); }
    }
    if (refused.length === waiting.length) {
      for (const [, err] of refused) shellPrint(`Could not restore an app: ${err.message}`, "err");
      break;
    }
    waiting = refused.map(([label]) => label);
  }
  if (saved && installedApps.has(saved)) setActiveApp(saved);
}

// ── the app shown ──────────────────────────────────────────────────────
function setActiveApp(key) {
  const rec = installedApps.get(key);
  if (!rec) return;
  if (!rec.frame) {
    shellPrint(`${rec.name} has no UI to show.`, "err");
    return;
  }
  activeAppKey = key;
  for (const r of installedApps.values()) r.frame?.classList.toggle("hidden", r !== rec);
  tellShown();
  appEmpty.classList.add("hidden");
  appStatus.textContent = `${rec.name} ${rec.version}`.trim();
  kept.set(`${STORE}.active`, activeAppKey);
  renderAppList();
  // A call rings the conversation open in the app in front.
  updateCallStatus();
}

function showNoApp() {
  activeAppKey = null;
  for (const r of installedApps.values()) r.frame?.classList.add("hidden");
  tellShown();
  appEmpty.classList.remove("hidden");
  appStatus.textContent = "no app loaded";
  kept.set(`${STORE}.active`, activeAppKey);
  updateCallStatus();
}

// ── peer-to-peer app offers ────────────────────────────────────────────
//
// An offer is a signed bundle sent over offer/v1 (shell-app.js). Anyone holding a bundle can
// forward it, and the recipient still verifies the original author's signature, which is
// what authenticates it; the forwarding peer is only identified by the channel.
//
// Offers wait in memory, keyed by digest, until accepted, dismissed or the page reloads.
const pendingOffers = new Map();   // bundle digest → { bundleBytes, raw, peeked, fromPkHex }

/** Max pending offers per peer (an offer costs the sender only one frame). */
const MAX_OFFERS_PER_PEER = 8;

/** Max size of an offered bundle. */
const MAX_OFFER_BYTES = 8 * 1024 * 1024;

function handleOffer(bundleBytes, fromPkHex) {
  const drop = (why) => shellPrint(`Offer from ${fromPkHex.slice(0, 8)} dropped: ${why}`, "err");
  // Cheap checks first: verifying a bundle (Ed25519 + ML-DSA) is the expensive part, and a
  // linked peer can send offers as fast as it likes.
  if (bundleBytes.length > MAX_OFFER_BYTES) return drop(`it is over ${MAX_OFFER_BYTES >> 20} MiB`);
  if ([...pendingOffers.values()].filter((o) => o.fromPkHex === fromPkHex).length >= MAX_OFFERS_PER_PEER) {
    return drop(`it has ${MAX_OFFERS_PER_PEER} waiting here already`);
  }
  // Skip bytes we already run or already have on offer, without verifying them again.
  const raw = toHex(digest(bundleBytes));
  if ([...pendingOffers.values(), ...installedApps.values()].some((o) => o.raw === raw)) return;
  let peeked;
  try { peeked = peekBundle(bundleBytes); }
  catch (err) { return drop(err.message); }
  // Same check by digest, which also catches identical content signed again.
  if (pendingOffers.has(peeked.hash) || [...installedApps.values()].some((rec) => rec.hash === peeked.hash)) return;
  pendingOffers.set(peeked.hash, { bundleBytes, raw, peeked, fromPkHex });
  renderOfferList();
  if (!tabs.apps.btn.classList.contains("active")) tabs.apps.btn.classList.add("unread");
  shellPrint(`${fromPkHex.slice(0, 8)} offers app "${peeked.name}" — see the Apps tab.`, "sys");
}

async function acceptOffer(hash) {
  const offer = pendingOffers.get(hash);
  if (!offer) return;
  try {
    const rec = await applyAppBundle(offer.bundleBytes, offer.peeked);
    pendingOffers.delete(hash);
    renderOfferList();
    shellPrint(`Installed ${rec.name} ${rec.version} from offer.`, "sys");
    setActiveApp(rec.key);
  } catch (err) {
    showAppsNotice(`Install from offer failed: ${err.message}`);
  }
}

function dismissOffer(hash) {
  pendingOffers.delete(hash);
  renderOfferList();
}

// ── offering an app ─────────────────────────────────────────────────────
// Send an installed app's signed bundle to every linked peer. Only guests can send, so it
// goes through the shell app (`sendPage`). Recipients can forward it on.
async function offerApp(key) {
  const rec = installedApps.get(key);
  if (!rec) return;
  const linked = [...peers.linked.keys()];
  await Promise.all(linked.map((peerId) => sendPage(SHELL_OP_OFFER, peerId, rec.bundleBytes)
    .catch((err) => shellPrint(`offer to ${peerId.slice(0, 8)} failed: ${err.message}`, "err"))));
  const n = linked.length;
  shellPrint(
    n > 0
      ? `Offered ${rec.name} ${rec.version} to ${n} peer${n === 1 ? "" : "s"}.`
      : `No connected peers to offer ${rec.name} to.`,
    n > 0 ? "sys" : "err");
}

// ── apps panel UI ──────────────────────────────────────────────────────
// Installed and offered apps share one row layout (different buttons). The row shows what
// consent rests on: the protocols the app serves and what it reaches. `app` is the
// `peekBundle` facts, which an AppRecord also carries.

/** Row header: name, version and description, as the author wrote them. */
const appRowHead = (app) => [
  el("div", { className: "app-row-head" },
    el("span", { className: "app-row-name", textContent: app.name }),
    app.version && el("span", { className: "app-row-version", textContent: app.version })),
  app.description && el("div", { className: "app-row-desc", textContent: app.description }),
];

/** One line of `label value` pairs separated by dots. */
const appRowMeta = (pairs) => el("div", { className: "app-row-meta" }, ...pairs.flatMap(
  ([label, value], i) => [i > 0 && " · ", el("b", { textContent: label }), ` ${value}`]));

/** What the bundle serves (claimed protocols and local services, §12.10) and reaches
 *  (`requires`, §12.2), from its signed manifest. On an offer row, this is exactly what
 *  Install grants. A protocol named as a service it also serves is said once, as the
 *  service. A service it reaches that no installed app serves is said to be missing, and
 *  the app is not installed until one is (`installRefusal`). */
function appRowClaims(app) {
  const say = (label, value) =>
    el("span", { className: "app-row-proto" }, el("b", { textContent: label }), ` ${value}`);
  const quoted = (names) => names.map((n) => `“${n}”`).join(", ");
  // One line each: what it serves to peers, then to apps here; and all it reaches.
  const peerProtos = app.protocols.filter((p) => !app.services.includes(p));
  const serves = [];
  if (peerProtos.length) serves.push(quoted(peerProtos));
  if (app.services.length) serves.push(`${quoted(app.services)} to apps on this node`);
  const reaches = app.requires.map((r) => {
    if (Object.hasOwn(APP_GRANTS, r)) return APP_GRANTS[r];
    const served = [...installedApps.values()].some((rec) => rec.services.includes(r));
    return `the “${r}” app service${served ? "" : " (not installed)"}`;
  });
  return el("div", { className: "app-row-meta" },
    say("serves", serves.length ? serves.join("; ") : "nothing — receives nothing"),
    say("reaches", reaches.length ? reaches.join(", ") : "nothing"));
}

/** A row for an installed or offered app. `from` is the offering peer, `note` a line above
 *  the buttons; each button is `[label, class, onClick, disabled]`. */
function appRow(app, { className, from, note, buttons }) {
  return el("li", { className }, ...appRowHead(app),
    appRowMeta([["id", app.key], ["author", toHex(app.authorPk).slice(0, 8)],
      ...(from ? [["from", from.slice(0, 8)]] : []), ["bundle", app.hash.slice(0, 12)]]),
    appRowClaims(app),
    note && el("div", { className: "app-row-meta", textContent: note }),
    el("div", { className: "app-row-buttons" }, ...buttons.map(([textContent, className, onclick,
      disabled = false]) => el("button", { className, textContent, disabled, onclick }))));
}

/** Placeholder row for an empty list. */
const emptyRow = (text) => el("li", { className: "empty-row", textContent: text });

function renderAppList() {
  if (installedApps.size === 0) { appListEl.replaceChildren(emptyRow("No apps installed yet.")); return; }
  appListEl.replaceChildren(...[...installedApps.values()].map((rec) => {
    const active = rec.key === activeAppKey;
    return appRow(rec, {
      className: active ? "app-row active" : "app-row",
      buttons: [
        ...(rec.frame ? [[active ? "Active" : "Open", "icon primary", () => { setActiveApp(rec.key); showTab("app"); }, active]] : []),
        ["Offer to peers", "icon", () => offerApp(rec.key)],
        ["Remove", "icon danger", () => removeApp(rec.key)],
      ],
    });
  }));
  // What an offer needs may be installed now, or gone.
  if (pendingOffers.size > 0) renderOfferList();
}

// ── what this browser keeps ────────────────────────────────────────────
/** The bytes an app keeps, from its own files. */
const storedBytes = ({ guest: { fs } }) => (fs?.list() ?? []).reduce((n, k) => n + Math.max(0, fs.size(k)), 0);
/** Delete what an app keeps. */
/** Delete what `rec` keeps. If it signs with this node's key, every app is told (`lost`). */
function emptyStore({ guest: { fs }, requires }) {
  for (const k of fs?.list() ?? []) fs.delete(k);
  if (!requires.includes("identity")) return;
  peers.lost = Date.now();
  kept.set(LOST, String(peers.lost));
  postContext();
}
function byteSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1 << 20) return `${(n / 1024).toFixed(0)} KB`;
  return n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / (1 << 30)).toFixed(1)} GB`;
}

/** The browser said no to `persist()` in this page's life. Chrome answers without asking and
 *  the same each time, so the button goes until a reload rather than asking again for nothing. */
let persistDeclined = false;

/** The Network tab's "Kept in this browser": whether what the node keeps lasts, and how much
 *  each app keeps. Drawn each time the tab is shown. */
async function renderStore() {
  const keptLine = document.getElementById("store-kept");
  const persistRow = document.getElementById("store-persist-row");
  const lasting = typeof files.flush === "function";
  const persisted = lasting && (await navigator.storage?.persisted?.().catch(() => false));
  const estimate = await navigator.storage?.estimate?.().catch(() => null);
  const room = estimate
    ? `: ${byteSize(estimate.usage ?? 0)} of the ${byteSize(estimate.quota ?? 0)} it allows this page`
    : "";
  keptLine.textContent = !lasting
    ? "Nothing: this browser gives the page no storage, so all of it goes when the tab closes."
    : persisted ? `Kept until you clear it${room}.`
    : `Kept, though the browser may clear it when space runs low${room}.` +
      (persistDeclined ? " The browser declined to promise more: Chrome keeps it for a site you" +
        " bookmark or install, so do that and ask again after a reload." : "");
  persistRow.hidden = !lasting || persisted || persistDeclined;
  const why = "Delete what it keeps here, and start it afresh";
  const rows = [...installedApps.values()].map((rec) => el("li", { className: "app-row" },
    ...appRowHead({ name: rec.name }), appRowMeta([["keeps", byteSize(storedBytes(rec))]]),
    el("div", { className: "app-row-buttons" },
      iconButton("Clear", () => clearApp(rec.key), why))));
  if (rows.length === 0) rows.push(emptyRow("No apps installed yet."));
  document.getElementById("store-list").replaceChildren(...rows);
}
/** Delete what an app keeps in this browser and start it afresh from its bundle, so it holds
 *  only what it gets back from peers. */
function clearApp(key) {
  const rec = installedApps.get(key);
  if (!rec) return;
  const held = byteSize(storedBytes(rec));
  const asked = `Delete the ${held} ${rec.name} keeps in this browser, and start it afresh? ` +
    "It gets back what peers hold of it.";
  if (!confirm(asked)) return;
  void applyAppBundle(rec.bundleBytes, undefined, true).then(() => renderStore(), (err) => {
    shellPrint(`${rec.name} was not cleared: ${err.message}`, "err");
  });
}
document.getElementById("store-persist").addEventListener("click", () => {
  const asked = navigator.storage?.persist?.() ?? Promise.resolve(false);
  void asked.catch(() => false).then((granted) => {
    if (!granted) persistDeclined = true;
    return renderStore();
  });
});

function removeApp(key) {
  const rec = installedApps.get(key);
  if (!rec) return;
  // An app another stands on stays until that one goes.
  const refused = () => {
    const why = removalRefusal(rec, installedApps.values());
    if (why) showAppsNotice(`${rec.name} was not removed: ${why}.`);
    return why !== null;
  };
  if (refused()) return;
  const held = storedBytes(rec);
  const deleted = held ? `, and the ${byteSize(held)} it keeps in this browser deleted` : "";
  // Its seed goes too (`forgetApp`), so say that this browser's key changes with it.
  const seed = booted?.app !== key ? ""
    : " This browser's key comes from its seed: after a reload, it is the browser's own, " +
      `unless ${rec.name} is installed again first.`;
  const asked = `Remove ${rec.name} ${rec.version}? The app will be uninstalled${deleted}.`;
  if (!confirm(asked + seed)) return;
  void queueAppChange(() => {
    // Replaced while the dialog was open: that's not the app the user chose to remove.
    if (installedApps.get(key) !== rec) {
      shellPrint(`${rec.name} ${rec.version} was replaced meanwhile, so it was not removed.`, "err");
      return;
    }
    if (refused()) return;
    // Uninstall drops the label's slot: its protocol claims and guest realm (§12.5).
    shell.uninstall(key);
    installedApps.delete(key);
    // What it kept goes with it: the store is the node's apps', not a place apps leave things.
    emptyStore(rec);
    unmountView(rec);
    if (activeAppKey === key) showNoApp();
    forgetApp(key);
    renderAppList();
    void peers.rename();
  });
}

function renderOfferList() {
  offersSection.hidden = pendingOffers.size === 0;
  offerListEl.replaceChildren(...[...pendingOffers].map(([hash, offer]) => {
    // Install waits until what the app needs is installed.
    const why = installRefusal(offer.peeked, installedApps.values(), installedApps.get(offer.peeked.key) ?? null);
    return appRow(offer.peeked, {
      className: "app-row offer-row",
      from: offer.fromPkHex,
      note: why && `Not yet: ${why}.`,
      buttons: [["Install", "icon primary", () => acceptOffer(hash), why !== null], ["Dismiss", "icon", () => dismissOffer(hash)]],
    });
  }));
}

// ── drag-drop + file picker plumbing ───────────────────────────────────
async function loadDroppedFile(file) {
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Dropping a file is the consent (§12.4). A bundle this shell won't run is refused with
  // the reason.
  try {
    const record = await applyAppBundle(bytes);
    shellPrint(`Installed ${record.name} ${record.version}`, "sys");
    setActiveApp(record.key);
  } catch (err) {
    showAppsNotice(`Install failed: ${err.message}`);
  }
}

dropzone.addEventListener("click", () => appFileInput.click());
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    appFileInput.click();
  }
});
appFileInput.addEventListener("change", async () => {
  const f = appFileInput.files && appFileInput.files[0];
  appFileInput.value = "";
  if (f) await loadDroppedFile(f);
});
["dragenter", "dragover"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropzone.classList.add("dragover");
  }));
["dragleave", "drop"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (ev !== "drop") dropzone.classList.remove("dragover");
  }));
dropzone.addEventListener("drop", async (e) => {
  dropzone.classList.remove("dragover");
  const dt = e.dataTransfer;
  if (!dt || !dt.files || dt.files.length === 0) return;
  for (const f of dt.files) await loadDroppedFile(f);
});
// Dropped anywhere else, a link would be opened, and a view chooses the link in what it has
// the user drag. A text field may take what is dropped on it, as text.
for (const type of ["dragover", "drop"]) {
  window.addEventListener(type, (e) => {
    if (e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  });
}
openAppsBtn.addEventListener("click", () => showTab("apps"));

// ─── what a view says to the shell ─────────────────────────────────────
// Messages from views (app-api.js). `ready` and `call` concern the view's own app; the shell
// passes call bytes through unread. `conv` and `contact` ask the shell about rooms and
// peers. Views are untrusted pages, so every message is shape-checked.

/** Whether `v` is 32 bytes of lowercase hex (a key or room id). */
const isHex32 = (v) => typeof v === "string" && HEX32_RE.test(v);

window.addEventListener("message", (ev) => {
  const rec = [...installedApps.values()].find((r) => r.frame && r.frame.contentWindow === ev.source);
  const msg = ev.data;
  if (!rec || !msg) return;

  if (msg.type === "ready") { viewReady(rec); return; }

  // Bytes for the app's guest. Every call gets an answer (the guest's reply or its error),
  // so a view never waits forever.
  if (msg.type === "call") {
    if (!(msg.bytes instanceof Uint8Array) || !Number.isSafeInteger(msg.id)) return;
    // The app may be gone by now. The answer is this call's alone, so transfer it.
    const answer = (fields, transfer = []) => rec.frame?.contentWindow.postMessage({ type: "answer", id: msg.id, ...fields }, "*", transfer);
    const call = invokeApp(rec, APP_OP_UI, msg.bytes);
    void call.catch(() => {}).then(() => workAll(rec));
    call.then((payload) => answer({ payload }, ownsBuffer(payload) ? [payload.buffer] : []), (err) => {
      shellPrint(`${rec.name}: ${err.message}`, "err");
      answer({ error: err.message });
    });
    return;
  }

  // The conversation open in the view (room, peer or none); calls started now go there.
  if (msg.type === "conv") {
    rec.conv = isHex32(msg.room) ? { room: msg.room } : isHex32(msg.to) ? { to: msg.to } : null;
    // The call bar shows who a call would ring, which just changed.
    updateCallStatus();
    return;
  }

  // Make a peer a contact (so the link outlives shared rooms), typically before a view
  // messages it directly. Only peers the node already knows (a room-mate or linked peer) are
  // allowed; otherwise a view could make the node dial any key. Other keys must be added by
  // the user on the Network tab.
  if (msg.type === "contact") {
    if (!isHex32(msg.peer) || peers.contacts.has(msg.peer) || msg.peer === myPkHex) return;
    if (!peers.linked.has(msg.peer) && peers.roomsOf(msg.peer).length === 0) {
      shellPrint(`${rec.name} asked to make ${msg.peer.slice(0, 8)} a contact, which is not a peer this node ` +
        "shares a room with or is linked to. Add it on the Network tab to link to it.", "err");
      return;
    }
    addContact(msg.peer, null);
    return;
  }

  // The public node keys master seeds give: [ed pk 32][ml pk 1952] each, which only the
  // shell's crypto derives. Nothing of this node's own goes back.
  if (msg.type === "keys") {
    const fine = Number.isSafeInteger(msg.id) && Array.isArray(msg.seeds) && msg.seeds.length <= MAX_KEY_SEEDS
      && msg.seeds.every((x) => x instanceof Uint8Array && x.length === 32);
    const reply = (fields) => rec.frame?.contentWindow.postMessage({ type: "keys", id: msg.id, ...fields }, "*");
    if (!fine) { reply({ error: `keys takes up to ${MAX_KEY_SEEDS} seeds of 32 bytes` }); return; }
    reply({ keys: msg.seeds.map((seed) => {
      const identity = deriveNodeKey(sodium, seed), ml = deriveHybridKey(sodium, identity);
      const key = concat([identity.publicKey, ml.publicKey]);
      identity.privateKey.fill(0);
      ml.privateKey.fill(0);
      return key;
    }) });
    return;
  }

  // A hybrid signature by the key a master seed gives, under the asking app's own scope, as
  // its guest's identity/sign-hybrid makes one, so the guest checks it: the persona view's
  // recovery key, which is derived while the phrase is typed and kept nowhere.
  if (msg.type === "sign") {
    const fine = Number.isSafeInteger(msg.id) && msg.seed instanceof Uint8Array
      && msg.seed.length === 32 && msg.msg instanceof Uint8Array
      && msg.msg.length <= MAX_SIGN_BYTES;
    const reply = (fields) =>
      rec.frame?.contentWindow.postMessage({ type: "sign", id: msg.id, ...fields }, "*");
    if (!fine) {
      reply({ error: `sign takes a seed of 32 bytes, and at most ${MAX_SIGN_BYTES} to sign` });
      return;
    }
    const identity = deriveNodeKey(sodium, msg.seed), ml = deriveHybridKey(sodium, identity);
    const scope = appSignScope(identity, rec.key);
    reply({ sig: identityService(sodium, scope, () => ml)["identity/sign-hybrid"](msg.msg) });
    identity.privateKey.fill(0);
    ml.privateKey.fill(0);
    return;
  }

  // Open a link in a new tab (`askToOpen`).
  if (msg.type === "open") { askToOpen(rec, msg.url); return; }

  // Restart the tab as the node a seed gives (`bootFromSeed`).
  if (msg.type === "boot") bootFromSeed(rec, msg);
});

const linkAsk = document.getElementById("link-ask");
document.getElementById("link-ask-no").onclick = () => linkAsk.close();

/** An app asks to open a link, which its view cannot. The user decides, seeing the whole
 *  address: the app chose it, so it may carry anything the app knows to the site. */
function askToOpen(rec, address) {
  const refuse = (why) => shellPrint(`${rec.name} asked to open a link, but ${why}.`, "sys");
  let url;
  try { url = new URL(address); } catch { return refuse("it is not a whole address"); }
  if (!["https:", "http:"].includes(url.protocol)) return refuse("it is not to a website");
  if (!navigator.userActivation.isActive) return refuse("not from a click, so you were not asked");
  // One at a time, so the address cannot change under the click that opens it.
  if (linkAsk.open) return refuse("you were being asked about another");
  document.getElementById("link-ask-who").textContent =
    `${rec.name} asks to open ${url.host} in a new tab. The site is sent this whole address:`;
  document.getElementById("link-ask-url").textContent = url.href;
  document.getElementById("link-ask-open").onclick = () => {
    linkAsk.close();
    window.open(url.href, "_blank", "noopener,noreferrer");
  };
  linkAsk.showModal();
}

/** Send `rec`'s guest the `boot` op (app-api.js); its answer goes to the view. */
async function tellBooted(rec) {
  if (!rec.speaksShell) return;
  const note = booted?.app === rec.key ? fromHex(booted.note) : EMPTY;
  try { deliverRender(rec, await invokeApp(rec, APP_OP_BOOT, note)); }
  catch (err) { shellPrint(`${rec.name}: ${err.message}`, "err"); }
}

/** An app asks to restart the browser's node as the one `msg.seed` gives, or, for null, as
 *  the browser's own again. The user decides: the key is who this node is to every peer and
 *  app. With `msg.keep`, the node goes on with what the apps kept here, unless another app
 *  gave this key's seed. */
function bootFromSeed(rec, msg) {
  const { seed } = msg;
  const note = msg.note instanceof Uint8Array ? msg.note : EMPTY;
  // A boot not done is never silent: the view is told why (`boot-refused`), as the log is.
  const refuse = (why) => {
    shellPrint(`${rec.name} asked to change this browser's key, but ${why}.`, "sys");
    rec.frame?.contentWindow.postMessage({ type: "boot-refused", why }, "*");
  };
  if (seed !== null && !(seed instanceof Uint8Array && seed.length === 32)) return refuse("its seed is not 32 bytes");
  if (note.length > MAX_BOOT_NOTE) return refuse(`its note is ${note.length} bytes, over the ${MAX_BOOT_NOTE} this shell keeps`);
  // An empty note is what an app hears of a key it gave no seed of.
  if (seed && note.length === 0) return refuse("its note is empty, which would say the key is not its");
  if (seed === null && !booted) return refuse("this browser's key is its own already");
  // Only from a click: otherwise a view could hold the shell in one confirm after another.
  if (!navigator.userActivation.isActive) return refuse("not from a click, so you were not asked");
  const key = seed && toHex(deriveNodeKey(sodium, seed).publicKey);
  const asked = seed
    ? `${rec.name} asks to restart this browser as the node key ${key.slice(0, 8)}…, ` +
      "from a seed it gives, kept on this device. Peers and apps will know this browser by that key."
    : `${rec.name} asks to restart this browser as its own key, ` +
      "forgetting the seed it gave and what was kept for it.";
  if (!confirm(asked)) return refuse("you declined");
  forgetSeed();
  if (seed) {
    const keep = { seed: toHex(seed), app: rec.key, note: toHex(note) };
    if (msg.keep === true && (!booted || booted.app === rec.key)) keep.dir = homeHex;
    localStorage.setItem(SEED_STORE, JSON.stringify(keep));
  }
  void restart();
}

/** Back to the browser's own key. The store of the node the seed gave goes at the next start,
 *  as any but the browser's own and the current seed's do. */
function forgetSeed() {
  localStorage.removeItem(SEED_STORE);
}

/** Whether `bytes` spans its whole buffer, so transferring the buffer exposes nothing else. */
const ownsBuffer = (bytes) => bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;

// ---------------------------------------------------------------------------
// Networking. The transport bundle (a confined guest) does the handshake, encryption,
// relay registration, the move to WebRTC and redialing (§12.6, §12.7); net-rtc only holds
// the RTCPeerConnections. Who we want linked is peers.js's. Below is what's the page's own:
// UI, persistence across reloads, and telling peers about contact changes.
//
// The relay's URL holds the relay operator's secret, so it is never put in shared links.
// ---------------------------------------------------------------------------

/** Make `key` a contact (secret or null). It's told once linked, with this node's contact
 *  secret, and adds this node back if it holds that secret already (`onPageNotice`). */
function addContact(key, secret) {
  if (key === myPkHex) return;
  if (!peers.contacts.has(key)) untoldPeers.set(key, true);
  peers.addContact(key, secret);
  saveContacts();
  renderRoomList();
  dropAdded(key);
}

// Peers that added this node and are not its contacts, on the Network tab: key hex → row.
const addedRows = new Map();

/** Show on the Network tab that `key` added this node, with Add back, which makes it a
 *  contact with `secret`, the one its add carried, and Dismiss. One row a peer, which goes
 *  once the peer is a contact. */
function showAdded(key, secret) {
  dropAdded(key);
  const li = el("li", { className: "peer-row" },
    el("span", { className: "peer-row-id", textContent: peers.label(key), title: key }),
    el("span", { className: "peer-row-where", textContent: "added you as a peer" }),
    iconButton("Add back", () => addContact(key, secret)),
    iconButton("Dismiss", () => dropAdded(key)));
  addedRows.set(key, li);
  addedListEl.append(li);
  addedListEl.hidden = false;
  if (!tabs.relay.btn.classList.contains("active")) tabs.relay.btn.classList.add("unread");
}

function dropAdded(key) {
  addedRows.get(key)?.remove();
  addedRows.delete(key);
  addedListEl.hidden = addedRows.size === 0;
}

/** Remove contact `key` and tell it, unless it told us first. */
function removeContact(key, { tell = true } = {}) {
  const before = [...peers.wanted.keys()];
  // A peer never told it was added doesn't need a removal notice.
  const knows = untoldPeers.get(key) !== true;
  untoldPeers.delete(key);
  peers.removeContact(key);
  saveContacts();
  renderRoomList();
  if (!tell || !knows) { peers.hangUpUnwanted(before); return; }
  void tellRemoved(key, before);
}

/** A contact secret in hex, "" for none. */
const secretHex = (secret) => (secret ? toHex(secret) : "");

/** The shell/v1 notice to `key` that we added (true) or removed (false) it, or, with no
 *  `added`, the answer to its add. An add and an answer carry this node's contact secret,
 *  none when it is open, so the peer can reach it without a room, and the peer's own as held
 *  here (`yours`), which shows it this node holds what it gave. */
const peerNotice = (key, added) => toJson(added === false
  ? { peer: false }
  : { peer: added, secret: secretHex(myContactSecret),
      yours: secretHex(peers.contacts.get(key)) });

/** Tell `key` we removed it, then hang up on peers in `before` no longer wanted. (A closing
 *  link still delivers what was sent first, §12.6.) If `key` isn't linked, the notice is
 *  queued, since sending would dial it. */
async function tellRemoved(key, before) {
  let told = false;
  try {
    if (peers.linked.has(key)) told = await tellPage(key, peerNotice(key, false));
  } catch { /* not told: owed, below */ }
  if (!told && !peers.contacts.has(key)) untoldPeers.set(key, false);
  peers.hangUpUnwanted(before);
}

/** Send queued add/remove notices to peers that are now linked. */
function tellPeers() {
  for (const [key, added] of [...untoldPeers]) {
    if (!peers.linked.has(key)) continue;
    untoldPeers.delete(key);
    // A removed peer that relinked is told again, then hung up on.
    if (added) void tellPage(key, peerNotice(key, true)).catch(() => {});
    else void tellRemoved(key, [key]);
  }
}

/** Re-add `key` as a contact and dial it fresh with `secret` (or none). */
function recontact(key, secret) {
  peers.callAfresh(key);
  addContact(key, secret);
}

/** A contact row's Connect: dial with the secret in its field. */
function connectPeer(key, field) {
  const secret = readHex32(field, "A contact secret is 64 hex characters.");
  if (secret !== undefined) recontact(key, secret);
}

/** Set our contact secret, or null to open the node to any caller (§12.6.3). Existing
 *  links stay up, and room-mates are always answered. */
async function setMyContact(secret) {
  const now = await peers.net(new OpArgs("contact").blob(secret ?? EMPTY));
  myContactSecret = now.length > 0 ? now : null;
  kept.set("shell.contactSecret", secret ? toHex(secret) : "open");
  updateContactHint();
}

// Render the empty lists, then restore the apps kept with this node, so forwarding offers
// works as soon as peers connect.
renderAppList();
renderOfferList();
restoreInstalledApps().catch((err) =>
  shellPrint(`Restore failed: ${err.message}`, "err"));

// ─── live audio/video calls ────────────────────────────────────────────
//
// Calls use MediaCalls (media-rtc.js), signaled through the shell app. Starting a call
// rings the conversation open in the app (a room's linked members, or one peer), and
// `followPeers` keeps that up to date (`callPeers`). A ringing peer only sees who is calling;
// no media flows either way until it accepts (`incomingCall`). Mic and camera start on and
// have their own toggles (`capture`, `release`). Remote tracks land in per-peer tiles.
//
// Calls live here, not in app views, because a sandboxed view has an opaque origin and
// `getUserMedia` fails there with a SecurityError regardless of the iframe's `allow`.

const callBar      = document.getElementById("call-bar");
const callStartBtn = document.getElementById("call-start");
const callDeclineBtn = document.getElementById("call-decline");
const callMuteBtn  = document.getElementById("call-mute");
const callCamBtn   = document.getElementById("call-cam");
const callEndBtn   = document.getElementById("call-end");
const callStatus   = document.getElementById("call-status");
const videoTiles   = document.getElementById("video-tiles");

// Our captured mic/camera tracks during a call (minus any that are off), or null.
let localStream = null;
const remoteTiles = new Map(); // pkHex -> { wrap, video, stream }
// The conversation of the current call: the app's `conv` when it started (`{ room }` /
// `{ to }`, null for none), or undefined if the app never said or none was shown.
let callScope;

/** Linked peer keys, hex. */
const linkedKeys = () => [...peers.linked.keys()];

/** Members of the joined room with this id (empty if not joined). */
const membersOf = (id) => peers.roomById(id)?.[1].members ?? new Set();

/** The linked peers in a call with `scope`: a room's members, or one peer. With undefined
 *  scope (the app never said), everyone linked. */
function peersIn(scope, linked) {
  if (scope === undefined) return linked;
  if (scope === null) return [];
  if (scope.to) return linked.filter((p) => p === scope.to);
  const members = membersOf(scope.room);
  return linked.filter((p) => members.has(p));
}

/** The linked peers in the current call. */
const callPeers = (linked) => peersIn(callScope, linked);

/** Describe, in the shell's own words, who a call with `scope` would ring. The open
 *  conversation is the view's claim, so the call bar states the result for the user. */
function callTarget(scope) {
  const n = peersIn(scope, linkedKeys()).length;
  if (scope === undefined) {
    return n === 0 ? "nobody, since no peer is linked" : n === 1 ? "the 1 linked peer" : `all ${n} linked peers`;
  }
  if (scope === null) return "nobody, since no conversation is open in the app";
  if (scope.to) return n > 0 ? peers.label(scope.to) : `${peers.label(scope.to)}, who is not linked`;
  const [room] = peers.roomById(scope.room) ?? [];
  if (!room) return "nobody, since this node is not in that room";
  return n === 0 ? `nobody, since no one in ${friendlyRoom(room)} is linked` : `the ${n} linked in ${friendlyRoom(room)}`;
}

/** The call's shared name: the room id, "direct" for one peer, or "all". */
const callName = (scope) => scope === undefined ? "all" : scope?.room ?? "direct";

/** The key a declined call is remembered by: the peer for a direct call, else its name. */
const callId = (peer, call) => call === "direct" ? peer : call;

// Declined or hung-up calls (by `callId`); they don't ring again while still going.
const declined = new Set();

/** The first incoming call we could join and haven't declined, as
 *  `{ id, scope, callers }`, or null. A room call counts only if its caller is in that room
 *  with us. */
function incomingCall() {
  const callers = media.callers;
  for (const [from, call] of callers) {
    const direct = call === "direct";
    if (!direct && call !== "all" && !membersOf(call).has(from)) continue;
    if (declined.has(callId(from, call))) continue;
    return {
      id: callId(from, call),
      scope: direct ? { to: from } : call === "all" ? undefined : { room: call },
      callers: direct ? [from] : [...callers].filter(([, c]) => c === call).map(([p]) => p),
    };
  }
  return null;
}

/** Call participants changed: forget declines for calls that have ended, and update the
 *  call bar. */
function callersChanged() {
  const live = new Set([...media.callers].map(([from, call]) => callId(from, call)));
  for (const id of [...declined]) if (!live.has(id)) declined.delete(id);
  updateCallStatus();
}

function updateCallStatus() {
  const ring = localStream ? null : incomingCall();
  callStartBtn.textContent = ring ? "Accept call" : "Start call";
  callStartBtn.classList.toggle("primary", !!ring);
  callBar.classList.toggle("ringing", !!ring);
  callBar.classList.toggle("idle", !localStream);
  if (ring) {
    const [first, ...more] = ring.callers;
    const [room] = (ring.scope?.room && peers.roomById(ring.scope.room)) || [];
    callStatus.textContent = `${peers.label(first)}${more.length > 0 ? ` and ${more.length} more are` : " is"} calling` +
      (room ? ` in ${friendlyRoom(room)}` : "");
  } else if (!localStream) {
    // Show who a call started now would ring.
    callStatus.textContent = `a call rings ${callTarget(installedApps.get(activeAppKey)?.conv)}`;
  } else {
    const n = media.size;
    callStatus.textContent = n === 0
      ? "in call (waiting for peers)"
      : `in call · ${n} peer${n === 1 ? "" : "s"}`;
  }
}

function showTilesIfAny() {
  videoTiles.classList.toggle("hidden", !localTile && remoteTiles.size === 0);
}

/** Show a tile's video, or just its label when there's no live video (no camera, or the
 *  peer turned it off, which mutes the track). */
function drawTile(wrap, stream) {
  const video = stream.getVideoTracks().some((t) => t.readyState === "live" && !t.muted);
  wrap.classList.toggle("no-video", !video);
}

/** Create a video tile with a label. Our own plays muted. */
function makeTile(label, stream, own) {
  const video = el("video", { autoplay: true, muted: own, playsInline: true, srcObject: stream });
  const wrap = el("div", { className: own ? "tile local" : "tile" },
    video, el("div", { className: "tile-label", textContent: label }));
  if (own) wrap.id = "tile-local";
  videoTiles.appendChild(wrap);
  return { wrap, video, stream };
}

// Our own tile during a call.
let localTile = null;

function removeTile(tile) {
  tile.video.srcObject = null;
  tile.wrap.remove();
}

function ensureLocalTile() {
  localTile ??= makeTile(`me · ${myPkHex.slice(0, 8)}`, localStream, true);
  showTilesIfAny();
}

function removeLocalTile() {
  if (!localTile) return;
  removeTile(localTile);
  localTile = null;
  showTilesIfAny();
}

function getOrCreateRemoteTile(pkHex) {
  let t = remoteTiles.get(pkHex);
  if (t) return t;
  t = makeTile(pkHex.slice(0, 8), new MediaStream(), false);
  remoteTiles.set(pkHex, t);
  showTilesIfAny();
  updateCallStatus();
  return t;
}

function removeRemoteTile(pkHex) {
  const t = remoteTiles.get(pkHex);
  if (!t) return;
  removeTile(t);
  remoteTiles.delete(pkHex);
  showTilesIfAny();
  updateCallStatus();
}

/** Start a call with the open conversation, or accept the ringing one, with mic and camera
 *  on. If the browser grants neither, the call continues with both off. */
function startCall() {
  if (localStream) return;
  // If a call is ringing, this accepts it, whatever the app has open.
  const ring = incomingCall();
  localStream = new MediaStream();
  callScope = ring ? ring.scope : installedApps.get(activeAppKey)?.conv;
  media.start(callName(callScope), callPeers, linkedKeys());
  callStartBtn.disabled = true;
  callEndBtn.disabled = false;
  ensureLocalTile();
  showCapture();
  updateCallStatus();
  shellPrint(ring ? "Call accepted." : `Call started with ${callTarget(callScope)}.`, "sys");
  void capture({ audio: true, video: true });
}

function endCall() {
  if (!localStream) return;
  // Don't ring again for this call while others are still in it.
  declined.add(callId(callScope?.to, callName(callScope)));
  media.end();
  for (const t of localStream.getTracks()) t.stop();
  localStream = null;
  removeLocalTile();
  for (const pkHex of Array.from(remoteTiles.keys())) removeRemoteTile(pkHex);
  callStartBtn.disabled = false;
  callMuteBtn.disabled = true;
  callCamBtn.disabled = true;
  callEndBtn.disabled = true;
  showCapture();
  callersChanged();
  shellPrint("Call ended.", "sys");
}

/** Decline the ringing call. Callers aren't told; it just stops ringing here. */
function declineCall() {
  const ring = incomingCall();
  if (!ring) return;
  declined.add(ring.id);
  updateCallStatus();
}

/** Update the mic/camera button labels and our own tile. */
function showCapture() {
  const [mic] = localStream?.getAudioTracks() ?? [];
  const [cam] = localStream?.getVideoTracks() ?? [];
  callMuteBtn.textContent = mic?.enabled ? "Mute" : "Unmute";
  callCamBtn.textContent = cam ? "Stop video" : "Start video";
  if (localTile) drawTile(localTile.wrap, localStream);
}

/** Capture the mic (`audio`), camera (`video`) or both, and publish to the call, including
 *  to peers who join later. */
async function capture(what) {
  const stream = localStream;
  if (what.audio) callMuteBtn.disabled = true;
  if (what.video) callCamBtn.disabled = true;
  let tracks = [];
  try {
    tracks = (await navigator.mediaDevices.getUserMedia(what)).getTracks();
  } catch (err) {
    shellPrint(`getUserMedia failed: ${err.message}`, "err");
  }
  // Hung up while the browser was asking: discard the tracks.
  if (localStream !== stream) { for (const t of tracks) t.stop(); return; }
  if (what.audio) callMuteBtn.disabled = false;
  if (what.video) callCamBtn.disabled = false;
  for (const track of tracks) {
    // The track ends if the device is unplugged or permission is withdrawn.
    track.addEventListener("ended", () => release(track));
    stream.addTrack(track);
    media.publish(track, stream);
  }
  showCapture();
}

/** Stop sending and capturing a track. */
function release(track) {
  if (!localStream?.getTracks().includes(track)) return;
  media.unpublish(track);
  track.stop();
  localStream.removeTrack(track);
  showCapture();
}

/** Mute only disables the mic track (it stays captured, so unmute is instant). If we never
 *  got a mic, ask for one. */
function toggleMute() {
  if (!localStream) return;
  const [mic] = localStream.getAudioTracks();
  if (!mic) { void capture({ audio: true }); return; }
  mic.enabled = !mic.enabled;
  showCapture();
}

/** The camera is only captured while video is on, so stopping video releases it. */
function toggleCamera() {
  if (!localStream) return;
  const [cam] = localStream.getVideoTracks();
  if (cam) release(cam); else void capture({ video: true });
}

callStartBtn.addEventListener("click", startCall);
callDeclineBtn.addEventListener("click", declineCall);
callEndBtn.addEventListener("click", endCall);
callMuteBtn.addEventListener("click", toggleMute);
callCamBtn.addEventListener("click", toggleCamera);

// ─── relay connection ───────────────────────────────────────────────────
//
// Restart ICE on call connections as soon as the network changes, rather than waiting
// 5–10 s for keepalives to notice. The transport handles its own connections (§12.7).
window.addEventListener("online", () => {
  shellPrint("Network online — restarting ICE", "sys");
  media.restartAllIce();
});
if (navigator.connection && typeof navigator.connection.addEventListener === "function") {
  navigator.connection.addEventListener("change", () => {
    shellPrint("Network changed — restarting ICE", "sys");
    media.restartAllIce();
  });
}

// The room joined when none is typed.
const DEFAULT_ROOM = "global";

// Split a relay URL into its origin, the relay's key and secret as its user, and an
// optional room from the path (so `ws://<relay key>.<secret>@host:8080/my-room` works in
// the URL field). The room is left encoded: a room name has nothing to encode, so anything
// encoded fails `roomNameOk`.
function parseRelay(base) {
  let u;
  try { u = new URL(base); } catch { return null; }
  if (u.protocol !== "ws:" && u.protocol !== "wss:") return null;
  // The relay's key travels as the URL's user, since its link is pinned to it, and its
  // contact secret after it, unless the relay is open.
  if (!/^[0-9a-f]{64}(?:\.[0-9a-f]{64})?$/i.test(u.username)) return null;
  const room = u.pathname.replace(/^\/+|\/+$/g, "");
  return { origin: `${u.protocol}//${u.username.toLowerCase()}@${u.host}`, room };
}

// The Connect in progress, as a token its awaits check, or null. The relay itself is tracked
// in `peers.relay`, and its origin is what a reload reconnects to.
let connecting = null;

/** Check a room name typed in `field`, refusing the field if it is invalid. */
function roomNameOk(room, field) {
  if (ROOM_NAME_RE.test(room)) return true;
  refuse(field, "Room name must match [A-Za-z0-9._-] (up to 128 chars).");
  return false;
}

/** Connect: register on the relay in the URL field (so our key can be called) and join our
 *  rooms there. A room in the URL's path is joined too. */
async function connectRelay() {
  const base = relayUrlInput.value.trim();
  if (!base) return refuse(relayUrlInput, "Enter a relay URL.");
  const target = parseRelay(base);
  if (!target) return refuse(relayUrlInput, "A relay URL is ws://<relay key>.<secret>@host:port "
    + "or wss://<relay key>.<secret>@host, as the relay prints it.");
  if (target.room && !roomNameOk(target.room, relayUrlInput)) return;
  const join = connecting = {};
  try {
    relayShown = -1;
    relayStatus.textContent = "connecting...";
    setRelayPill("connecting", "connecting");
    shellPrint(`Connecting to ${target.origin}...`, "sys");
    if (target.room) await peers.joinRoom(target.room);
    const joined = peers.joinRelay(target.origin);
    showRelayButton();
    await joined;
    if (connecting !== join) return; // disconnected meanwhile, or connecting elsewhere
    connecting = null;
    showRelay();
  }
  catch (err) {
    if (connecting !== join) return;
    connecting = null;
    relayStatus.textContent = "error";
    setRelayPill("err", "relay error");
    shellPrint(`Relay connection failed: ${err?.message ?? err}`, "err");
  }
}

/** Disconnect from the relay. Rooms are kept for the next Connect. */
async function disconnectRelay() {
  if (!peers.relay) return;
  connecting = null;
  const left = peers.leaveRelay();
  showRelayButton();
  // Don't reconnect after a reload either.
  kept.set("shell.relayUrl", null);
  await left;
  showRelay();
  shellPrint("Disconnected from the relay.", "sys");
}

/** The relay button reads Disconnect while connected or connecting. */
function showRelayButton() {
  relayConnectBtn.textContent = peers.relay ? "Disconnect" : "Connect";
  relayConnectBtn.classList.toggle("primary", !peers.relay);
}

/** The joined rooms in a few words, for the pill and status line. */
function roomsLabel() {
  const names = [...peers.rooms.keys()].map(friendlyRoom);
  return names.length === 0 ? "no room" : names.length === 1 ? `room ${names[0]}` : `${names.length} rooms`;
}

/** Show the relay as connected, naming the rooms if any. */
function showConnected() {
  relayStatus.textContent = `connected · ${roomsLabel()}`;
  setRelayPill("ok", peers.rooms.size === 0 ? "connected" : roomsLabel());
}

// Relay state from the transport: 0 none, 1 registered, 2 redialing (§12.6), and 0 on no
// relay. Shown only when it changes, and not while a Connect is in progress (that shows
// "connecting" until it resolves). -1 forces the next state to show.
let relayShown = -1;
function showRelay() {
  const state = peers.relay ? peers.relayState : 0;
  if (state === relayShown || connecting) return;
  relayShown = state;
  if (state === 0) {
    relayStatus.textContent = "disconnected";
    setRelayPill("off", "no relay");
    return;
  }
  const { origin } = peers.relay;
  if (state === 1) {
    shellPrint(`Relay link up — ${roomsLabel()}.`, "sys");
    showConnected();
    // Save the relay so a reload reconnects (and rejoins rooms) automatically. Not the URL
    // as typed: a room in its path is joined once, and kept with the rest until it's left.
    kept.set("shell.relayUrl", origin);
  } else {
    relayStatus.textContent = "unreachable — retrying";
    setRelayPill("err", "relay down");
    // A relay says nothing to a node without its secret, which looks like unreachable here.
    shellPrint(`Relay unreachable — is one running at ${origin}, and is that the whole URL it printed? ` +
      "Retrying; existing P2P links are unaffected.", "err");
  }
}

/** Join the typed room (or the default), in addition to any joined. Connects to the relay
 *  if needed. */
async function joinTypedRoom() {
  const room = relayRoomInput.value.trim() || DEFAULT_ROOM;
  if (!roomNameOk(room, relayRoomInput)) return;
  try {
    shellPrint(`Joining room ${friendlyRoom(room)}...`, "sys");
    await peers.joinRoom(room);
    relayRoomInput.value = "";
  }
  catch (err) {
    shellPrint(`Could not join room ${friendlyRoom(room)}: ${err?.message ?? err}`, "err");
    return;
  }
  if (!peers.relay) await connectRelay();
}

showRelay();
relayConnectBtn.addEventListener("click", () => (peers.relay ? disconnectRelay() : connectRelay()));
roomJoinBtn.addEventListener("click", joinTypedRoom);
onEnter(relayUrlInput, connectRelay);
onEnter(relayRoomInput, joinTypedRoom);

// The Network tab's room list: each room with its members, a share link and Leave.
function renderRoomList() {
  if (peers.rooms.size === 0) roomListEl.replaceChildren(emptyRow("No room joined."));
  else roomListEl.replaceChildren(...[...peers.rooms].map(([name, r]) => {
    const n = r.members.size, others = n === 1 ? "1 other peer" : `${n || "no"} other peers`;
    // One line per member, with Add peer for those not yet contacts.
    const members = [...r.members].sort().map((key) => el("div", { className: "room-member" },
      el("span", { className: "peer-row-id", textContent: peers.label(key), title: key }),
      !peers.contacts.has(key) && iconButton("Add peer", () => addContact(key, null),
        "Make this peer a contact: stay linked whether or not you share a room.")));
    return el("li", { className: "peer-row room-row" },
      el("span", { className: "peer-row-id", textContent: friendlyRoom(name), title: name }),
      el("span", { className: "peer-row-where", textContent: others }),
      iconButton("Copy link", () => void copyOrPrint(roomLink(name),
        `Link to room ${friendlyRoom(name)} copied. Anyone with it can join.`, "link")),
      iconButton("Leave", () => void peers.leaveRoom(name)),
      n > 0 && el("div", { className: "room-members" }, ...members));
  }));
  if (peers.relay && relayShown === 1) showConnected();
}

// ── links ──────────────────────────────────────────────────────────────────
//
// Room link: `#room=<name>`. Anyone with the name can join, so private rooms need an
// unguessable name ("Random"). Contact link: `#pk=<key>[&s=<secret>]`. Both live in the URL
// fragment, which browsers never send, so the relay never learns room names or secrets.

/** Parse `room=` and `pk=`/`s=` from a link or its fragment. */
function parseLink(text) {
  const q = new URLSearchParams(text.slice(text.indexOf("#") + 1));
  const room = q.get("room") ?? "";
  const pk = (q.get("pk") ?? "").toLowerCase(), s = (q.get("s") ?? "").toLowerCase();
  return {
    room: ROOM_NAME_RE.test(room) ? room : undefined,
    contact: HEX32_RE.test(pk) ? { key: pk, secret: HEX32_RE.test(s) ? fromHex(s) : null } : undefined,
  };
}

const pageUrl = () => location.origin + location.pathname + location.search;
const roomLink = (name) => `${pageUrl()}#${new URLSearchParams({ room: name })}`;
/** Our contact link: key, plus secret if set. */
function contactLink() {
  const q = new URLSearchParams({ pk: myPkHex });
  if (myContactSecret) q.set("s", toHex(myContactSecret));
  return `${pageUrl()}#${q}`;
}

/** Explain the contact secret, since a caller without it gets no error, just silence. */
function updateContactHint() {
  contactHint.innerHTML = myContactSecret
    ? "Someone who is not in a room with you must present this node's <strong>contact secret</strong> " +
      "to connect. <strong>Copy contact link</strong> carries it, with your key."
    : "This node is <strong>open</strong>: anyone who reaches it is answered, and can make it do a " +
      "handshake's work. Open is public. <strong>New secret</strong> gates it again, answering only your " +
      "room-mates and whoever you give it to.";
}

// "Random": append 16 random bytes so the room name can't be guessed (see seedrelay's
// README). Lowercase hex survives case-insensitive copy paths.
relayNewRoomBtn.addEventListener("click", () => {
  const name = friendlyRoom(relayRoomInput.value.trim()).slice(0, 95) || "room";
  relayRoomInput.value = `${name}-${toHex(sodium.randombytes_buf(16))}`;
  shellPrint("Private room name minted — press Join, then share its link.", "sys");
  relayRoomInput.focus();
});

/** Copy `text` to the clipboard and log `copied` (if any), or print it to the log if that
 *  fails (permission denied, file://), so the button never silently does nothing. Resolves
 *  to whether it was copied. */
async function copyOrPrint(text, copied, what) {
  try { await navigator.clipboard.writeText(text); }
  catch { shellPrint(`Copy failed — here is the ${what}: ${text}`, "sys"); return false; }
  if (copied) shellPrint(copied, "sys");
  return true;
}

/** Apply the contact secret field: 64 hex chars, or empty for none. */
async function applyContactField() {
  const secret = readHex32(contactInput, "A contact secret is 64 hex characters, or empty to open the node to anyone.");
  if (secret === undefined) return;
  try { await setMyContact(secret); }
  catch (err) { shellPrint(`Could not set the contact secret: ${err.message}`, "err"); }
}
onEnter(contactInput, () => void applyContactField());
contactSetBtn.addEventListener("click", () => void applyContactField());
contactNewBtn.addEventListener("click", () => {
  contactInput.value = toHex(sodium.randombytes_buf(32));
  void applyContactField();
});
contactCopyBtn.addEventListener("click", () => void copyOrPrint(contactLink(), myContactSecret
  ? "Contact link copied — it carries this node's key and contact secret. Anyone with it can connect to you."
  : "Contact link copied — this node's key; the node is open.", "link"));

/** "Add peer": accepts a contact link, or a key plus optional secret. */
function addContactFromFields() {
  const typed = contactAddInput.value.trim();
  const linked = parseLink(typed).contact;
  const key = linked ? linked.key : typed.toLowerCase();
  if (!HEX32_RE.test(key)) {
    return refuse(contactAddInput, "A contact is a contact link, or a key of 64 hex characters.");
  }
  if (key === myPkHex) return refuse(contactAddInput, "That is this node's own key.");
  const secret = readHex32(contactAddSecretInput, "A contact secret is 64 hex characters.");
  if (secret === undefined) return;
  recontact(key, secret ?? linked?.secret ?? null);
  contactAddInput.value = contactAddSecretInput.value = "";
  shellPrint(`Contact ${key.slice(0, 8)} added.`, "sys");
}
contactAddBtn.addEventListener("click", addContactFromFields);
onEnter(contactAddInput, addContactFromFields);
onEnter(contactAddSecretInput, addContactFromFields);

// What a relay URL looks like here: the page's own host, so a phone loading the shell from a
// desktop's LAN IP sees the right one. An HTTPS page can only use wss://, so it assumes the
// same origin proxies the relay (as seedrelay's droplet script sets up). "localhost" on
// file://. The relay's key comes from whoever runs it, so the field starts empty.
function relayUrlHint() {
  if (location.protocol === "https:") return `wss://<relay key>.<secret>@${location.host}`;
  const host = location.hostname || "localhost";
  return `ws://<relay key>.<secret>@${host}:8080`;
}

// React to any change in links, relay state or wanted peers (peers.js `follow`): send owed
// notices, redraw, update every app's context, and keep the call in step. Event-driven only.
function followPeers() {
  tellPeers();
  updatePeerPill();
  renderPeerList();
  postContext();
  media.sync(linkedKeys());
  updateCallStatus();
}

// Restore the relay, rooms and contact secret kept with this node, and reconnect. Rejoining a
// room announces our key, and its members link to the reloaded tab.
const savedRelayUrl = await kept.get("shell.relayUrl");
relayUrlInput.placeholder = relayUrlHint();
if (savedRelayUrl) relayUrlInput.value = savedRelayUrl;
// The secret in force: the key's own unless one was set.
myContactSecret = await peers.net(new OpArgs("contact")).then((s) => (s.length > 0 ? s : null));
if (myContactSecret) contactInput.value = toHex(myContactSecret);
let savedRooms = [];
try { savedRooms = JSON.parse((await kept.get("shell.rooms")) ?? "[]"); } catch {}

// Apply a followed link (join its room, add its contact), then strip it from the address
// bar so a contact secret doesn't linger there.
const followed = parseLink(location.hash);
if (followed.room) {
  savedRooms.push(followed.room);
  shellPrint(`Room link: ${friendlyRoom(followed.room)}.`, "sys");
}
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
for (const name of savedRooms) {
  if (typeof name === "string" && ROOM_NAME_RE.test(name)) await peers.seatRoom(name);
}
updateContactHint();
peers.roomsChanged();
if (followed.contact && followed.contact.key !== myPkHex) {
  addContact(followed.contact.key, followed.contact.secret);
  shellPrint(`Contact link: ${followed.contact.key.slice(0, 8)}` +
    (followed.contact.secret ? ", with its contact secret." : "."), "sys");
}
if (savedRelayUrl) connectRelay();
