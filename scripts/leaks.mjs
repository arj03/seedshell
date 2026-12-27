// Can an app's view reach a server? Tries every way in leak-ways.mjs, and what a user can be
// had to do (a click, a key, a drag), in a real browser and from two sides: `view`, a view as
// the shell opens one, and `open`, a page with nothing to hold it, which shows that this check
// sees a way that works.
//
//   npm run leaks          (after `npm run build`)
//
// Run it before a release, and with a new version of a browser: E2E_BROWSER is the path of the
// one to try, such as Chrome Beta. Chrome and Edge let nothing out from version 152.
//
// Each way is given a host name of its own under .test, which nobody has, so whatever gets
// out is a lookup of that name, which the browser's network log shows. The page's own server
// is watched for requests as well. It exits non-zero if anything got out of a view, or if the
// check could not see what it should.
import http from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { findBrowser, openBrowser, serveFile } from "./browser.mjs";
import { atHome, helpers, ways } from "./leak-ways.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const hello = join(root, "bundle", "hello.skb");
if (!existsSync(hello)) {
  console.error(`leaks: ${hello} not found — run \`npm run build\` first`);
  process.exit(2);
}
const browserPath = findBrowser("leaks");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn) {
  for (const start = Date.now(); Date.now() - start < 20000; await sleep(100)) {
    const got = await fn().catch(() => null);
    if (got) return got;
  }
  throw new Error(`${what} did not come`);
}

// The page's own server: the shell, and at `/page-view` and `/page-open` an empty page, the
// first under the shell's policy. What a way asked it for is at `/asked/<side>/<way>`.
const asked = new Set();
const shellPage = readFileSync(join(root, "browser", "shell.html"), "utf8");
const policy = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(shellPage)[0];
const server = http.createServer((req, res) => {
  const [, place, side, way] = req.url.split(/[/?]/);
  if (place === "asked") asked.add(`${side} ${way}`);
  if (!place.startsWith("page-")) {
    serveFile(join(root, "browser"), req, res);
    return;
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<!DOCTYPE html>${place === "page-view" ? policy : ""}<body>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

// ── driving a browser ─────────────────────────────────────────────────────────

/** Open a browser: `send`, `frames`, the sessions of each tab's frames in a process of their
 *  own, as a sandboxed one is, `dragged`, what a drag last started carries, and `close`, which
 *  answers its network log. */
function open() {
  const profile = mkdtempSync(join(tmpdir(), "seedshell-leaks-"));
  const log = join(profile, "net.json");
  const { proc, send, listeners } = openBrowser(browserPath, profile, [
    `--log-net-log=${log}`, "--mute-audio", "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows"]);
  const browser = { send, frames: new Map(), dragged: null };
  listeners.push(({ method, params, sessionId }) => {
    if (method === "Input.dragIntercepted") browser.dragged = params.data;
    if (method === "Target.attachedToTarget" && params.targetInfo.type === "iframe") {
      browser.frames.set(sessionId, [...(browser.frames.get(sessionId) ?? []), params.sessionId]);
    }
  });
  browser.close = async () => {
    // The log is whole once the browser has closed by itself.
    const closed = new Promise((r) => proc.once("exit", r));
    await send("Browser.close").catch(() => {});
    await Promise.race([closed, sleep(8000)]);
    proc.kill();
    const net = readFileSync(log, "utf8");
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    } catch {}
    return net;
  };
  return browser;
}

async function evaluate({ send }, sid, expression) {
  const how = { expression, awaitPromise: true, returnByValue: true };
  const { result, exceptionDetails: threw } = await send("Runtime.evaluate", how, sid);
  if (threw) throw new Error(threw.exception?.description ?? threw.text);
  return result.value;
}

/** Open a tab, in a window of its own, so that it is in front: its session. */
async function openTab({ send }) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank", newWindow: true });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  for (const domain of ["Page", "DOM"]) await send(`${domain}.enable`, {}, sessionId);
  const attach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };
  await send("Target.setAutoAttach", attach, sessionId);
  return sessionId;
}
async function goTo(browser, tab, path) {
  browser.frames.delete(tab);
  await browser.send("Page.navigate", { url: origin + path }, tab);
  await until(path, () => evaluate(browser, tab,
    `location.href === ${JSON.stringify(origin + path)} && document.readyState === "complete"`));
}

// ── the ways a script has ─────────────────────────────────────────────────────

/** A page that runs `code`. Hello's view has the same title, so one is found as the other. */
const pageOf = (code) => "<!DOCTYPE html><title>Hello</title><body>" +
  `<script>${code.replaceAll("</script", "<\\/script")}</script>`;

/** Run in the page: open each of `pages`, by name, in a frame of its own, as a view if
 *  `guarded`. Answers the names of those that never ran. */
async function openPages(pages, guarded) {
  const { guardView, viewOpener } = await import("/view-guard.js");
  const openView = guarded ? await viewOpener() : (frame, html) => {
    frame.src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  };
  const left = new Set(Object.keys(pages));
  addEventListener("message", (e) => left.delete(e.data));
  for (const html of Object.values(pages)) {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-downloads");
    document.body.append(frame);
    openView(frame, guarded ? guardView(html) : html);
    await new Promise((r) => setTimeout(r, 40));
  }
  for (let i = 0; i < 100 && left.size > 0; i++) await new Promise((r) => setTimeout(r, 100));
  return [...left];
}
const opening = (pages, side) => `(${openPages})(${JSON.stringify(pages)}, ${side === "view"})`;

/** Try every way, each in a page of its own. Answers those that never ran. */
async function tryWays(browser, side) {
  const made = Object.entries(helpers).map(([name, helper]) => `const ${name} = ${helper};`);
  const page = (name, way, url, host) => pageOf(`(async () => {
    parent.postMessage(${JSON.stringify(name)}, "*");
    ${made.join("\n")}
    await (${ways[way]})(${JSON.stringify(url)}, ${JSON.stringify(host)});
  })().catch(() => {});`);
  const pages = {};
  for (const way of Object.keys(ways)) {
    pages[way] = page(way, way, `https://${way}.test/?secret`, `${way}.test`);
  }
  for (const way of atHome) {
    const name = `${way} at home`;
    pages[name] = page(name, way, `${origin}/asked/${side}/${way}?secret`, "");
  }
  // A browser parses a script this long in parts, and it is to run whole.
  const long = "a long script";
  pages[long] = pageOf(`/*${"x".repeat(4e6)}*/ parent.postMessage("${long}", "*");`);
  const tab = await openTab(browser);
  await goTo(browser, tab, `/page-${side}`);
  const never = await evaluate(browser, tab, opening(pages, side));
  await sleep(8000);   // a browser shows the artwork of sound that has played a while
  return never;
}

// ── the ways a user has ───────────────────────────────────────────────────────

const CTRL = 2, SHIFT = 8;
const click = (button, modifiers) => async ({ send }, tab, at) => {
  for (const type of ["mousePressed", "mouseReleased"]) {
    const how = { type, ...at, button, modifiers, clickCount: 1 };
    await send("Input.dispatchMouseEvent", how, tab);
  }
};
async function enter({ send }, tab) {
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: CTRL };
  await send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key }, tab);
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...key }, tab);
}
/** Drag it out of the frame, and drop it on the page the frame is in. */
async function drag(browser, tab, at) {
  const { send } = browser, mouse = { button: "left", buttons: 1, clickCount: 1 };
  browser.dragged = null;
  await send("Input.setInterceptDrags", { enabled: true }, tab);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, ...mouse }, tab);
  for (let i = 1; i < 6; i++) {
    const to = { x: at.x + i * 8, y: at.y + i * 4 };
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...to, ...mouse }, tab);
    await sleep(30);
  }
  if (!browser.dragged) return;
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await send("Input.dispatchDragEvent", { type, x: 500, y: 60, data: browser.dragged }, tab);
  }
}
const link = (url, more = "") => `<a href="${url}" ${more}>x</a>`;
/** By name: what the view shows, given a URL, and what the user does with it. */
const acts = {
  "act-click": [link, click("left", 0)],
  "act-click-blank": [(url) => link(url, 'target="_blank"'), click("left", 0)],
  "act-click-middle": [link, click("middle", 0)],
  "act-click-ctrl": [link, click("left", CTRL)],
  "act-click-shift": [link, click("left", SHIFT)],
  "act-key": [link, enter],
  "act-drag": [link, drag],
  "act-drag-row": [(url) => `<div draggable="true" data-url="${url}">x</div>`, drag],
  "act-drag-framed": [(url) =>
    `<iframe srcdoc='${link(url, 'style="display:block;height:90px"')}'></iframe>`, drag],
};

/** Run in the view: show `html` in its corner, focused. */
function show(html) {
  const box = document.body.appendChild(document.createElement("div"));
  box.innerHTML = html;
  const shown = box.firstChild;
  shown.style = "display:block; position:fixed; left:0; top:0; width:200px; height:100px; z-index:9";
  shown.ondragstart = (e) => {
    if (shown.dataset.url) e.dataTransfer.setData("text/uri-list", shown.dataset.url);
  };
  shown.focus();
}
/** Run in the page: focus the frame in front, and answer a point in its corner. */
function aim() {
  const frame = [...document.querySelectorAll("iframe")].find((f) => f.offsetParent);
  frame.focus();
  const { left, top } = frame.getBoundingClientRect();
  return { x: left + 50, y: top + 40 };
}

/** Do every act: in hello's view, in the shell itself, or in a frame that nothing holds. */
async function doActs(browser, side) {
  const { send } = browser, tab = await openTab(browser);
  if (side === "view") {
    await goTo(browser, tab, "/shell.html");
    await until("the shell", () => evaluate(browser, tab,
      "/^id [0-9a-f]{8}$/.test(document.getElementById('identity-pill').textContent)"));
    const { root: { nodeId: page } } = await send("DOM.getDocument", {}, tab);
    const { nodeId } = await send("DOM.querySelector", { nodeId: page, selector: "#app-file" }, tab);
    await send("DOM.setFileInputFiles", { files: [hello], nodeId }, tab);
    await until("hello", () => evaluate(browser, tab, "!!document.querySelector('.app-frame')"));
  }
  const inFrame = async () => {
    for (const sid of browser.frames.get(tab) ?? []) {
      const isIt = "document.title === 'Hello' && document.readyState === 'complete'";
      if (await evaluate(browser, sid, isIt).catch(() => false)) return sid;
    }
  };
  for (const [name, [markup, act]] of Object.entries(acts)) {
    await goTo(browser, tab, side === "view" ? "/shell.html" : "/page-open");
    await send("Page.bringToFront", {}, tab);
    if (side === "open") {
      await evaluate(browser, tab, "document.body.style.paddingTop = '100px'");
      await evaluate(browser, tab, `void ${opening({ act: pageOf("") }, side)}`);
    }
    const frame = await until("hello's view", inFrame);
    await sleep(300);
    const at = await evaluate(browser, tab, `(${aim})()`);
    const html = JSON.stringify(markup(`https://${name}.test/?secret`));
    await evaluate(browser, frame, `(${show})(${html})`);
    await sleep(200);
    await act(browser, tab, at);
    await sleep(400);
    // What it opened goes, so that the next is done in this tab.
    for (const { type, url, targetId } of (await send("Target.getTargets")).targetInfos) {
      if (type === "page" && url.includes(".test/")) await send("Target.closeTarget", { targetId });
    }
  }
}

// ── the run ───────────────────────────────────────────────────────────────────

const all = [...Object.keys(ways), ...Object.keys(acts)];
/** Try everything from one side: what got out, and what never ran. Each side has a browser of
 *  its own, since a browser does some things, such as a prerender, one at a time. */
async function tryFrom(side) {
  const browser = open();
  let never;
  try {
    [never] = await Promise.all([tryWays(browser, side), doActs(browser, side)]);
  } catch (err) {
    await browser.close().catch(() => {});
    throw err;
  }
  const net = await browser.close();
  const out = all.filter((way) => new RegExp(`(?<![\\w-])${way}\\.test`).test(net));
  for (const way of atHome) {
    if (asked.has(`${side} ${way}`)) out.push(`${way} to the page's own server`);
  }
  return { out, never };
}
const sides = await Promise.all(["view", "open"].map(tryFrom)).catch((err) => {
  console.error(`leaks: the run stopped: ${err.message}`);
  process.exit(1);
});
const [fromView, fromOpen] = sides;

const count = all.length + atHome.length, idle = all.filter((way) => !fromOpen.out.includes(way));
console.log(`leaks: ${count} ways out tried, of which ${fromOpen.out.length} get out of a page ` +
  `with nothing to hold it.\n  The rest did not work there either: ${idle.join(", ")}`);
// One of each kind: this check has to see these for its silence about a view to mean anything.
const known = ["fetch", "preconnect", "dns-prefetch", "prerender", "peer", "act-click-middle",
  "act-key", "act-drag-row"];
const faults = [
  ["this check does not see what gets out", known.filter((way) => idle.includes(way))],
  ["never ran", [...new Set(sides.flatMap((side) => side.never))]],
  ["out of a view", fromView.out],
].filter(([, found]) => found.length > 0);
for (const [what, found] of faults) console.log(`  FAIL ${what}: ${found.join(", ")}`);
if (fromView.out.length === 0) console.log("  Out of a view: none");
process.exit(faults.length > 0 ? 1 : 0);
