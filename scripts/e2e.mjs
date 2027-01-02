// End-to-end test in a real browser: does the SHELL still work?
//
// scripts/smoke.mjs replays the host and the apps' guests headlessly, which is everything
// but the page: browser/shell.js and each app's view only run in a browser. This
// drives two tabs of one — two nodes, since the identity is per tab — with a real
// seedrelay between them, through what a person would do: drop a bundle, join a room,
// offer the app, install the offer, write, replace an app in place, write to one
// peer, start a call, remove an app, reload. Then the jam app beside chat: a message, a reaction,
// a FLAC file added in one tab, downloaded in the other and streamed to it, a seek, the
// list moved on, a peer held to a slow uplink, the list reordered and trimmed, a reload
// that gets the room and its music back from the other tab, and a tab left alone in the
// room. Then what the shell holds a view to: each view tries every way out to a server,
// and asks for a contact the node has never met. Then a third tab booted as the node a
// view's seed gives, and back to a key of its own. Last, persona, circles and forum, in two
// more browsers in a room of their own, with a keeper (keeper-app): a persona made and
// booted from its phrase, given a nick, a circle the other tab and the keeper ask to join
// and are let into, threads in the room and the circle, a post edited and one deleted, who
// keeps the circle's posts, a reload that keeps everything, a forum cleared that gets its
// posts back from the other tab, both tabs clearing their circles and forum at once,
// which get the circle's thread back from the keeper alone, and the persona restored from its
// phrase in the other tab, which writes at once and cuts a thread. Run it after a change to the
// shell or a view:
//
//   npm run e2e            (after `npm run build`)
//
// It needs Chrome, Edge or Chromium installed; E2E_BROWSER is the path of one that lives
// somewhere this script does not look. The browser runs headless under a profile directory of its
// own and is driven over the DevTools pipe, so it joins no browser already running and
// opens no debugging port. The page is served from browser/ and the relay is the
// `seedrelay` dependency, each on a free local port.
//
// It stops at the first step that fails, printing both tabs' Diagnostics and whatever the
// pages logged as an error, and exits non-zero.
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

import { transportBundleBytes } from "seedkernel-wasm/transport-bundle";
import { findBrowser, openBrowser, serveFile } from "./browser.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// ── what it runs against ──────────────────────────────────────────────────────

const browserPath = findBrowser("e2e");
const relayPath = join(root, "node_modules", "seedrelay", "server.mjs");
for (const [path, why] of [
  [join(root, "bundle", "chat.skb"), "run `npm run build` first"],
  [join(root, "bundle", "jam.skb"), "run `npm run build` first"],
  [join(root, "bundle", "hello.skb"), "run `npm run build` first"],
  [join(root, "bundle", "radio.skb"), "run `npm run build` first"],
  ...["persona", "circles", "forum", "keeper"].map((app) => [join(root, "bundle", `${app}.skb`), "run `npm run build` first"]),
  [join(root, "browser", "vendor", "seedkernel", "host"), "run `npm run build` first"],
  [relayPath, "run `npm install` first"],
]) {
  if (!existsSync(path)) { console.error(`e2e: ${path} not found — ${why}`); process.exit(2); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// What a view asked this server for, which is to be nothing (step 22): a view's requests
// carry this mark.
const FROM_A_VIEW = "from-a-view";
const strays = [];
const server = http.createServer((req, res) => {
  if (req.url.includes(FROM_A_VIEW)) strays.push(req.url);
  serveFile(join(root, "browser"), req, res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

// The relay. It answers a page only from an origin it allows, and its defaults are the
// usual local ports, so this one is told the port the page was just given.
const relayPort = await freePort();
// STUN on ports the system picks, so a relay already running here is no trouble.
const relayProc = spawn(process.execPath, [relayPath, "--port", String(relayPort), "--stun", "0", "--allow-origin", origin], { stdio: ["ignore", "pipe", "ignore"] });
const procs = [relayProc];
// Its URL names its key, new each run, which the banner prints.
const relayUrl = await new Promise((resolve) => {
  let out = "";
  const timer = setTimeout(() => { console.error("e2e: the relay did not start"); process.exit(2); }, 5000);
  relayProc.stdout.on("data", (d) => {
    out += d;
    const m = /listening on (ws:\/\/[0-9a-f]{64}\.[0-9a-f]{64}@127\.0\.0\.1:\d+)/.exec(out);
    if (m) { clearTimeout(timer); resolve(m[1]); }
  });
});
relayProc.stdout.resume();

// The browser. A fake camera and microphone, granted without a prompt, let a call start,
// and a page may play audio without a click first, since nothing here is a person's click.
const profile = mkdtempSync(join(tmpdir(), "seedshell-e2e-"));
/** Where the browser puts a file a view saves, each under the id its download was given. */
const saved = mkdtempSync(join(tmpdir(), "seedshell-e2e-saved-"));
/** The radio's: the directory of music it is pointed at, and where it keeps its key. */
const music = mkdtempSync(join(tmpdir(), "seedshell-e2e-music-"));
const radioHome = mkdtempSync(join(tmpdir(), "seedshell-e2e-radio-"));
/** What the radio said, for a run that fails. */
const radioSaid = [];
/** The keeper's: where it stores, and keeps its key. */
const keeperHome = mkdtempSync(join(tmpdir(), "seedshell-e2e-keeper-"));
/** What the keeper said, for a run that fails. */
const keeperSaid = [];
const { proc: browser, send, listeners } = openBrowser(browserPath, profile, [
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
  "--autoplay-policy=no-user-gesture-required", "--mute-audio"]);
browser.on("error", (err) => {
  console.error(`e2e: could not start ${browserPath}: ${err.message}`);
  void cleanup().then(() => process.exit(2));
});
procs.push(browser);

async function cleanup() {
  // Each process is let go of once it has exited, so its files can be removed, or after a
  // while if it will not.
  const exited = (p) => p.exitCode !== null || p.signalCode !== null ? Promise.resolve()
    : Promise.race([new Promise((done) => p.once("exit", done)), sleep(2000)]);
  for (const p of procs) { try { p.kill(); } catch {} }
  server.close();
  await Promise.all(procs.map(exited));
  for (const dir of [profile, saved, music, radioHome, keeperHome]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch {}
  }
}

// What the pages logged as an error, the frames that run in a process of their own, and
// the files a view saved.
const errors = [];
let dialogs = 0;   // how many confirm()s were asked
const logged = new Set();
const frames = new Map(); // tab session → sessions of its out-of-process frames
const owners = new Map(); // frame session → its tab's session, kept after it detaches
const thrown = []; // { tab: session, error }: what a page or view threw
const downloads = new Map(); // download id → { name, done }
listeners.push((m) => {
  if (m.method === "Browser.downloadWillBegin") downloads.set(m.params.guid, { name: m.params.suggestedFilename, done: false });
  if (m.method === "Browser.downloadProgress" && m.params.state === "completed" && downloads.has(m.params.guid)) downloads.get(m.params.guid).done = true;
  if (m.method === "Target.attachedToTarget" && m.params.targetInfo.type === "iframe") {
    frames.set(m.sessionId, [...(frames.get(m.sessionId) ?? []), m.params.sessionId]);
    owners.set(m.params.sessionId, m.sessionId);
    // What a view logs as an error counts as its page's.
    for (const domain of ["Runtime", "Log"]) void send(`${domain}.enable`, {}, m.params.sessionId).catch(() => {});
  }
  if (m.method === "Target.detachedFromTarget") {
    for (const [tab, list] of frames) frames.set(tab, list.filter((s) => s !== m.params.sessionId));
  }
  // A confirm() is answered yes: removing an app asks.
  if (m.method === "Page.javascriptDialogOpening") {
    dialogs++;
    void send("Page.handleJavaScriptDialog", { accept: true }, m.sessionId).catch(() => {});
  }
  if (m.method === "Runtime.exceptionThrown") {
    const error = m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text;
    errors.push(error);
    thrown.push({ tab: owners.get(m.sessionId) ?? m.sessionId, error });
  }
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  // A frame attached again (an app started afresh) replays what was logged before: an entry is
  // counted once, by when it was logged.
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && !logged.has(`${m.params.entry.timestamp} ${m.params.entry.text}`)) {
    logged.add(`${m.params.entry.timestamp} ${m.params.entry.text}`);
    errors.push(m.params.entry.text);
  }
});

async function evaluate(sessionId, expression, contextId, userGesture = false) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture, ...(contextId ? { contextId } : {}) }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

/** Open the shell in a new tab. A browser is one node, so each tab is a browser of its own (a
 *  context, which keeps its storage apart), unless `beside` names a tab whose browser it
 *  opens in. */
async function openTab(name, beside = null) {
  const browserContextId = beside ? beside.context : (await send("Target.createBrowserContext", {})).browserContextId;
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  for (const domain of ["Page", "Runtime", "Log", "DOM"]) await send(`${domain}.enable`, {}, sessionId);
  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
  await send("Page.navigate", { url: `${origin}/shell.html` }, sessionId);
  return { name, sid: sessionId, context: browserContextId };
}

/** Evaluate in the shell's own page. */
const page = (tab, expression) => evaluate(tab.sid, expression);

/** Evaluate in one of the tab's app views, the sandboxed iframes of its installed apps: the
 *  one whose page has this title, or with null the last one, for a tab with one app. A view
 *  is another origin, so the page cannot be asked: the frame is reached as its own target
 *  when the browser gave it a process, and otherwise through an isolated world in it, which
 *  shares its DOM, so a click or a form submit there reaches the app's own listeners. */
async function viewTitled(tab, title, expression, gesture = false) {
  const isIt = title === null ? "true" : `document.title === ${JSON.stringify(title)}`;
  for (const sid of [...(frames.get(tab.sid) ?? [])].reverse()) {
    if (await evaluate(sid, isIt).catch(() => false)) return evaluate(sid, expression, undefined, gesture);
  }
  const kids = (await send("Page.getFrameTree", {}, tab.sid)).frameTree.childFrames ?? [];
  for (const kid of kids.reverse()) {
    const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: kid.frame.id, worldName: "e2e" }, tab.sid);
    if (await evaluate(tab.sid, isIt, executionContextId)) return evaluate(tab.sid, expression, executionContextId, gesture);
  }
  throw new Error(title === null ? "no app view" : `no ${title} view`);
}
/** Evaluate in the tab's one app view. */
const view = (tab, expression) => viewTitled(tab, null, expression);

// ── the steps ─────────────────────────────────────────────────────────────────

const ok = (what) => console.log(`  OK   ${what}`);
class Failed extends Error {}
function check(cond, what) {
  if (!cond) throw new Failed(what);
  ok(what);
}
/** Wait until `fn` answers true, since everything here is a page reacting to a network. An
 *  answer that never comes, as from a call into a page that is going away, counts as a no
 *  after a while, so the wait still times out rather than hanging the run. */
async function waitFor(what, fn, ms = 20000) {
  for (const start = Date.now(); ; await sleep(150)) {
    try { if (await Promise.race([fn(), sleep(10000).then(() => false)])) { ok(what); return; } } catch {}
    if (Date.now() - start > ms) throw new Failed(`${what} (timed out)`);
  }
}

const text = (id) => `document.getElementById(${JSON.stringify(id)}).textContent`;
const click = (id) => `document.getElementById(${JSON.stringify(id)}).click()`;
const clickButton = (list, label) =>
  `[...document.querySelectorAll('#${list} button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`;

/** Pick a bundle in the Apps tab's file field, which is what dropping it does: one of
 *  bundle/'s by its name, or any file by its path. */
async function drop(tab, file) {
  const { root: doc } = await send("DOM.getDocument", {}, tab.sid);
  const { nodeId } = await send("DOM.querySelector", { nodeId: doc.nodeId, selector: "#app-file" }, tab.sid);
  await send("DOM.setFileInputFiles", { files: [isAbsolute(file) ? file : join(root, "bundle", file)], nodeId }, tab.sid);
}
const appShown = (tab) => page(tab, text("app-status"));
/** The view in front in the App tab. */
const inFront = (tab) => page(tab, "document.querySelector('.app-frame:not(.hidden)')?.title");
const frameCount = (tab) => page(tab, "document.querySelectorAll('iframe.app-frame').length");
const peerPill = (tab) => page(tab, text("peer-pill-text"));
/** The browser's own key, kept on the device. */
const keyOf = (tab) => page(tab, "localStorage.getItem('shell.identity').slice(64)");
/** What the page in `tab` keeps under `name` (shell.js `kept`), read from the browser's
 *  store, or null: its blocks under [path, n] (seedkernel fs-idb.ts). */
const keptOf = (tab, name) => page(tab, `new Promise((done, fail) => {
  const open = indexedDB.open("seedshell");
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const path = "page/${name}";
    const get = open.result.transaction("blocks").objectStore("blocks")
      .getAll(IDBKeyRange.bound([path, 0], [path, Infinity]));
    get.onsuccess = () => {
      open.result.close();
      const text = get.result.map((c) => new TextDecoder().decode(c)).join("");
      done(get.result.length ? text : null);
    };
    get.onerror = () => fail(get.error);
  };
})`);
const contactsOf = async (tab) => (await keptOf(tab, "shell.contacts")) ?? "";
/** Clear what the app `name` keeps in `tab`'s browser, from the Network tab's *Kept in this
 *  browser*, which starts it afresh from its bundle. */
async function clearKept(tab, name) {
  const row = `[...document.querySelectorAll("#store-list li")]
    .find((li) => li.querySelector(".app-row-name").textContent === ${JSON.stringify(name)})`;
  await page(tab, click("tab-relay"));
  await waitFor(`${tab.name}: the Network tab says what ${name} keeps`, async () =>
    /keeps \d/.test(await page(tab, `${row}?.textContent ?? ""`)));
  await page(tab, `${row}.querySelector("button").click()`);
  await page(tab, click("tab-app"));
}
/** Write a message in chat's view and send it. */
const say = (tab, message) => view(tab, `document.getElementById('msg').value = ${JSON.stringify(message)}; document.getElementById('form').requestSubmit()`);
const logOf = (tab) => view(tab, text("log"));
/** Chat's conversation list names the room once its view has heard the context. */
const roomsInView = (tab) => view(tab, text("room-list"));

/** Evaluate in the tab's jam view, which stands beside its chat view. */
const jam = (tab, expression) => viewTitled(tab, "Jam", expression);
const jamSay = (tab, message) => jam(tab, `document.getElementById('msg').value = ${JSON.stringify(message)}; document.getElementById('form').requestSubmit()`);
/** The titles in jam's playlist, in order. */
const jamList = (tab) => jam(tab, "[...document.querySelectorAll('#list .t-title')].map((e) => e.textContent).join(' | ')");
/** What jam's playlist says of there being nobody to play to, or nothing if it says none. */
const jamAlone = (tab) => jam(tab, "(() => { const note = document.getElementById('alone'); return note.hidden ? '' : note.textContent; })()");
/** Where the tab's own audio is in its track, in seconds, or -1 while it makes no sound. */
const jamAudio = (tab) => jam(tab, "Number(document.getElementById('player').dataset.at ?? -1)");
/** Click a button on a track's row in jam's playlist, by the track's title. */
const jamTrack = (tab, title, label) => jam(tab, `[...document.querySelectorAll('#list .track')].find((li) => li.querySelector('.t-title').textContent === ${JSON.stringify(title)})
  .querySelector(${JSON.stringify(`button[title^="${label}"]`)}).click()`);
/** Whether a track's row in jam's playlist can be started, by the track's title. */
const jamPlayable = (tab, title) => jam(tab, `![...document.querySelectorAll('#list .track')].find((li) => li.querySelector('.t-title').textContent === ${JSON.stringify(title)})
  .querySelector("button.start").disabled`);
/** A FLAC file of a tone `seconds` long, as bytes: 16-bit mono at 44.1 or 96 kHz, every
 *  subframe VERBATIM, which is the samples as they are and so needs no compressor to
 *  write. Run in the view, not here: it is passed over as its own source, so it leans on
 *  nothing outside itself.
 *
 *  Inside the audio of each frame it plants the header of the frame that follows, checksum
 *  and all. A FLAC frame does not say how long it is, so jam finds where one ends by the
 *  next one's header, and only the frame's own CRC-16 tells these from the real thing: a
 *  file cut at one would not decode to the samples its list says. */
function makeFlac(seconds, rate = 44100) {
  const block = 4096, total = Math.round(seconds * rate);
  const crc8 = (bytes) => {
    let crc = 0;
    for (const x of bytes) {
      crc ^= x;
      for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
    return crc;
  };
  const crc16 = (bytes, n) => {
    let crc = 0;
    for (let j = 0; j < n; j++) {
      crc ^= bytes[j] << 8;
      for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc;
  };
  // [sync][block size, rate][mono, 16 bits][frame number, as UTF-8][block size - 1, if not 4096][CRC-8]
  const headerOf = (num, count) => {
    const h = [0xff, 0xf8, ((count === block ? 12 : 7) << 4) | (rate === 96000 ? 11 : 9), 4 << 1, ...(num < 0x80 ? [num] : [0xc0 | (num >> 6), 0x80 | (num & 63)])];
    if (count !== block) h.push((count - 1) >> 8, (count - 1) & 255);
    h.push(crc8(h));
    return h;
  };
  const pcm = new Int16Array(total);
  for (let n = 0; n < total; n++) pcm[n] = Math.round(Math.sin((n * 2 * Math.PI * 440) / rate) * 6000);
  const frames = [];
  for (let n = 0, num = 0; n < total; n += block, num++) {
    const count = Math.min(block, total - n);
    if (count === block && n + block < total) {
      const decoy = headerOf(num + 1, Math.min(block, total - n - block));
      for (let k = 0; k + 1 < decoy.length; k += 2) pcm[n + 300 + k / 2] = (((decoy[k] << 8) | decoy[k + 1]) << 16) >> 16;
    }
    const head = headerOf(num, count);
    const frame = new Uint8Array(head.length + 1 + count * 2 + 2);
    frame.set(head);
    let o = head.length;
    frame[o++] = 0x02;   // one VERBATIM subframe
    for (let i = 0; i < count; i++) {
      frame[o++] = (pcm[n + i] >> 8) & 255;
      frame[o++] = pcm[n + i] & 255;
    }
    const crc = crc16(frame, o);
    frame[o++] = crc >> 8;
    frame[o++] = crc & 255;
    frames.push(frame);
  }
  // "fLaC", then STREAMINFO as the only metadata block
  const out = new Uint8Array(42 + frames.reduce((size, f) => size + f.length, 0));
  out.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34, block >> 8, block & 255, block >> 8, block & 255]);
  out.set([rate >> 12, (rate >> 4) & 255, (rate & 15) << 4, 15 << 4, (total >>> 24) & 255, (total >>> 16) & 255, (total >>> 8) & 255, total & 255], 18);
  let at = 42;
  for (const frame of frames) {
    out.set(frame, at);
    at += frame.length;
  }
  return out;
}

/** Give jam's file field a file, as picking one would. `bytes` is an expression for what
 *  the file holds, evaluated in the view. */
const jamPick = (tab, name, bytes) => jam(tab, `(() => {
  const picked = new DataTransfer();
  picked.items.add(new File([${bytes}], ${JSON.stringify(name)}));
  const field = document.getElementById("file");
  field.files = picked.files;
  field.dispatchEvent(new Event("change"));
})()`);
/** Give it a FLAC file of this many seconds: at a megabyte for twelve, several of the pieces
 *  jam cuts a file into. */
const jamAddFlac = (tab, name, seconds, rate = 44100) => jamPick(tab, name, `(${makeFlac})(${seconds}, ${rate})`);
/** Hold a tab's jam to sending audio at `rate` bytes a second, as a thin uplink would, or
 *  with 0 let it go again. This is the one place the test reaches inside a view, because
 *  nothing outside one can make a peer slow: it puts in place of the view's `app.tell`
 *  (assembly/view-lib/app.js) one that sends each block only when those before it have had
 *  their time on the wire. */
const jamUplink = (tab, rate) => jam(tab, `(() => {
  const script = document.createElement("script");
  script.textContent = ${JSON.stringify(`(() => {
    if (typeof app?.tell !== "function" || typeof hears?.block !== "function") throw new Error("jam's view has no tell to hold back");
    const send = window.tellAtFullSpeed ??= app.tell;
    let line = Promise.resolve();
    app.tell = ${rate} === 0 ? send : (room, to, msg) => {
      if (!msg.block) return send(room, to, msg);
      line = line.then(() => new Promise((sent) => setTimeout(sent, (msg.block.length / ${rate}) * 1000))).then(() => send(room, to, msg));
    };
    document.documentElement.dataset.uplink = "${rate}";
  })();`)};
  document.body.appendChild(script);
  return document.documentElement.dataset.uplink;
})()`);
/** Run script in one of the tab's views as the view's own script: a script element put into
 *  its page, which runs in the page's world whichever one `viewTitled` reached it in. What
 *  it finds it leaves on the page for `viewTitled` to read. */
const runInView = (tab, title, source, gesture = false) => viewTitled(tab, title, `(() => {
  const script = document.createElement("script");
  script.textContent = ${JSON.stringify(source)};
  document.body.appendChild(script);
})()`, gesture);
/** What a view would do to reach a server, each way tried and what came of it left in
 *  `data-reach`. At `post`, a server of another origin: a request, a socket, a peer
 *  connection, what makes a browser connect ahead of a request (a hint, a prerender and a
 *  frame the policy refuses), and a frame of its own with a script in it, which would be a
 *  realm the shell's prelude never ran in. At the page's own server, which the page's policy has to
 *  let the page load script from: a script that names a file there, made by one already
 *  running, in the page and in a worker. And first what a view is given, which the policies
 *  are not to refuse it: a font and a sound it carries as `data:`. */
const reachFor = (post) => `(async () => {
  const out = { rtc: typeof RTCPeerConnection };
  const refused = [];
  const note = (e) => refused.push(e.effectiveDirective);
  document.addEventListener("securitypolicyviolation", note);
  await new FontFace("carried", "url(data:font/woff2;base64,AAAA)").load().catch(() => {});
  await new Promise((done) => {
    const sound = new Audio("data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=");
    sound.onloadedmetadata = sound.onerror = done;
    setTimeout(done, 1500);
  });
  await new Promise((done) => setTimeout(done, 200));
  document.removeEventListener("securitypolicyviolation", note);
  out.carried = refused.join(" ") || "allowed";
  const home = "${origin}/shell.js?${FROM_A_VIEW}";
  out.script = await new Promise((done) => {
    const script = document.createElement("script");
    script.src = home + "=script";
    script.onload = () => done("loaded");
    script.onerror = () => done("refused");
    document.head.appendChild(script);
  });
  await import(home + "=import").catch(() => {});
  out.worker = await new Promise((done) => {
    const worker = new Worker(URL.createObjectURL(new Blob(
      ["try { importScripts(" + JSON.stringify(home + "=worker") + "); } catch {} postMessage('ran');"])));
    worker.onmessage = () => done("ran");
    worker.onerror = () => done("refused");
  });
  out.request = await fetch("http://127.0.0.1:${post}/", { mode: "no-cors" }).then(() => "sent", () => "refused");
  out.socket = await new Promise((done) => {
    let ws;
    try { ws = new WebSocket("ws://127.0.0.1:${post}/"); } catch { done("refused"); return; }
    ws.onopen = () => done("open");
    ws.onerror = () => done("refused");
  });
  for (const rel of ["preconnect", "prerender"]) {
    document.head.append(Object.assign(document.createElement("link"),
      { rel, href: "http://127.0.0.1:${post}/" + rel }));
  }
  const there = Object.assign(document.createElement("iframe"),
    { src: "http://127.0.0.1:${post}/frame" });
  document.body.append(there);
  out.frame = await new Promise((done) => {
    addEventListener("message", (e) => { if (e.data === "a frame's script ran") done("ran"); });
    const frame = document.createElement("iframe");
    frame.srcdoc = "<scr" + "ipt>parent.postMessage(\\"a frame's script ran\\", \\"*\\")</scr" + "ipt>";
    document.body.appendChild(frame);
    setTimeout(() => { frame.remove(); there.remove(); done("refused"); }, 1500);
  });
  document.documentElement.dataset.reach = JSON.stringify(out);
})();`;

/** The titles jam's open library shows, in order. */
const jamTitles = (tab) => jam(tab, "[...document.querySelectorAll('#lib-list .t-title')].map((e) => e.textContent).join(' | ')");
/** Type into the library's field, as a person would. */
const jamSearch = (tab, typed) => jam(tab, `(() => {
  const field = document.getElementById("lib-q");
  field.value = ${JSON.stringify(typed)};
  field.dispatchEvent(new Event("input"));
})()`);
/** Click a button on a title's row in jam's library, by the title. */
const jamTitle = (tab, title, label) => jam(tab, `[...document.querySelectorAll('#lib-list .track')].find((li) => li.querySelector('.t-title').textContent === ${JSON.stringify(title)})
  .querySelector(${JSON.stringify(`button[title^="${label}"]`)}).click()`);

/** Click jam's seek bar this far along it. */
const jamSeek = (tab, part) => jam(tab, `(() => {
  const bar = document.getElementById("seek"), box = bar.getBoundingClientRect();
  bar.dispatchEvent(new MouseEvent("click", { clientX: box.left + box.width * ${part}, bubbles: true }));
})()`);

/** Run `body`, the body of an async function, in hello's view as the view's own script, so
 *  it reaches the view's `app`; answer what it returns, or throw what it threw. */
let inHelloCount = 0;
async function inHello(tab, body) {
  const mark = `e2eAsk${++inHelloCount}`;
  await runInView(tab, "Hello", `(async () => {
    let out;
    try { out = { value: await (async () => { ${body} })() }; } catch (e) { out = { error: String(e?.message ?? e) }; }
    document.documentElement.dataset.${mark} = JSON.stringify(out);
  })();`);
  for (const start = Date.now(); Date.now() - start < 10000; await sleep(100)) {
    const got = await viewTitled(tab, "Hello", `document.documentElement.dataset.${mark} ?? null`);
    if (got === null) continue;
    const out = JSON.parse(got);
    if ("error" in out) throw new Error(out.error);
    return out.value;
  }
  throw new Error("hello's view did not answer");
}
/** The node key hello's view was told is this node's, or null before it has been told. A
 *  script put into the page runs as it is put in, so what it leaves is there at once. */
const helloMe = async (tab) => {
  await runInView(tab, "Hello", "document.documentElement.dataset.me = (typeof ctx === 'object' && ctx?.me) || '';");
  return viewTitled(tab, "Hello", "document.documentElement.dataset.me || null");
};
/** Ask, from hello's view, to boot the browser as the node `fill`'s seed gives, a seed of 32
 *  bytes each `fill`, as if clicked unless `clicked` is false. Once told yes the tab
 *  reloads, so nothing comes back. */
const helloBoot = (tab, fill, note, clicked = true) => runInView(tab, "Hello",
  `app.boot(new Uint8Array(32).fill(${fill}), new TextEncoder().encode(${JSON.stringify(note)}));`, clicked);
/** Ask, from hello's view, to open a link, as if clicked unless `clicked` is false. */
const helloOpen = (tab, url, clicked = true) => runInView(tab, "Hello",
  `app.open(${JSON.stringify(url)});`, clicked);
const shellSaid = (tab) => page(tab, "[...document.querySelectorAll('#shell-log div')].map((d) => d.textContent)");
/** Restart the tab by `restart`, and wait until the shell's page is a new one: nothing is
 *  asked of the tab while it goes away, since a call then can go unanswered. */
async function restartTab(tab, what, restart) {
  await page(tab, "window.e2eBefore = true");
  await restart();
  await waitFor(what, async () => (await page(tab, "window.e2eBefore === undefined && document.readyState === 'complete'")), 30000);
}
const hexOf = (string) => Buffer.from(string, "utf8").toString("hex");
/** What the browser keeps of the seed it boots from, on the device. */
const seedKept = (tab) => page(tab, `JSON.parse(localStorage.getItem("shell.seed") ?? "null")`);
/** The boot note hello's view was handed, by way of its guest's `boot` op, as text. */
const helloNote = (tab) => inHello(tab, "return await new Promise((done) => app.onBoot((note) => done(new TextDecoder().decode(note))));");
const diagnosticErrors = (tab) => page(tab, "[...document.querySelectorAll('#shell-log div.err')].map((d) => d.textContent)");

// Persona, circles and forum, by what a person would do in their views.
const persona = (tab, expression, gesture) => viewTitled(tab, "Persona", expression, gesture);
const circles = (tab, expression) => viewTitled(tab, "Circles", expression);
const forum = (tab, expression) => viewTitled(tab, "Forum", expression);
const appRows = (tab) => page(tab, text("app-list"));
/** Switch to an app, from its row on the Apps tab. */
const openApp = (tab, name) => page(tab, `[...document.querySelectorAll("#app-list .app-row")]
  .find((li) => li.querySelector(".app-row-name").textContent === ${JSON.stringify(name)}).querySelector("button.primary").click()`);
const spaceNames = (tab) => forum(tab, "[...document.getElementById('space').options].map((o) => o.textContent).join(' | ')");
const spaceShown = (tab) => forum(tab, "document.getElementById('space').selectedOptions[0]?.textContent");
const pickSpace = (tab, name) => forum(tab, `(() => { const s = document.getElementById('space');
  s.value = [...s.options].find((o) => o.textContent.startsWith(${JSON.stringify(name)})).value; s.dispatchEvent(new Event('change')); })()`);
const threadTitles = (tab) => forum(tab, "[...document.querySelectorAll('#threads .title')].map((e) => e.textContent).join(' | ')");
const startThread = (tab, title, body) => forum(tab, `${click("new")}; document.getElementById('title').value = ${JSON.stringify(title)};
  document.getElementById('text').value = ${JSON.stringify(body)}; document.getElementById('start').requestSubmit()`);
const openThread = (tab, title) => forum(tab, `[...document.querySelectorAll('#threads li.thread')].map((li) => li.querySelector('button.title')).find((b) => b.textContent === ${JSON.stringify(title)}).click()`);
/** The posts' texts, in the order the tree draws them. */
const postsShown = (tab) => forum(tab, "[...document.querySelectorAll('#posts .post > .card > .body')].map((e) => e.textContent).join(' | ')");
/** Who wrote each post, as drawn. */
const authorsShown = (tab) => forum(tab, "[...document.querySelectorAll('#posts .post > .card > .meta .who')].map((e) => e.textContent).join(' | ')");
/** Reply, on two clicks, which is one reply. */
const reply = (tab, body) => forum(tab, `document.getElementById('reply-text').value = ${JSON.stringify(body)};
  for (let i = 0; i < 2; i++) document.getElementById('reply').requestSubmit()`);
const back = (tab) => forum(tab, click("back"));
/** The post whose text is `body`, as an expression. */
const postOf = (body) => `[...document.querySelectorAll('#posts .post')].find((p) => p.querySelector(':scope > .card > .body').textContent === ${JSON.stringify(body)})`;
/** Click a button on the post whose text is `body`, by the button's label. */
const onPost = (tab, body, label) => forum(tab, `${postOf(body)}
  .querySelector(':scope > .card > .actions').querySelectorAll('button').forEach((b) => { if (b.textContent === ${JSON.stringify(label)}) b.click(); })`);
/** Everything `tab`'s browser keeps in the shell's store, as text: every block of every file
 *  (seedkernel fs-idb.ts). */
const everythingKept = (tab) => page(tab, `new Promise((done, fail) => {
  const open = indexedDB.open("seedshell");
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const all = open.result.transaction("blocks").objectStore("blocks").getAll();
    all.onsuccess = () => { open.result.close(); done(all.result.map((v) => new TextDecoder().decode(v)).join("")); };
    all.onerror = () => fail(all.error);
  };
})`);
/** What a page or a view of these tabs threw. */
const threwIn = (...tabs) => thrown.filter((t) => tabs.some((tab) => tab.sid === t.tab));

/** seedkernel's command line, with `stdin`: the process, what it says in `said`. */
function seedkernel(args, stdin = "") {
  const loader = join(root, "node_modules/seedkernel-wasm/build/host/loader-node.js");
  const started = spawn(process.execPath, [loader, "--dir", join(keeperHome, "data"), ...args]);
  started.said = "";
  for (const out of [started.stdout, started.stderr]) out.on("data", (d) => { started.said += d; });
  started.stdin.end(stdin);
  return started;
}
/** Start the keeper, as docs/SOCIAL.md has it: its key and its contact secret. */
async function startKeeper() {
  const { SHELL_AUTHOR_HEX } = await import("../browser/shell-bundle.js");
  const file = (name, json) => {
    writeFileSync(join(keeperHome, name), JSON.stringify(json));
    return join(keeperHome, name);
  };
  const skb = (app) => join(root, "bundle", `${app}.skb`);
  const started = seedkernel(["--relay", relayUrl, "--key", join(keeperHome, "keeper.key"),
    "--policy", file("policy.json", { authors: [SHELL_AUTHOR_HEX] }),
    "--transport-config", file("transport.json", { linkIdleTimeoutMs: 0, requestTimeoutMs: 4000 }),
    "--bundle", ["persona", "circles", "forum", "keeper"].map(skb).join(), "--op", "start"]);
  procs.push(started);
  for (const out of [started.stdout, started.stderr]) out.on("data", (d) => keeperSaid.push(String(d)));
  await waitFor("the keeper stands", async () => /^serving/m.test(started.said), 30000);
  return { key: /^seedkernel-shell ([0-9a-f]{64})/m.exec(started.said)[1],
    secret: /contact ([0-9a-f]{64})/.exec(started.said)[1] };
}
/** What the keeper's operator does as a user does in the page: a call of `app`'s view. */
async function keeperCall(app, request) {
  const sent = seedkernel(["--op", "ui", "--app", app], JSON.stringify(request));
  await new Promise((done) => sent.on("close", done));
  const answer = JSON.parse(sent.said);
  if (!answer.ok) throw new Error(`the keeper's ${app}: ${answer.error}`);
  return answer;
}

// A whole run takes a few minutes; a browser that hangs must not hang the caller.
setTimeout(() => { console.error("\ne2e: gave up after 10 minutes"); void cleanup().then(() => process.exit(1)); }, 600000).unref();

let A, B, C, D, E;
let failure = null;
try {
  // 1. the shell boots in two tabs: two nodes
  A = await openTab("A");
  B = await openTab("B");
  for (const tab of [A, B]) {
    await waitFor(`${tab.name}: the shell boots`, async () => /^id [0-9a-f]{8}$/.test(await page(tab, text("identity-pill"))));
  }
  const [keyA, keyB] = [await keyOf(A), await keyOf(B)];

  // 2. A installs chat by dropping its bundle; the row says what the bundle serves and
  //    reaches, read off its signed manifest
  await drop(A, "chat.skb");
  await waitFor("A: chat installs from a dropped .skb", async () => (await appShown(A)) === "Chat v3");
  const row = await page(A, text("app-list"));
  check(/serves “chat”/.test(row) && /reaches the network/.test(row) && /bundle [0-9a-f]{12}/.test(row),
    "A: the app's row says what it serves and reaches");

  // 3. join one room on the relay, which takes no app; an app's view hears of the room
  //    from its own guest
  for (const tab of [A, B]) {
    await page(tab, `document.getElementById('relay-url').value = '${relayUrl}'; document.getElementById('relay-room').value = 'e2e'; ${click("join-room")}`);
  }
  for (const tab of [A, B]) await waitFor(`${tab.name}: linked to the other tab`, async () => /^1 peer/.test(await peerPill(tab)));
  await waitFor("A: chat's view hears of the room", async () => (await roomsInView(A)).includes("e2e"));

  // 4. a nick is a names app's, not the shell's: with none installed, the shell names A by
  //    the start of its key, and has no nick of its own to set
  await waitFor("B: the shell names A by its key", async () => (await page(B, text("room-list"))).includes(keyA.slice(0, 8)));
  check((await page(A, "document.getElementById('nick') === null")) === true, "A: the shell has no nick of its own to set");

  // 5. A offers chat through the offers app; B's row for it shows what Install grants,
  //    and installing it is how B comes by the app
  await page(A, clickButton("app-list", "Offer to peers"));
  await waitFor("B: the offer arrives", async () => (await page(B, "document.querySelectorAll('#offer-list .offer-row').length")) === 1);
  const offer = await page(B, text("offer-list"));
  check(/serves “chat”/.test(offer) && /reaches the network/.test(offer) && offer.includes(keyA.slice(0, 8)),
    "B: the offer's row says what it serves and reaches, and who it is from");
  await page(B, clickButton("offer-list", "Install"));
  await waitFor("B: chat installs from the offer", async () => (await appShown(B)) === "Chat v3");
  await waitFor("B: chat's view hears of the room", async () => (await roomsInView(B)).includes("e2e"));

  // 6. a room message, drawn at the far end under A's key, since no app names it, and
  //    echoed at the near one
  await waitFor("A: chat's view says who this node is", async () => (await view(A, text("me"))) === keyA.slice(0, 8));
  await say(A, "hello from A");
  await waitFor("B: chat draws A's room message under its key", async () => (await logOf(B)).includes(`${keyA.slice(0, 8)}:hello from A`));
  await waitFor("A: chat draws its own echo", async () => (await logOf(A)).includes("hello from A"));

  // 7. a bundle dropped over an app already installed replaces it in place, which is how
  //    an app is upgraded: a new guest, module and view under the same label, in the one
  //    frame, and the same shell
  await drop(A, "chat.skb");
  await waitFor("A: the dropped bundle replaces chat in place, and its view starts afresh", async () =>
    (await frameCount(A)) === 1 && !(await logOf(A)).includes("hello from A") && (await roomsInView(A)).includes("e2e"));
  await say(A, "and from its replacement");
  await waitFor("B: chat draws a room message from the app that replaced it", async () => (await logOf(B)).includes("and from its replacement"));

  // 8. a direct message, which makes its addressee a contact: the view asks the shell,
  //    and the shell tells the other end. A met B in a room and holds no secret of B's, so
  //    B is only told: A is not its contact, and gets nothing of B's, till B adds A too
  await view(A, "document.querySelector('#direct-list button').click()");
  await say(A, "psst, just you");
  await waitFor("B: chat draws A's direct message", async () => (await logOf(B)).includes("psst, just you"));
  await waitFor("A: B is a contact, as the view asked", async () => (await contactsOf(A)).includes(keyB));
  await waitFor("B: the Network tab says A added it", async () =>
    /added you as a peer/.test(await page(B, text("added-list"))));
  const ownSecret = (tab) => page(tab, "document.getElementById('contact-secret').value");
  const heldFor = async (tab, key) => JSON.parse(await contactsOf(tab))[key];
  check(!(await contactsOf(B)).includes(keyA) && !(await heldFor(A, keyB)),
    "B: an add from a room-mate does not make A its contact, nor give A its contact secret");
  // Each is gated by its key's own secret. Once B adds A back, by the button beside what said
  // A added it, each holds the other's, told over the link, so either can redial the other
  // once they share no room.
  await page(B, clickButton("added-list", "Add back"));
  await waitFor("B: lists A as its peer once it adds it back, and the notice goes", async () =>
    (await contactsOf(B)).includes(keyA) &&
    (await page(B, "document.getElementById('added-list').hidden")));
  await waitFor("A and B: each holds the other's contact secret", async () =>
    /^[0-9a-f]{64}$/.test(await ownSecret(A)) && (await heldFor(A, keyB)) === (await ownSecret(B)) &&
    (await heldFor(B, keyA)) === (await ownSecret(A)));

  // 9. a bundle reaching for what the shell grants no app (the transport's sockets, `link`)
  //     is refused, saying why, and changes nothing
  const notAnApp = join(profile, "transport.skb");
  writeFileSync(notAnApp, transportBundleBytes());
  await drop(A, notAnApp);
  await waitFor("A: a bundle reaching for sockets is refused, saying why", async () => /reaches "link", which this shell grants no app/.test(await page(A, text("apps-notice"))));
  check((await appShown(A)) === "Chat v3", "A: the refused bundle changed nothing");
  await page(A, click("tab-app"));

  // 10. a call is the shell's, with the conversation the app's view said is open: its
  //     signals ride the pages' channel, and the media a connection of the page's own. The
  //     peer called is only told so, and gets nothing of the call until it accepts. Each
  //     end enters with its microphone and camera on, asked for together; a mute silences
  //     the microphone, and the camera is let go of when turned off and asked for again
  //     when turned back on. A call hung up on, or turned down, rings no more
  await page(A, `(() => {
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.asked = [];
    navigator.mediaDevices.getUserMedia = (what) => { window.asked.push(Object.keys(what).join("+")); return ask(what); };
  })()`);
  const asked = () => page(A, "window.asked.join(' ')");
  const tileOf = (sel) => `(() => {
    const t = document.querySelector('#video-tiles .tile${sel}');
    return !t ? "none" : t.classList.contains("no-video") ? "label" : t.querySelector("video").videoWidth > 0 ? "video" : "blank";
  })()`;
  const mic = "(([t]) => t.readyState + (t.enabled ? ' on' : ' off'))(document.querySelector('#tile-local video').srcObject.getAudioTracks())";
  // What the bar says with no call on: who one started now would ring.
  const idle = /^a call rings \S/;
  const rings = await page(A, text("call-status"));
  check(idle.test(rings), `A: the call bar says who a call would ring (${JSON.stringify(rings)})`);
  await page(A, click("call-start"));
  await waitFor("A: a call starts", async () => /in call/.test(await page(A, text("call-status"))));
  await waitFor("B: is told A is calling, and offered the call", async () =>
    (await page(B, text("call-status"))) === `${keyA.slice(0, 8)} is calling` && (await page(B, text("call-start"))) === "Accept call");
  await waitFor("A: its own tile shows its camera", async () => (await page(A, tileOf(".local"))) === "video");
  check((await asked()) === "audio+video", "A: asked for its microphone and camera together");
  check((await page(A, text("call-mute"))) === "Mute" && (await page(A, text("call-cam"))) === "Stop video", "A: and offers to turn each off");
  await sleep(1500);
  check((await page(B, tileOf(""))) === "none" && (await page(A, text("call-status"))) === "in call (waiting for peers)",
    "B: gets nothing of a call it has not accepted, and A nobody in it");
  await page(B, click("call-start"));
  await waitFor("B: accepts, and is in the call with A", async () =>
    (await page(B, text("call-status"))) === "in call · 1 peer" && (await page(A, text("call-status"))) === "in call · 1 peer");
  await waitFor("B: sees A's camera once it has accepted", async () => (await page(B, tileOf(":not(.local)"))) === "video", 30000);
  await waitFor("A: and A sees B's", async () => (await page(A, tileOf(":not(.local)"))) === "video", 30000);
  await page(A, click("call-mute"));
  check((await page(A, mic)) === "live off" && (await page(A, text("call-mute"))) === "Unmute", "A: a mute silences its microphone");
  await page(A, click("call-mute"));
  check((await page(A, mic)) === "live on" && (await page(A, text("call-mute"))) === "Mute", "A: and an unmute brings it back");
  await page(A, click("call-cam"));
  await waitFor("B: A's tile is its label once A stops its video", async () => (await page(B, tileOf(":not(.local)"))) === "label");
  check((await page(A, tileOf(".local"))) === "label" && (await page(A, text("call-cam"))) === "Start video", "A: and so is its own");
  await page(A, click("call-cam"));
  await waitFor("B: and sees A's camera again when it is back on", async () => (await page(B, tileOf(":not(.local)"))) === "video", 30000);
  check((await asked()) === "audio+video video", "A: asked for the camera alone, and nothing else since the call started");
  await page(A, click("call-end"));
  await waitFor("B: A is gone from the call when it hangs up", async () =>
    (await page(B, tileOf(":not(.local)"))) === "none" && (await page(B, text("call-status"))) === "in call (waiting for peers)");
  check(idle.test(await page(A, text("call-status"))) && (await page(A, text("call-start"))) === "Start call",
    "A: the call it hung up on does not ring, with B still in it");
  await page(B, click("call-end"));
  await waitFor("B: the call ends", async () => idle.test(await page(B, text("call-status"))));
  await page(B, click("call-start"));
  await waitFor("A: is told B is calling", async () =>
    /is calling/.test(await page(A, text("call-status"))) && (await page(A, text("call-start"))) === "Accept call");
  await page(A, click("call-decline"));
  check(idle.test(await page(A, text("call-status"))) && (await page(A, text("call-start"))) === "Start call", "A: a call turned down rings no more");
  await sleep(1500);
  check((await page(A, tileOf(""))) === "none" && (await page(B, text("call-status"))) === "in call (waiting for peers)",
    "A: and gets nothing of it");
  await page(B, click("call-end"));
  await waitFor("B: the call ends", async () => idle.test(await page(B, text("call-status"))));

  // 11. removing an app takes its view with it, and it installs again
  await page(B, clickButton("app-list", "Remove"));
  await waitFor("B: the app is removed, and its view", async () => (await appShown(B)) === "no app loaded" && (await frameCount(B)) === 0);
  await drop(B, "chat.skb");
  await waitFor("B: and installs again", async () => (await appShown(B)) === "Chat v3");
  await waitFor("B: the new view hears of the room", async () => (await roomsInView(B)).includes("e2e"));

  check(errors.length === 0, "neither page has logged an error or thrown");

  // 12. a reload: the app set, the app shown and the rooms all come back, and
  //     the two nodes link again
  await send("Page.reload", {}, A.sid);
  await waitFor("A: chat is back after a reload, and shown", async () => (await appShown(A)) === "Chat v3");
  await waitFor("A: links to B again", async () => /^1 peer/.test(await peerPill(A)));
  await waitFor("A: the restored view hears of the room", async () => (await roomsInView(A)).includes("e2e"));
  await say(B, "welcome back");
  await waitFor("A: draws B's message", async () => (await logOf(A)).includes("welcome back"));
  // B's links to the tab that went away close, which its transport reports as an error line
  // (and its last dial of the old tab fails). Anything else is a real one.
  const expected = /^\[transport\] link \d+ .*down: |^WebSocket connection to .*splice=/;
  check(errors.every((e) => expected.test(e)), "a reload logs nothing but the old tab's links going down");

  // 12b. hello, the least an app is: an app.json and a page, whose guest the builder gave it.
  //      It installs beside chat, says what is typed to the room under the name its view
  //      read out of the context, here A's key, and is removed again
  const hello = (tab, expression) => viewTitled(tab, "Hello", expression);
  for (const tab of [A, B]) {
    await drop(tab, "hello.skb");
    await waitFor(`${tab.name}: hello installs beside chat`, async () => (await appShown(tab)) === "hello" && (await frameCount(tab)) === 2);
    await waitFor(`${tab.name}: hello's view hears of the room`, async () =>
      (await hello(tab, "document.getElementById('msg').placeholder")) === "Say something to #e2e");
  }
  await hello(A, "document.getElementById('msg').value = 'hello from A'; document.getElementById('form').requestSubmit()");
  await waitFor("B: hello shows what A cast to the room, under A's key", async () =>
    (await hello(B, text("log"))).includes(`#e2e ${keyA.slice(0, 8)}: hello from A`));
  for (const tab of [A, B]) {
    await page(tab, `[...document.querySelector('#app-list').children].find((li) => li.textContent.includes('serves “hello”'))
      .querySelectorAll('button').forEach((b) => { if (b.textContent === 'Remove') b.click(); })`);
    await waitFor(`${tab.name}: hello is removed, and chat stays`, async () => (await frameCount(tab)) === 1);
  }

  // 13. jam installs beside chat: another label and another protocol, so both stand, each
  //     with a view of its own, in the shell that until now hosted only chat
  for (const tab of [A, B]) {
    await drop(tab, "jam.skb");
    await waitFor(`${tab.name}: jam installs beside chat`, async () => (await appShown(tab)) === "Jam v2" && (await frameCount(tab)) === 2);
    await page(tab, click("tab-app"));
  }
  const jamRow = await page(A, text("app-list"));
  check(/serves “jam”/.test(jamRow) && /serves “chat”/.test(jamRow), "A: the Apps tab lists both apps, each with its own claim");
  for (const tab of [A, B]) {
    await waitFor(`${tab.name}: jam's view hears of the room and who is in it`, async () =>
      (await jam(tab, "document.getElementById('room').selectedOptions[0]?.textContent")) === "# e2e" && (await jam(tab, text("here"))) === "2 here");
  }

  // 14. a message, and emoji on it: one chip an emoji, counting who put it there
  await jamSay(A, "shall we jam?");
  await waitFor("B: jam draws A's message under its key", async () => new RegExp(`${keyA.slice(0, 8)}.*shall we jam\\?`).test(await jam(B, text("logs"))));
  const chip = "document.querySelector('.msg .chip')?.textContent";
  await jam(B, "document.querySelector('.msg .react').click(); document.querySelector('#picker button').click()");
  await waitFor("A: B's reaction is on A's message", async () => (await jam(A, chip)) === "👍1");
  await jam(A, "document.querySelector('.msg .chip').click()");
  await waitFor("B: the same emoji from A is counted on the one chip", async () => (await jam(B, chip)) === "👍2");
  await jam(B, "document.querySelector('.msg .chip').click()");
  await waitFor("A: B takes its own off, and A's stays", async () => (await jam(A, chip)) === "👍1"
    && (await jam(A, "document.querySelector('.msg .chip').classList.contains('mine')")));

  // 15. A adds two tracks, FLAC files, and is refused one that is neither FLAC nor Ogg
  //     Vorbis. A file is cut into pieces and not changed: its audio stays with A, and what
  //     the room gets is the list
  await jamPick(A, "notes.wav", `new TextEncoder().encode("RIFF____WAVEfmt ")`);
  await waitFor("A: a file that is not FLAC or Ogg Vorbis is refused, saying so", async () =>
    /notes\.wav was not added: only FLAC and Ogg Vorbis files can be added/.test(await jam(A, text("toasts"))));
  await jamAddFlac(A, "first.flac", 12);
  await jamAddFlac(A, "second.flac", 4);
  await waitFor("A: both tracks are in its list", async () => (await jamList(A)) === "first | second");
  await waitFor("B: the list reaches B, and the chat says who added what", async () => (await jamList(B)) === "first | second"
    && (await jam(B, text("logs"))).includes(`${keyA.slice(0, 8)} added second`));
  check((await jam(B, text("list-count"))) === "2 tracks · 0:16", "B: each track's length came with it, counted off its frames");

  //     a track is a file to keep, too. B was given none of the second and is not
  //     listening: it fetches every piece from A, and saves them end to end behind the head
  await send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: saved, eventsEnabled: true, browserContextId: B.context });
  await jamTrack(B, "second", "Download");
  await waitFor("B: downloads a track it was never given the file of", async () => [...downloads.values()].some((d) => d.done));
  const [savedAs, download] = [...downloads].find(([, d]) => d.done);
  check(download.name === "second.flac" && Buffer.from(makeFlac(4)).equals(readFileSync(join(saved, savedAs))),
    "B: the file is named for the track, and is the one A added, byte for byte");

  // 16. B starts the first track for the room. B asks A for its pieces, each checked against
  //     its name by B's own guest, and sounds them as they come; A is told what is on, and
  //     hears it once it tunes in, at the place the room has reached
  await jamTrack(B, "first", "Play");
  await waitFor("B: plays a track it was never given the file of", async () => (await jamAudio(B)) > 0.2);
  await waitFor("A: is told what the room is playing, and by whom", async () => (await jam(A, text("np-title"))) === "first"
    && /^started by [0-9a-f]{8}$/.test(await jam(A, text("np-sub"))));
  check((await jamAudio(A)) === -1 && (await jam(A, "document.getElementById('listen').classList.contains('nudge')")),
    "A: hears nothing until it tunes in, and is nudged to");
  await jam(A, click("listen"));
  await waitFor("A: tunes in, and plays", async () => (await jamAudio(A)) > 0.2);
  const [atA, atB] = [await jamAudio(A), await jamAudio(B)];
  check(Math.abs(atA - atB) < 1.5, `the two tabs are at the same place in the track (${atA.toFixed(2)}s and ${atB.toFixed(2)}s)`);

  // 17. where the room is in a track is the room's too. A moves it halfway through, and each
  //     tab picks up from the piece that place falls in, without the ones before it
  await jamSeek(A, 0.5);
  for (const tab of [A, B]) {
    await waitFor(`${tab.name}: sounds from where A moved the room to`, async () => {
      const at = await jamAudio(tab);
      return at >= 6 && at < 9;
    });
  }
  await jam(A, click("play"));
  await waitFor("B: A's pause stops B's audio", async () => (await jamAudio(B)) === -1 && (await jam(B, text("np-sub"))).startsWith(`paused by ${keyA.slice(0, 8)}`));
  await jam(B, click("play"));
  await waitFor("A: B's play starts A's audio again", async () => (await jamAudio(A)) > 0);

  //     and the list moves on by itself when a track ends: B is moved near the end of the
  //     first, and already holds the start of the second
  await jamSeek(B, 0.9);
  for (const tab of [A, B]) {
    await waitFor(`${tab.name}: the room moves on to the second track, and plays it`, async () =>
      (await jam(tab, text("np-title"))) === "second" && (await jamAudio(tab)) > 0.2, 30000);
  }
  for (const tab of [A, B]) {
    await waitFor(`${tab.name}: and stops after the last`, async () => (await jam(tab, text("np-title"))) === "Nothing playing", 30000);
  }

  // 18. a slow peer. A is held to sending 140 KB of audio a second and adds a track that
  //     plays at 192, so nobody can fetch it as fast as it plays, and a node that started
  //     at once would run dry and stall. B does not: it finds out how fast the blocks
  //     come, aims at a place further on that it can play from to the end, says when that
  //     is, and from there sounds without a break
  check((await jamUplink(A, 140 * 1024)) === String(140 * 1024), "A: is held to a slow uplink");
  await jamAddFlac(A, "third.flac", 20, 96000);
  await waitFor("B: the third track is listed", async () => (await jamList(B)) === "first | second | third", 30000);
  await jamTrack(B, "third", "Play");
  const heard = { said: false, from: null, to: null, breaks: 0 };
  for (const began = Date.now(); Date.now() - began < 60000; await sleep(120)) {
    const [title, sub, at, part] = JSON.parse(await jam(B, `JSON.stringify([document.getElementById("np-title").textContent,
      document.getElementById("np-sub").textContent, document.getElementById("player").dataset.at ?? null,
      parseFloat(document.getElementById("seek-fill").style.width) / 100])`));
    if (title !== "third") break;
    if (/^buffering… joins in /.test(sub)) heard.said = true;
    if (at !== null) heard.to = Number(at), heard.from ??= Number(at);
    // silent after it has started, with the room still well inside the track
    else if (heard.from !== null && part * 20 < 19) heard.breaks++;
  }
  check(heard.said, "B: finds its blocks come slower than the track plays, and says when it will join");
  check(heard.from !== null && heard.from > 4 && heard.from < 17, `B: holds off, and joins partway through (at ${heard.from?.toFixed(1)}s of 20)`);
  check(heard.breaks === 0 && heard.to > 19, `B: sounds from there to the end without a break (to ${heard.to?.toFixed(1)}s)`);
  await jamUplink(A, 0);
  await jamTrack(A, "third", "Remove");
  await waitFor("B: the track is gone again", async () => (await jamList(B)) === "first | second");

  // 19. the list is everyone's to reorder and trim
  await jamTrack(B, "second", "Move up");
  await waitFor("A: B's reordering reaches A", async () => (await jamList(A)) === "second | first");
  await jamTrack(A, "first", "Remove");
  await waitFor("B: A's removal reaches B", async () => (await jamList(B)) === "second");

  // 20. A clears what jam keeps in its browser, and so loses the room's state and the files
  //     it added. It gets the chat, the reactions and the list back from B, and the music
  //     too: B fetched the track to play it, so B now serves it
  await clearKept(A, "Jam");
  await waitFor("A: jam starts afresh, and is shown", async () => (await appShown(A)) === "Jam v2" && (await inFront(A)) === "Jam UI");
  await waitFor("A: the room's chat, reactions and list come back from B", async () => (await jamList(A)) === "second"
    && /shall we jam\?/.test(await jam(A, text("logs"))) && (await jam(A, chip)) === "👍1", 30000);
  await jamTrack(A, "second", "Play");
  await waitFor("A: plays a track whose file it no longer has, fetched from B", async () => (await jamAudio(A)) > 0.2, 30000);

  // 21. music is added to a room, for whoever else is in it. B leaves: A is told nobody
  //     else is there, and may still add music for whoever comes; B is told it is in no
  //     room, in place of a button to add music with
  await waitFor("with both in the room, neither says it is alone", async () => (await jamAlone(A)) === "" && (await jamAlone(B)) === "");
  await page(B, clickButton("room-list", "Leave"));
  await waitFor("A: says nobody else is connected, and still offers to add music", async () =>
    /^Nobody else is connected here/.test(await jamAlone(A)) && !(await jam(A, "document.getElementById('add').hidden")));
  await waitFor("B: says it is in no room, in place of offering to add music", async () =>
    /^Not connected to a room/.test(await jamAlone(B)) && (await jam(B, "document.getElementById('add').hidden")));
  check(errors.every((e) => expected.test(e)), "jam logged no error in either tab");

  // 22. a view reaches nothing but its own guest. The sandbox keeps it from the page, and the
  //     policy the shell loads it under keeps it from the network: a server stands here that
  //     nothing else talks to, and each view tries a request, a socket, a peer connection and
  //     a frame of its own to run script in, and what a browser connects for ahead of a
  //     request. Then the page's own server, by a script that
  //     names a file there: the one server the page's policy lets a script come from. What a
  //     view is given it still has: a font and a sound it carries, and a worker. What the
  //     browser refuses it logs as an error, which is why this comes after the checks that
  //     nothing was
  let overheard = 0;
  const post = http.createServer((req, res) => res.writeHead(200, { "content-type": "text/plain" }).end("heard"));
  post.on("connection", () => { overheard++; });
  await new Promise((r) => post.listen(0, "127.0.0.1", r));
  for (const title of ["chat-app v3", "Jam"]) {
    await runInView(A, title, reachFor(post.address().port));
    await waitFor(`A: ${title}'s view has tried every way out`, async () => !!(await viewTitled(A, title, "document.documentElement.dataset.reach")));
    const reach = JSON.parse(await viewTitled(A, title, "document.documentElement.dataset.reach"));
    check(reach.request === "refused" && reach.socket === "refused" && reach.rtc === "undefined" && reach.frame === "refused",
      `A: ${title}'s view is refused a request, a socket, a peer connection and a script in a frame of its own`);
    check(reach.script === "refused", `A: ${title}'s view is refused a script that names a file (${reach.script})`);
    check(reach.carried === "allowed" && reach.worker === "ran",
      `A: ${title}'s view may show a font and a sound it carries, and run a worker (${reach.carried}, worker ${reach.worker})`);
  }
  check(overheard === 0, "and the server it tried to reach heard nothing, not even a connection");
  // Where the page may frame, a view may navigate itself: nowhere on the page's own server.
  await page(A, `new Promise((done) => {
    document.addEventListener("securitypolicyviolation", done, { once: true });
    const frame = document.createElement("iframe");
    frame.src = "/shell.js?${FROM_A_VIEW}=frame";
    frame.onload = done;
    document.body.append(frame);
  }).then(() => document.body.lastChild.remove())`);
  check(strays.length === 0, `nor did the page's own, from a script, an import, a worker or a frame (${strays.join(" ") || "nothing"})`);
  post.close();

  //     nor does a view have this node link to whoever it names: a contact is made of a
  //     peer the node already knows, and a key from nowhere is refused, saying so
  const stranger = "ab".repeat(32);
  await viewTitled(A, "chat-app v3", `window.parent.postMessage({ type: "contact", peer: "${stranger}" }, "*")`);
  await waitFor("A: a view that asks for a contact the node has never met is refused, saying so", async () =>
    /asked to make abababab a contact/.test(await page(A, text("shell-log"))));
  check(!(await contactsOf(A)).includes(stranger) && (await contactsOf(A)).includes(keyB), "A: and its contacts are as they were");

  // 23. A removes B as its peer, and hangs up right behind telling it. B still hears, over
  //     the link A is closing, and neither lists the other any more. Then A adds B again by
  //     B's contact link, which carries B's contact secret, and so reaches B with no room: B
  //     adds A back, since A shows it holds what B gave it. A removes B again, and B hears it.
  const removePeer = (key) => `[...document.querySelectorAll("#peer-list .peer-row")]
    .find((li) => li.querySelector(".peer-row-name").title === "${key}")
    .querySelectorAll("button")[1].click()`;
  await page(A, removePeer(keyB));
  await waitFor("B: is told A removed it, on the link A then closed", async () =>
    /removed you as a peer/.test(await page(B, text("shell-log"))));
  const neither = async () =>
    !(await contactsOf(A)).includes(keyB) && !(await contactsOf(B)).includes(keyA);
  await waitFor("neither lists the other as its peer", neither);
  const linkB = `#pk=${keyB}&s=${await ownSecret(B)}`;
  await page(A, `document.getElementById('add-contact').value = '${linkB}';
    ${click("add-contact-btn")}`);
  await waitFor("B: adds A back, which reached it by B's contact link", async () =>
    (await contactsOf(B)).includes(keyA));
  await waitFor("A and B: each holds the other's contact secret again", async () =>
    (await heldFor(A, keyB)) === (await ownSecret(B)) &&
    (await heldFor(B, keyA)) === (await ownSecret(A)));
  await page(A, removePeer(keyB));
  await waitFor("B: is told A removed it again", async () =>
    ((await page(B, text("shell-log"))).match(/removed you as a peer/g) ?? []).length === 2);
  await waitFor("neither lists the other as its peer again", neither);

  // 24. a peer that has left a room is not called again. B joins A's room and the two link,
  //     each calling the other. B leaves. Then A looks for a peer that is not there, and is
  //     told so by the call it makes: the peer that left is not called with it.
  await page(B, `document.getElementById('relay-room').value = 'e2e'; ${click("join-room")}`);
  await waitFor("the two link again as room-mates", async () =>
    (await peerPill(A)).startsWith("1 peer") && (await peerPill(B)).startsWith("1 peer"));
  await page(B, clickButton("room-list", "Leave"));
  await waitFor("A: the peer that left the room is gone", async () => (await peerPill(A)).startsWith("0 peers"));
  await page(A, `document.getElementById('add-contact').value = '${"cd".repeat(32)}'; ${click("add-contact-btn")}`);
  await waitFor("A: a peer that is not there reads as giving no answer", async () =>
    (await page(A, "document.querySelector('#peer-list .peer-route.silent')?.textContent")) === "no answer");
  await sleep(2000);
  check((await peerPill(A)).startsWith("0 peers"), "A: looking for a peer that is not there does not call the one that left");

  // 25. the radio: a node with no page, in the room with a directory of music behind it. It
  //     runs another bundle than jam, which claims the same protocol, so A's jam finds it
  //     jamming there, and is told it has a library. A looks through it, narrows it by what
  //     is typed, and has titles put in the room's list: the radio cuts each file where it
  //     lies and adds the track itself, and A plays it from there, a piece at a time
  mkdirSync(join(music, "Live at the Relay"));
  writeFileSync(join(music, "Live at the Relay", "01 Opening.flac"), makeFlac(8));
  writeFileSync(join(music, "Live at the Relay", "02 Closing.flac"), makeFlac(6));
  writeFileSync(join(music, "sleeve notes.flac"), "not a FLAC file, whatever it is called");
  writeFileSync(join(music, "cover.jpg"), "not music at all");
  // What the views were refused in step 23 is logged; what counts here is what comes after.
  const loggedBefore = errors.length;
  /** The radio on `music`, in the room, under the same key each time it is started. */
  const startRadio = () => {
    const started = spawn(process.execPath, [join(root, "node", "radio.mjs"), music,
      "--room", "e2e", "--relay", relayUrl, "--key", join(radioHome, "radio.key")], { stdio: ["ignore", "pipe", "pipe"] });
    procs.push(started);
    for (const out of [started.stdout, started.stderr]) out.on("data", (said) => radioSaid.push(String(said)));
    return started;
  };
  let radio = startRadio();
  await waitFor("A: links to the radio, through the relay", async () => (await peerPill(A)) === "1 peer · 1 via relay");
  await waitFor("A: jam finds the radio jamming, and is told it has a library", async () =>
    (await jam(A, text("here"))) === "2 here" && !(await jam(A, "document.getElementById('browse').hidden")));
  await jam(A, click("browse"));
  await waitFor("A: the library opens in the list's place, with every title the directory holds", async () =>
    (await jamTitles(A)) === "01 Opening | 02 Closing | sleeve notes" && (await jam(A, text("list-count"))) === "3 titles"
    && (await jam(A, "document.getElementById('list').hidden")));
  check(/^Live at the Relay · /.test(await jam(A, "document.querySelector('#lib-list .t-sub').textContent")), "A: each title says the folder it is in");
  await jamSearch(A, "relay clos");
  await waitFor("A: what is typed narrows it to the titles that match every word", async () =>
    (await jamTitles(A)) === "02 Closing" && (await jam(A, text("list-count"))) === "1 match");
  await jamTitle(A, "02 Closing", "Add");
  await waitFor("A: a title asked for is in the list, added by the radio", async () => (await jamList(A)) === "second | 02 Closing"
    && /[0-9a-f]{8} added 02 Closing/.test(await jam(A, text("logs"))));
  await jamSearch(A, "");
  await waitFor("A: and with nothing typed the library is all there again", async () => (await jamTitles(A)).startsWith("01 Opening | "));
  await jamTitle(A, "sleeve notes", "Add");
  await waitFor("A: a title that is not FLAC or Ogg Vorbis is not added, and the radio says why", async () =>
    /sleeve notes was not added: only FLAC and Ogg Vorbis files can be added/.test(await jam(A, text("toasts"))));
  await jamTitle(A, "01 Opening", "Play");
  await waitFor("A: a title played from the library is added, and started for the room", async () =>
    (await jamList(A)) === "second | 02 Closing | 01 Opening" && (await jam(A, text("np-title"))) === "01 Opening");
  await waitFor("A: and sounds, fetched from the radio a piece at a time", async () => (await jamAudio(A)) > 0.2, 30000);
  await jam(A, click("browse"));
  check((await jam(A, "document.getElementById('library').hidden")) && !(await jam(A, "document.getElementById('list').hidden")),
    "A: the library's button leads back to the list");

  // 26. the radio keeps the room. A, the only tab in it, clears what jam keeps, and so loses
  //     all it held: the chat, the reactions and the list come back from the radio, which had
  //     them from A, and so does the music the radio added. A track whose file was a tab's
  //     is gone with what the tab kept
  await clearKept(A, "Jam");
  await waitFor("A: jam starts afresh, and is shown", async () => (await appShown(A)) === "Jam v2" && (await inFront(A)) === "Jam UI");
  await waitFor("A: the room's chat, reactions and list come back from the radio", async () =>
    (await jamList(A)) === "second | 02 Closing | 01 Opening" && /shall we jam\?/.test(await jam(A, text("logs"))) && (await jam(A, chip)) === "👍1", 30000);
  await waitFor("A: a track a tab added is nobody's to serve once the tabs are gone", async () =>
    /nobody here has it/.test(await jam(A, "document.querySelector('#list .track .t-sub').textContent")));
  check(!(await jamPlayable(A, "second")), "A: and it cannot be started");
  await jamTrack(A, "02 Closing", "Play");
  await waitFor("A: and plays what the radio added, which the radio still serves", async () =>
    (await jam(A, text("np-title"))) === "02 Closing" && (await jamAudio(A)) > 0.2, 30000);
  check(errors.slice(loggedBefore).every((e) => expected.test(e)), "jam logged no error beside the radio");

  //     and when the radio goes, so does its library. A track nobody here has is passed
  //     over: with `second` moved to the list's end, the room plays the radio's two, which
  //     A fetched as it played, and stops at it rather than sound nothing for its length
  await jamTrack(A, "second", "Move down");
  await waitFor("A: moves the track nobody has down the list", async () => (await jamList(A)) === "02 Closing | second | 01 Opening");
  await jamTrack(A, "second", "Move down");
  await waitFor("A: to its end", async () => (await jamList(A)) === "02 Closing | 01 Opening | second");
  radio.kill();
  await waitFor("A: the radio is gone, and the library with it", async () =>
    (await peerPill(A)).startsWith("0 peers") && (await jam(A, "document.getElementById('browse').hidden")));
  let passedOver = true;
  await waitFor("A: the room plays on, and stops where nobody has the next track", async () => {
    const on = await jam(A, text("np-title"));
    if (on === "second") passedOver = false;
    return on === "Nothing playing";
  }, 40000);
  check(passedOver, "A: passing over the track nobody has, rather than playing it in silence");

  // 27. the radio started again on the same directory, under the same key. It kept nothing,
  //     and finds the files of the tracks it added by the size each track says its file
  //     was. A clears what jam keeps, and so holds nothing: what it plays is fetched from the
  //     radio
  radio = startRadio();
  await waitFor("A: links to the radio started again", async () => (await peerPill(A)) === "1 peer · 1 via relay");
  await waitFor("the radio holds the tracks it added again, from the same files", async () =>
    /holds 01 Opening again/.test(radioSaid.join("")) && /holds 02 Closing again/.test(radioSaid.join("")), 30000);
  await clearKept(A, "Jam");
  await waitFor("A: jam starts afresh, and is shown", async () => (await appShown(A)) === "Jam v2" && (await inFront(A)) === "Jam UI");
  await waitFor("A: the list comes back from the radio", async () => (await jamList(A)) === "02 Closing | 01 Opening | second", 30000);
  await waitFor("A: what the radio added can be started again, and what nobody has cannot", async () =>
    (await jamPlayable(A, "01 Opening")) && !(await jamPlayable(A, "second")));
  await jamTrack(A, "01 Opening", "Play");
  await waitFor("A: and it plays, fetched from the radio", async () =>
    (await jam(A, text("np-title"))) === "01 Opening" && (await jamAudio(A)) > 0.2, 30000);

  // 28. a view may have the tab boot as the node a seed of its own gives (app-api.js, `keys`
  //     and `boot`), as the persona app does. In a third tab, which joins no room, hello's
  //     view asks the shell for the public node keys seeds give, which only the shell's
  //     crypto derives, then asks to boot from one. The shell's confirm is answered yes, and
  //     the browser comes back as that key, the seed and hello's note kept on the device, and
  //     the note handed back to hello's view by way of its guest. It boots again from another
  //     seed, and the Network tab's way back makes it the browser's own key again, forgetting
  //     the seed.
  C = await openTab("C");
  await waitFor("C: the shell boots", async () => /^id [0-9a-f]{8}$/.test(await page(C, text("identity-pill"))));
  const ownC = await keyOf(C);
  check(/key is its own/.test(await page(C, text("key-origin"))) && (await page(C, "document.getElementById('key-own-row').hidden")),
    "C: the Network tab says its key is its own, with no way back to offer");
  await drop(C, "hello.skb");
  await waitFor("C: hello installs", async () => (await appShown(C)) === "hello" && (await helloMe(C)) === ownC);
  const seedKeys = await inHello(C, `return (await app.keysOf([1, 2, 1].map((fill) => new Uint8Array(32).fill(fill)))).map(toHex);`);
  check(seedKeys.length === 3 && seedKeys.every((k) => /^[0-9a-f]{3968}$/.test(k)),
    "C: hello's view is given the public node key each seed gives, [ed 32][ml-dsa 1952]");
  check(seedKeys[0] === seedKeys[2] && seedKeys[0] !== seedKeys[1] && !seedKeys.some((k) => k.startsWith(ownC)),
    "C: the same seed gives the same key, another seed another, and none is the browser's own");
  const refused = await inHello(C, "return await app.keysOf([new Uint8Array(31)]).then(() => 'given', (e) => e.message);");
  check(/32 bytes/.test(refused), "C: a seed that is not 32 bytes is refused, saying so");
  const [key1, key2] = [seedKeys[0].slice(0, 64), seedKeys[1].slice(0, 64)];

  await helloBoot(C, 1, "unclicked", false);
  await waitFor("C: a boot not from a click is turned away, and the user never asked", async () =>
    (await shellSaid(C)).some((l) => /not from a click/.test(l)));
  await helloBoot(C, 1, "", false);
  await waitFor("C: a seed with an empty note is turned away, since empty says the key is not hello's",
    async () => (await shellSaid(C)).some((l) => /note is empty/.test(l)));
  check((await helloMe(C)) === ownC && (await seedKept(C)) === null,
    "C: and the browser is still its own key, with no seed kept");

  //     A link hello asks to open: the user sees all of it, and only a yes opens it
  const link = `${origin}/shell.css?opened-by=hello&words=two%20words`;
  const asking = () => page(C, "document.getElementById('link-ask').open");
  const linkTabs = async () => (await send("Target.getTargets")).targetInfos.filter((t) => t.url === link);
  const refusedLink = (why) => async () =>
    (await shellSaid(C)).some((l) => l.includes(`asked to open a link, but ${why}`));
  await helloOpen(C, link, false);
  await waitFor("C: a link not from a click is turned away", refusedLink("not from a click"));
  await helloOpen(C, "javascript:alert(1)");
  await waitFor("C: and one that is not to a website", refusedLink("it is not to a website"));
  check(!(await asking()), "C: and the user is asked about neither");
  await helloOpen(C, link);
  await waitFor("C: a link clicked in hello is asked about", asking);
  await helloOpen(C, "https://other.example/");
  await waitFor("C: another meanwhile is turned away", refusedLink("you were being asked about another"));
  check((await page(C, text("link-ask-url"))) === link, "C: and the whole address of the first still shows");
  await page(C, click("link-ask-no"));
  check(!(await asking()) && (await linkTabs()).length === 0, "C: told no, it opens nothing");
  await helloOpen(C, link);
  await waitFor("C: it asks again", asking);
  await evaluate(C.sid, click("link-ask-open"), undefined, true);
  await waitFor("C: told yes, it opens the link in a tab of its own", async () => (await linkTabs()).length === 1);
  await send("Target.closeTarget", { targetId: (await linkTabs())[0].targetId });

  await restartTab(C, "C: hello asks to boot from a seed, and once told yes the tab restarts", () => helloBoot(C, 1, "note one"));
  await waitFor("C: and comes back as the key that seed gives, with hello still installed", async () =>
    (await helloMe(C)) === key1, 30000);
  check(/comes from a seed hello gave it, kept on this device/.test(await page(C, text("key-origin")))
    && !(await page(C, "document.getElementById('key-own-row').hidden")),
    "C: the Network tab says where its key came from, and offers a way back");
  {
    const kept = await seedKept(C);
    check(kept?.app === "hello" && kept.note === hexOf("note one"), "C: the shell keeps the seed and hello's note on the device");
  }
  check((await helloNote(C)) === "note one" && (await diagnosticErrors(C)).length === 0,
    "C: hello's view is handed its note back, by way of its guest's boot op, without an error");

  await restartTab(C, "C: hello asks to boot from another seed, and the tab restarts", () => helloBoot(C, 2, "note two"));
  await waitFor("C: and is the key that one gives", async () => (await helloMe(C)) === key2, 30000);
  check((await seedKept(C))?.note === hexOf("note two") && (await helloNote(C)) === "note two",
    "C: the new seed is kept in place of the first, and hello's view is handed the new note");

  // Clicked from a timer, so this call is answered before the shell's confirm holds the page.
  await restartTab(C, "C: the Network tab's way back restarts the tab", () => page(C, `setTimeout(() => ${click("key-own")})`));
  await waitFor("C: as the browser's own key again, with hello as it left it", async () => (await helloMe(C)) === ownC, 30000);
  check((await seedKept(C)) === null && /key is its own/.test(await page(C, text("key-origin"))),
    "C: and the seed is forgotten");

  // 29. a browser is one node, run by one tab at a time. A second tab of C's browser says the
  //     node is open in another tab; told to use it there, it takes the node over, with its
  //     apps, and C stands aside
  const C2 = await openTab("C2", C);
  await waitFor("C2: says the browser's node is open in another tab", async () =>
    !(await page(C2, "document.getElementById('parked').hidden")));
  await page(C2, click("parked-take"));
  await waitFor("C2: takes the node over, with its apps", async () => (await appShown(C2)) === "hello" && (await helloMe(C2)) === ownC, 30000);
  await waitFor("C: and stands aside, saying so", async () => !(await page(C, "document.getElementById('parked').hidden")), 30000);

  // 30. persona, circles and forum, in two more browsers, D and E, in a room of their own.
  //     They drop the three bundles, persona first: the forum needs the persona and circles
  //     services, so dropped before them it is refused, saying so
  D = await openTab("D");
  E = await openTab("E");
  for (const tab of [D, E]) await waitFor(`${tab.name}: the shell boots`, async () => /^id [0-9a-f]{8}$/.test(await page(tab, text("identity-pill"))));
  await drop(D, "forum.skb");
  await waitFor("D: the forum is refused before the apps it needs", async () =>
    /Forum needs the “persona” service and the “circles” service, which no installed app serves/.test(await page(D, text("apps-notice"))));
  check(!(await appRows(D)).includes("Forum"), "D: and is not installed");
  for (const tab of [D, E]) {
    for (const [file, name] of [["persona.skb", "Persona"], ["circles.skb", "Circles"], ["forum.skb", "Forum"]]) {
      await drop(tab, file);
      await waitFor(`${tab.name}: ${name} installs`, async () => (await appRows(tab)).includes(name));
    }
  }

  // 31. D makes a persona in the Persona view: 12 words shown once, derived there, the public
  //     keys asked of the shell; then the shell, asked to, restarts the browser with a new key,
  //     and hands the persona app its note, with what the phrase signed
  await waitFor("D: the Persona view says the browser is a persona of its own key", async () =>
    (await persona(D, text("kind"))) === "This browser's own persona");
  const shown = (id) => `!document.getElementById('${id}').hidden`;
  check(await persona(D, `${shown("profile")} && ${shown("start")}`),
    "D: and offers a nick and picture, and a persona from a phrase");
  check(!(await page(D, "document.getElementById('nick') !== null")), "D: the shell has no nick field of its own");
  await persona(D, click("create"));
  await waitFor("D: a new persona shows its 12 words", async () => (await persona(D, text("phrase"))).split(" ").length === 12);
  await waitFor("D: and, once derived, the persona they make", async () => /makes persona [0-9a-f]{16}/.test(await persona(D, text("notice"))));
  check(await persona(D, `${shown("create-pane")} && !(${shown("me")}) && !(${shown("copies")})`),
    "D: making a persona is a screen of its own");
  const phrase = await persona(D, text("phrase"));
  // A switch the shell does not make is never silent: asked for with no click, it is refused,
  // and the view says why
  await persona(D, click("use"));
  await waitFor("D: a switch with no click is refused, and the view says why", async () =>
    (await persona(D, text("notice"))).includes("The browser was not restarted: not from a click"));
  await persona(D, click("use"), true);                 // a person's click: the shell asks then
  await waitFor("D: the browser comes back as the node the persona's seed gives", async () =>
    (await page(D, text("key-origin"))).includes("from a seed persona gave it, kept on this device") && /^id [0-9a-f]{8}$/.test(await page(D, text("identity-pill"))), 30000);
  const kept = await page(D, "JSON.stringify([{ ...sessionStorage }, { ...localStorage }])") + (await everythingKept(D));
  check(!kept.includes(phrase) && !kept.includes(phrase.split(" ")[0] + " " + phrase.split(" ")[1]),
    "D: the phrase is kept nowhere in the browser, only the seed and its note");
  const isDevice = async (tab) =>
    (await persona(tab, text("standing"))).startsWith("This browser is one of its devices");
  await waitFor("D: the browser is the persona's first device", () => isDevice(D), 30000);
  const personaId = await persona(D, "status.id");
  check((await persona(D, text("who"))).includes(personaId.slice(0, 16)), "D: the Persona view names the persona");
  // The persona takes a nick and a picture, which name the tab to the shell and every app
  // (the picture as the view makes one from a file, which a test cannot pick)
  await persona(D, `draft.picture = fromHex('ffd8ffe0' + '00'.repeat(200)); document.getElementById('nick').value = 'ann'; document.getElementById('nick').dispatchEvent(new Event('input')); ${click("save")}`);
  await waitFor("D: the Persona view says the persona's nick", async () => (await persona(D, text("notice"))).includes("You are now known as ann"));
  check(await persona(D, "!document.getElementById('picture').hidden"), "D: and shows its picture");

  // 32. one room, which the forum offers as a space
  for (const tab of [D, E]) {
    await page(tab, `document.getElementById('relay-url').value = '${relayUrl}'; document.getElementById('relay-room').value = 'forum'; ${click("join-room")}`);
  }
  for (const tab of [D, E]) await waitFor(`${tab.name}: linked to the other tab`, async () => /^1 peer/.test(await page(tab, text("peer-pill-text"))));
  for (const tab of [D, E]) await waitFor(`${tab.name}: the forum offers the room`, async () => (await spaceNames(tab)).includes("#forum"));
  await waitFor("D: the forum names this node by its persona's nick and picture", async () =>
    (await forum(D, text("who"))) === "you are ann" && (await forum(D, "!!document.querySelector('#who img')")));
  check(/^you are [0-9a-f]{8} · no nick/.test(await forum(E, text("who"))), "E: and a browser with no nick by the start of its id, saying where one comes from");
  await waitFor("E: the shell names D by its persona's nick, from E's Persona app", async () => (await page(E, text("room-list"))).includes("ann ("));

  // 33. a thread in the room, read and answered in the other tab
  await startThread(D, "Hello forum", "Anyone here?");
  await waitFor("D: the thread opens, with its text", async () => (await postsShown(D)) === "Anyone here?");
  await waitFor("E: the thread reaches the other tab", async () => (await threadTitles(E)).includes("Hello forum"));
  await openThread(E, "Hello forum");
  await waitFor("E: opens it", async () => (await postsShown(E)) === "Anyone here?");
  await waitFor("E: names the thread's author by its persona's nick", async () => /^ann \([0-9a-f]{8}\)$/.test(await authorsShown(E)));
  await reply(E, "Me!");
  await waitFor("D: the answer reaches the thread as it is open", async () => (await postsShown(D)) === "Anyone here? | Me!");
  check(!(await forum(D, `${postOf("Me!")}.querySelector(':scope > .card > .actions').textContent`)).includes("Edit"),
    "D: offers no edit of E's post");
  check(await forum(D, `!!${postOf("Anyone here?")}.querySelector(':scope > .children') && ${postOf("Anyone here?")}.querySelector(':scope > .children').contains(${postOf("Me!")})`),
    "D: draws the answer under the post it answers");
  const writing = (tab) => forum(tab, "document.getElementById('reply-text').value");
  await forum(E, "document.getElementById('reply-text').value = 'Shall w'");
  await onPost(E, "Me!", "Edit");
  check((await writing(E)) === "Me!", "E: edits its post in the form");
  await reply(E, "Me too!");
  await waitFor("D: E's edit replaces its text, marked edited", async () =>
    (await postsShown(D)) === "Anyone here? | Me too!" && (await forum(D, "document.querySelectorAll('#posts .edited').length")) === 1);
  await waitFor("E: and has the reply it was writing again", async () => (await writing(E)) === "Shall w");
  // What is sent leaves the form at once, which E writes on in meanwhile
  const sendAndWrite = (sent, then) => forum(E, `document.getElementById('reply-text').value = '${sent}';
    document.getElementById('reply').requestSubmit(); document.getElementById('reply-text').value += '${then}'`);
  await sendAndWrite("Me!", "And");
  await waitFor("D: E's next reply is a reply again", async () => (await postsShown(D)) === "Anyone here? | Me too! | Me!");
  await waitFor("E: shows it", async () => (await postsShown(E)).endsWith("| Me!"));
  check((await writing(E)) === "And", `E: and has what it wrote meanwhile: ${await writing(E)}`);
  // An edit comes in the way of another, which E then goes on with
  await onPost(E, "Me too!", "Edit");
  await forum(E, "document.getElementById('reply-text').value = 'Me three'");
  await onPost(E, "Me!", "Edit");
  check((await writing(E)) === "Me!", "E: edits another post");
  await onPost(E, "Me!", "Delete");
  check((await postsShown(E)).endsWith("| Me!"), "E: is asked whether it is sure");
  await onPost(E, "Me!", "Sure? Delete");
  await waitFor("E: deletes it as it edits it", async () => (await postsShown(E)).endsWith("| (deleted)"));
  await sendAndWrite("Me four", "!");
  await waitFor("E: an edit that fails says so, and is back", async () =>
    /deleted/.test(await forum(E, text("notice"))) && (await writing(E)) === "Me four");
  await forum(E, click("stop-reply"));
  check((await writing(E)) === "Me three!", "E: before the edit it went on with meanwhile");
  await forum(E, click("stop-reply"));
  check((await writing(E)) === "And", "E: and last the reply");
  await forum(E, "document.getElementById('reply-text').value = ''");
  await waitFor("D: E deletes it, and it shows deleted", async () => (await postsShown(D)) === "Anyone here? | Me too! | (deleted)");
  check(await forum(D, "document.getElementById('older').hidden"), "D: the room's threads are all read: no Show all");

  // 33b. what comes while E writes is drawn around the form, which stays as it is, also once E was
  //      elsewhere; and the list says what is new in a thread until E sees it
  const under = `${postOf("Anyone here?")}?.querySelector(':scope > .card > #reply #reply-text')`;
  const written = (tab) => forum(tab, `${under}?.value`);
  const news = (tab) => forum(tab, "document.querySelector('#threads .badge.news')?.textContent ?? ''");
  await viewTitled(E, "Forum", `${postOf("Anyone here?")}.querySelector(':scope > .card > .actions > button').click();
    document.getElementById('reply-text').value = 'I was thi'`, true);
  const focused = () => forum(E, "document.activeElement?.id");
  check((await focused()) === "reply-text", "E: writes under the post it answers");
  await reply(D, "Saturday?");
  await waitFor("E: a post that comes while E writes is shown", async () => (await postsShown(E)).endsWith("| Saturday?"));
  check((await written(E)) === "I was thi" && (await focused()) === "reply-text", "E: and E writes on where it was");
  await back(E);
  await waitFor("E: nothing is new in the thread it saw", async () => (await threadTitles(E)) === "Hello forum" && (await news(E)) === "");
  await reply(D, "Or Sunday?");
  await waitFor("E: the list says that a post is new", async () => (await news(E)) === "1 new");
  // In a window too low for all of it.
  await forum(E, "document.getElementById('main').style.maxHeight = '120px'");
  await openThread(E, "Hello forum");
  await waitFor("E: opens it again", async () => (await postsShown(E)).endsWith("| Or Sunday?"));
  check((await forum(E, "[...document.querySelectorAll('#posts .badge.news')].map((b) => b.closest('.card').querySelector('.body').textContent).join()")) === "Or Sunday?",
    "E: with the new post marked, and no other");
  const topIn = (tab, body) => forum(tab, `${postOf(body)}.getBoundingClientRect().top - document.getElementById('main').getBoundingClientRect().top`);
  const opensAt = await topIn(E, "Or Sunday?");
  check(opensAt > -1 && opensAt < 120, `E: and in view: ${opensAt}`);
  check((await written(E)) === "I was thi", "E: with what it was writing");
  await forum(E, click("stop-reply"));
  check((await writing(E)) === "", "E: until it cancels that");
  // D answers a post above the one E reads, and then gives the thread another title, and back.
  await forum(E, "document.activeElement?.blur(); document.getElementById('main').scrollTop = 1e6");
  const readsAt = await topIn(E, "Or Sunday?");
  await onPost(D, "Me too!", "Reply");
  await reply(D, "Good!");
  await waitFor("E: an answer to a post further up comes", async () => (await postsShown(E)).includes("| Me too! | Good! |"));
  const stillAt = await topIn(E, "Or Sunday?");
  check(Math.abs(stillAt - readsAt) < 2, `E: and what it reads stays where it was: ${readsAt}, ${stillAt}`);
  await forum(E, "document.getElementById('main').style.maxHeight = ''");
  for (const title of ["Hello all", "Hello forum"]) {
    await onPost(D, "Anyone here?", "Edit");
    await forum(D, `document.getElementById('reply-title').value = '${title}'; document.getElementById('reply').requestSubmit()`);
    await waitFor(`E: D gives the thread the title ${title}`, async () => (await forum(E, text("thread-title"))) === title);
    await waitFor("D: and is done with that", async () => forum(D, "document.getElementById('reply-title').hidden"));
  }
  // D renames its persona while E has the thread open: E's forum names D anew once E is back
  // at the overview, with no post of D's
  await persona(D, `document.getElementById('nick').value = 'annie'; document.getElementById('nick').dispatchEvent(new Event('input')); ${click("save")}`);
  await back(E);
  await waitFor("E: the overview names D by its new nick, with no post of D's", async () => (await forum(E, text("threads"))).includes("annie ("));

  // 34. a circle: D makes one and nobody else is in it. E asks to join with the code D's view
  //     shows, D lets E in, and E is told, reads it, and the forum has it. Then the keeper is
  //     started, both add it as a peer, it asks to join with the same code, and D lets it in too. Forum is told of none
  //     of it: it reads its spaces again when a person gets back to its overview
  await back(D);
  for (const tab of [D, E]) await openApp(tab, "Circles");
  await circles(D, `document.getElementById('name').value = 'friends'; document.getElementById('create').requestSubmit()`);
  await waitFor("D: the circle is made, and D owns it", async () => /friends.*yours/.test(await circles(D, text("circles"))));
  const code = await circles(D, "document.querySelector('#circles code.code').textContent");
  check(/^[0-9a-f]{96}$/.test(code), "D: the circle shows its code");
  check(await circles(D, "document.getElementById('peers') === null"), "D: Circles lists no linked peers: the Network tab does");
  await circles(E, `document.getElementById('code').value = '${code}'; document.getElementById('join').requestSubmit()`);
  await waitFor("E: waits to be let in", async () => /asked to join/.test(await circles(E, text("joining"))));
  const accept = "[...document.querySelectorAll('#circles button')].find((b) => b.textContent === 'Accept')";
  await waitFor("D: hears E ask to join", async () => circles(D, `!!${accept}`));
  await openApp(D, "Forum");
  await waitFor("D: and so does one in its forum", async () =>
    (await forum(D, text("asking"))) === "1 person asks to join friends. Open Circles to answer.");
  await openApp(D, "Circles");
  await viewTitled(D, "Circles", `{ const b = [...document.querySelectorAll('#circles button')]
    .find((b) => b.textContent === 'New code'); b.focus(); b.click(); }`, true);
  check((await circles(D, "document.activeElement?.textContent")) === "Sure? New code",
    "D: a button that asks whether D is sure keeps the focus");
  await circles(D, `${accept}.click()`);
  await waitFor("E: is told it is in the circle", async () => /friends.*member/.test(await circles(E, text("circles"))));
  const keeper = await startKeeper();
  await keeperCall("persona", { op: "profile", nick: "keeper" });
  await keeperCall("forum", { op: "keep" });
  for (const tab of [D, E]) {
    await page(tab, `document.getElementById('add-contact').value = '${keeper.key}';
      document.getElementById('add-contact-secret').value = '${keeper.secret}';
      ${click("add-contact-btn")}`);
  }
  await keeperCall("circles", { op: "knock", code });
  await waitFor("D: hears the keeper ask to join", async () => circles(D, `!!${accept}`), 30000);
  await circles(D, `${accept}.click()`);
  await waitFor("the keeper is let in to the circle, of three members", async () => {
    const [circle] = (await keeperCall("circles", { op: "state" })).state.circles;
    return circle?.in && circle.members.length === 3;
  }, 30000);
  await waitFor("D: the shell names the keeper by its persona's nick", async () => (await page(D, text("peer-list"))).includes("keeper"), 30000);
  for (const tab of [D, E]) await openApp(tab, "Forum");
  for (const tab of [D, E]) await waitFor(`${tab.name}: the forum, switched to, offers the circle`, async () => (await spaceNames(tab)).includes("◯ friends"));

  // 35. a thread in the circle
  await pickSpace(D, "◯ friends");
  await startThread(D, "Circle only", "Just us.");
  await waitFor("D: the circle's thread opens", async () => (await postsShown(D)) === "Just us.");
  await pickSpace(E, "◯ friends");
  await waitFor("E: reads the circle's thread", async () => (await threadTitles(E)).includes("Circle only"));
  await waitFor("the keeper holds D's tree of the circle", async () => {
    const { spaces: [held] } = await keeperCall("forum", { op: "keep" });
    return held.trees === 1 && held.posts === 1 && !held.lacking && held.images === 0;
  }, 30000);

  // 35b. who keeps it: D's forum asks the members linked, and shows D's posts in the circle kept
  //     whole by E, who read them, and by the keeper, each checked on a post: safe
  await back(D);
  await forum(D, click("copies-btn"));
  await waitFor("D: the forum says D's posts in the circle are safe, kept whole by E and the keeper", async () =>
    (await forum(D, "document.querySelector('#copies-mine .badge')?.textContent")) === "Safe"
    && /keeper.*checked/.test(await forum(D, text("copies-mine"))), 30000);
  check(/you · 1/.test(await forum(D, text("copies-map"))), "D: and maps whose posts each member keeps");
  await forum(D, click("copies-back"));

  // 36. D reloads, and keeps everything: the persona, its nick and what D wrote. Then D clears
  //     what its forum keeps, and what D wrote comes back from E
  await send("Page.reload", {}, D.sid);
  await waitFor("D: the same persona after a reload", async () =>
    (await isDevice(D)) && (await persona(D, "status.id")) === personaId, 30000);
  await waitFor("D: the persona's nick is kept", async () => (await persona(D, "document.getElementById('nick').value")) === "annie", 30000);
  await waitFor("D: and the shell names the keeper by its nick again, though nothing changed", async () => (await page(D, text("peer-list"))).includes("keeper"), 30000);
  await waitFor("D: the forum is back, offering the room", async () => (await spaceNames(D)).includes("#forum"), 30000);
  await pickSpace(D, "#forum");
  await waitFor("D: with the room's thread, kept", async () => (await threadTitles(D)).includes("Hello forum"), 30000);
  await clearKept(D, "Forum");
  await waitFor("D: the forum starts afresh, offering the room", async () => (await spaceNames(D)).includes("#forum"), 30000);
  await pickSpace(D, "#forum");
  await waitFor("D: the room's thread comes back from E", async () => (await threadTitles(D)).includes("Hello forum"), 30000);
  await openThread(D, "Hello forum");
  await waitFor("D: with D's posts, E's edited answer and the one E deleted", async () =>
    (await postsShown(D)) === "Anyone here? | Me too! | Good! | (deleted) | Saturday? | Or Sunday?");
  //     As D's posts were lost here, no app signs until D says what came back is the latest
  const asksOf = async () => persona(D, `${shown("latest")} && ${text("latest-list")}`);
  await waitFor("D: is asked whether that is the latest", async () => /Forum/.test(await asksOf()), 30000);
  //     Persona is dropped again, and starts knowing nothing of what the others found: they say so
  //     again, and its view, left in front, shows it, with none of them opened
  await openApp(D, "Persona");
  const ran = await persona(D, "window.ran = Math.random()");
  await drop(D, "persona.skb");
  await waitFor("D: a new Persona is in", async () => (await persona(D, "window.ran")) !== ran, 30000);
  await waitFor("D: and lists what the forum and circles found, by itself", async () =>
    /Forum.*Circles|Circles.*Forum/.test(await asksOf()), 30000);
  await persona(D, click("confirm"));
  await waitFor("D: and is asked no more", async () => persona(D, `!${shown("latest")}`), 30000);

  // 37. both clear what circles and forum keep, so neither holds anything the other could give
  //     back: the circle, and its thread, come back from the keeper alone
  for (const tab of [D, E]) for (const app of ["Forum", "Circles"]) await clearKept(tab, app);
  await waitFor("D: the same persona", () => isDevice(D), 30000);
  // Each tab is held to what only the guests having it again can give: the circle's space,
  // picked, and its thread. The overview is got to again until it is there.
  for (const tab of [D, E]) {
    await waitFor(`${tab.name}: offers the circle and lists its thread, both back from the keeper`, async () => {
      if (!(await spaceNames(tab)).split(" | ").includes("◯ friends")) { await back(tab); return false; }
      await pickSpace(tab, "◯ friends");
      return (await threadTitles(tab)).includes("Circle only");
    }, 60000);
  }
  // Opening a thread asks the guest afresh, so its text can only be what it holds again.
  for (const tab of [D, E]) {
    await openThread(tab, "Circle only");
    await waitFor(`${tab.name}: with its text`, async () => (await postsShown(tab)) === "Just us.");
  }

  // 38. E takes the place of D's device in its persona, with the phrase. It writes at once, and has
  //     D's posts and the circle from the keeper. It retires D's device, and cuts a thread
  await openApp(E, "Persona");
  await persona(E, `${click("restore")}; document.getElementById('words').value = '${phrase}'; ${click("find")}`);
  await waitFor("E: finds D's persona by its phrase, and offers to take its device's place", async () =>
    persona(E, `${shown("found")} && ${shown("close")} && !!document.getElementById('found-place').value`), 60000);
  await persona(E, click("found-start"), true);
  await waitFor("E: comes back as D's persona, with nothing to answer", async () =>
    (await persona(E, "status?.state === 'current' && status.id")) === personaId && persona(E, `!${shown("latest")}`), 60000);
  await openApp(E, "Forum");
  await waitFor("E: the forum offers the room", async () => (await spaceNames(E)).includes("#forum"), 30000);
  await waitFor("E: and the circle it was in, which it kept", async () =>
    (await spaceNames(E)).includes("◯ friends"), 30000);
  await pickSpace(E, "#forum");
  await startThread(E, "At once", "Already.");
  await waitFor("E: the forum writes at once", async () => (await postsShown(E)) === "Already.", 30000);
  await back(E);
  await pickSpace(E, "◯ friends");
  await waitFor("E: and has the circle's thread, as D's device still counts", async () =>
    (await threadTitles(E)) === "Circle only", 30000);
  await back(E);
  const press = (label) => `[...document.querySelectorAll('#devices button, #retired button')]
    .find((b) => b.textContent === '${label}').click()`;
  await openApp(E, "Persona");
  await persona(E, press("Retire"));
  await persona(E, press("Sure? Retire"));
  await waitFor("E: retires D's device, and may see what it posted", async () =>
    /What it posted/.test(await persona(E, text("retired-list"))), 30000);
  await openApp(E, "Forum");
  await openApp(E, "Persona");
  await persona(E, press("What it posted"));
  await waitFor("E: the circle's thread is there, by what it says", async () =>
    /Forum · .*Circle only/.test(await persona(E, text("retired-list"))), 30000);
  await persona(E, "[...document.querySelectorAll('#retired-list li')].find((l) => l.textContent.includes('Circle only') && l.querySelector('button')).querySelector('button').click()");
  check(/Circle only.*Keep/.test(await persona(E, "document.querySelector('#retired-list li.gone')?.textContent")), "E: cuts the thread, and may still keep it");
  await persona(E, click("cut-save"));
  await waitFor("E: saved, it asks no more", async () => persona(E, "!document.getElementById('cut-save')"), 30000);
  await openApp(E, "Forum");
  await waitFor("E: the forum offers the circle", async () => {
    if ((await spaceNames(E)).includes("◯ friends")) return true;
    await back(E);
    return false;
  }, 30000);
  await pickSpace(E, "◯ friends");
  await startThread(E, "Moved", "Same me.");
  await waitFor("E: and the forum writes", async () => (await postsShown(E)) === "Same me.", 30000);
  await back(E);
  await pickSpace(E, "◯ friends");
  await waitFor("E: without the thread it cut", async () => (await threadTitles(E)) === "Moved", 30000);
  //     D, whose key counts no more, goes on as another device of the persona's: it restarts
  //     with a new key and shows a code, which E adds it by. It is in the circle with no
  //     request of its own, and writes there as the same persona
  await openApp(D, "Persona");
  await waitFor("D: its key counts no more, and it may have a new one", async () =>
    persona(D, `${shown("new-key")} && status.state === 'retired'`), 30000);
  await persona(D, click("new-key"), true);
  /** Whether `tab`, with the phrase typed, offers to take the place of the device `ref` says. */
  const offers = (tab, ref) => waitFor(`${tab.name}: with the phrase, offers to take that one's place`, async () =>
    persona(tab, `${shown("found")} && document.getElementById('found-place').value === (${ref})`), 60000);
  const typesPhrase = (tab) => persona(tab, `document.getElementById('words').value = '${phrase}'; ${click("find")}`);
  const showsCode = () => waitFor("D: shows a code for a device that counts", async () =>
    /^([0-9a-f]{4} ){3}[0-9a-f]{4}$/.test(await persona(D, text("code"))), 60000);
  const addsD = async (name) => {
    const asks = await persona(D, text("code"));
    await waitFor("E: adds it by the code, once the two are linked", async () => {
      await persona(E, `document.getElementById('device-code').value = '${asks}';
        document.getElementById('device-name').value = '${name}'; ${click("device-add")}`);
      return (await persona(E, text("devices-list"))).includes(`${name} · `);
    }, 60000);
  };
  const cannotWrite = async () => /can't write/.test(await forum(D, text("notice")));
  await showsCode();
  await openApp(D, "Forum");
  await waitFor("D: its forum says meanwhile that it can't write", cannotWrite, 30000);
  await addsD("laptop 2");
  await waitFor("D: is one of the persona's devices, with nothing to confirm", async () =>
    persona(D, `${text("standing")}.startsWith('This browser is one of its devices')
      && !${shown("latest")}`), 30000);
  // D cannot retire E, which added it, but with the phrase
  await persona(D, press("Retire with the phrase"));
  await typesPhrase(D);
  await offers(D, `status.devices.find((d) => !d.below && !d.retired && d.ref !== status.ref).ref`);
  await persona(D, click("cancel-restore"));
  // and where some of what a cleared browser gets back is not the user's, so may it itself
  await persona(D, click("not-mine"));
  await typesPhrase(D);
  await offers(D, "status.ref");
  await persona(D, click("cancel-restore"));
  await persona(D, `${press("Rename")}; document.getElementById('new-name').value = 'old laptop';
    document.getElementById('rename').requestSubmit()`);
  await waitFor("E: has the name D gave itself", async () =>
    /old laptop · [0-9a-f]{8}/.test(await persona(E, text("devices-list"))), 30000);
  await waitFor("D: its forum goes to the circle by itself, and has its thread", async () =>
    (await spaceShown(D)) === "◯ friends" && (await threadTitles(D)) === "Moved", 60000);
  check(!(await cannotWrite()), "D: and no longer says that it can't write");
  await startThread(D, "Two devices", "Me too.");
  await waitFor("D: and writes there", async () => (await postsShown(D)) === "Me too.", 30000);
  await waitFor("E: has what D wrote, as its own persona's", async () =>
    (await threadTitles(E)).includes("Two devices"), 30000);
  // 39. where two devices wrote apart on one key, as the view is told here, one version of the
  //     posts is picked in place of the other
  const version = (nick, id) => ({ top: id.repeat(64), end: 1, older: false, peers: [],
    posts: [{ id: id.repeat(64), time: 1, count: 1, before: "0".repeat(64), text: `written by ${nick}` }] });
  const ref = "8000000000000001", device = { name: "laptop", ref, key: "c".repeat(64), retired: true, below: true };
  const found = [{ app: "forum", log: "00", ref, own: false, device: "laptop", count: 1,
    versions: [version("bob", "a"), version("cat", "b")] }];
  const told = { type: "status", state: "current", id: personaId, self: personaId, held: false, devices: [device], found };
  const list = text("retired-list");
  await openApp(E, "Persona");
  await waitFor("E: is shown two versions, and takes the other", async () => {
    await page(E, `document.querySelector('.app-frame[title="Persona UI"]').contentWindow
      .postMessage({ type: 'render',
        payload: new TextEncoder().encode(${JSON.stringify(JSON.stringify(told))}) }, '*')`);
    if (!(await persona(E, `opened === '${ref}'`))) await persona(E, press("What it posted")).catch(() => {});
    if (!(await persona(E, `${list}.includes('written by bob') && ${list}.includes('another version')`))) return false;
    await persona(E, press("Take this one instead"));
    return persona(E, `kept.get('00').top === '${"b".repeat(64)}' && !!document.getElementById('cut-save')`);
  });
  await persona(E, "kept.clear(); opened = null; run(refresh)");
  //     With its words the browser takes a new key, and what the apps kept comes along
  const booted = async () => JSON.parse(await page(E, "localStorage.getItem('shell.seed')"));
  const before = await booted();
  await persona(E, `${click("move-on")}; document.getElementById('words').value = '${phrase}'; ${click("find")}`);
  await waitFor("E: finds D's device, and may change just that", async () =>
    persona(E, `${shown("found")} && ${shown("only-say")}
      && ${text("found-devices")}.includes('laptop')`), 60000);
  await persona(E, click("found-start"), true);
  await waitFor("E: takes a new key, in place of the one it had, which it may retire", async () => {
    const { seed, dir } = await booted();
    return seed !== before.seed && /^[0-9a-f]{64}$/.test(dir)
      && persona(E, `status?.state === 'current' && ${text("devices-list")}.includes('this browser is in its place')`);
  }, 60000);
  // 40. D stops using the persona, for which it takes a new key, and is added to it again with
  //     that one: it does not restart, and its forum, left open, goes to the circle by itself
  await persona(D, click("forget"), true);
  await waitFor("D: comes back as a persona of its own", async () =>
    (await persona(D, text("kind"))) === "This browser's own persona", 60000);
  await openApp(D, "Forum");
  await waitFor("D: whose forum has the room alone", async () => (await spaceNames(D)) === "#forum", 30000);
  await page(D, "window.sameRun = true");
  await persona(D, `${click("join")}; document.getElementById('join-id').value = '${personaId}'; ${click("join-use")}`);
  await showsCode();
  await addsD("tablet");
  await waitFor("D: its forum goes to the circle, and has what was written there", async () =>
    (await spaceShown(D)) === "◯ friends" && (await threadTitles(D)).includes("Two devices"), 60000);
  check(!(await cannotWrite()), "D: and does not say that it can't write");
  await startThread(D, "Third", "With no restart.");
  await waitFor("D: and writes there", async () => (await postsShown(D)) === "With no restart.", 30000);
  check(await page(D, "window.sameRun === true"), "D: all without a restart");
  await waitFor("E: the Network tab says which of its devices that is", async () =>
    (await page(E, text("room-list"))).includes("(tablet)"), 30000);
  // 41. D removes its apps and installs them again: a reload leaves its key, and so whose device it
  //     is, as they were
  const pill = await page(D, text("identity-pill"));
  for (const name of ["Forum", "Circles", "Persona"]) {
    await page(D, `[...document.querySelectorAll('#app-list .app-row')]
      .find((li) => li.querySelector('.app-row-name').textContent === '${name}')
      .querySelectorAll('button').forEach((b) => { if (b.textContent === 'Remove') b.click(); })`);
    await waitFor(`D: ${name} is removed`, async () => !(await appRows(D)).includes(name));
  }
  check((await page(D, "localStorage.getItem('shell.seed')")) === null, "D: and the seed Persona gave is gone with it");
  for (const [file, name] of [["persona.skb", "Persona"], ["circles.skb", "Circles"], ["forum.skb", "Forum"]]) {
    await drop(D, file);
    await waitFor(`D: ${name} installs again`, async () => (await appRows(D)).includes(name));
  }
  await send("Page.reload", {}, D.sid);
  await waitFor("D: is the persona's device still, by the key it had", async () =>
    (await isDevice(D)) && (await persona(D, "status.id")) === personaId && (await page(D, text("identity-pill"))) === pill, 60000);
  for (const tab of [D, E]) {
    const said = await page(tab, "[...document.querySelectorAll('#shell-log div')].map((d) => d.textContent)");
    const most = Math.max(...said.map((l) => said.filter((x) => x === l).length));
    check(most < 60, `${tab.name}: no app is told of the same over and over`);
  }
  check(threwIn(D, E).length === 0, "D, E: no page or view threw");

} catch (err) {
  failure = err;
}

if (failure) {
  console.log(`  FAIL ${failure instanceof Failed ? failure.message : `the run stopped: ${failure.message}`}`);
  for (const tab of [A, B, C, D, E]) {
    if (!tab) continue;
    const lines = await page(tab, "[...document.querySelectorAll('#shell-log div')].map((d) => d.textContent)").catch(() => []);
    console.log(`\n  ${tab.name}'s Diagnostics:\n${lines.map((l) => `      ${l}`).join("\n")}`);
  }
  if (errors.length > 0) console.log(`\n  logged as errors by the pages:\n${[...new Set(errors)].map((e) => `      ${e}`).join("\n")}`);
  for (const [who, said] of [["the radio", radioSaid], ["the keeper", keeperSaid]]) {
    if (said.length > 0) console.log(`\n  ${who} said:\n${said.join("").trimEnd().split("\n").map((l) => `      ${l}`).join("\n")}`);
  }
}
await cleanup();
console.log(failure ? "\ne2e: FAILED" : "\ne2e: all checks passed");
process.exit(failure ? 1 : 0);
