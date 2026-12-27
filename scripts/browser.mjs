// A real browser for the tests that need one (e2e.mjs, leaks.mjs): finding it, driving it
// over the DevTools pipe, and serving it the page.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

/** A Chromium-family browser: the one E2E_BROWSER names, else the first usual place that
 *  holds one. They all take the same flags and speak the same DevTools protocol. Says why and
 *  exits, as `test`, when there is none. */
export function findBrowser(test) {
  const env = process.env;
  const candidates = process.platform === "win32" ? [
    join(env["ProgramFiles(x86)"] ?? "", "Microsoft/Edge/Application/msedge.exe"),
    join(env.ProgramFiles ?? "", "Microsoft/Edge/Application/msedge.exe"),
    join(env.ProgramFiles ?? "", "Google/Chrome/Application/chrome.exe"),
    join(env["ProgramFiles(x86)"] ?? "", "Google/Chrome/Application/chrome.exe"),
    join(env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
  ] : process.platform === "darwin" ? [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ] : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
  const found = env.E2E_BROWSER || candidates.find((p) => existsSync(p));
  if (found && existsSync(found)) return found;
  console.error(found
    ? `${test}: E2E_BROWSER names ${found}, which does not exist`
    : `${test}: no Chrome, Edge or Chromium found — set E2E_BROWSER to the path of one`);
  process.exit(2);
}

/** Start the browser at `path`, headless, with its profile in `profile`: its process, `send`
 *  for a DevTools command, and `listeners`, each called with every event.
 *
 *  One JSON message per NUL-terminated chunk, each way. A command names the session (a tab,
 *  or a frame in its own process) it is for; an event names the one it came from. */
export function openBrowser(path, profile, flags) {
  const proc = spawn(path, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`,
    "--no-first-run", "--disable-gpu", ...flags, "about:blank"],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  // A browser that went away is reported by whoever started it, or by the step waiting on it,
  // not by a write to its closed pipe.
  proc.stdio[3].on("error", () => {});
  let nextId = 0;
  const pending = new Map();
  const listeners = [];
  let inbox = Buffer.alloc(0);
  proc.stdio[4].on("data", (chunk) => {
    inbox = Buffer.concat([inbox, chunk]);
    for (let end; (end = inbox.indexOf(0)) >= 0; inbox = inbox.subarray(end + 1)) {
      const m = JSON.parse(inbox.subarray(0, end).toString("utf8"));
      if (m.id === undefined) { for (const l of listeners) l(m); continue; }
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++nextId, { resolve, reject });
    const message = { id: nextId, method, params, ...(sessionId ? { sessionId } : {}) };
    proc.stdio[3].write(JSON.stringify(message) + "\0");
  });
  return { proc, send, listeners };
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };

/** Answer `req` from the directory `dir` with caching off, as `npm run serve` does. */
export function serveFile(dir, req, res) {
  const path = join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!existsSync(path)) { res.writeHead(404).end(); return; }
  const type = MIME[extname(path)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
  res.end(readFileSync(path));
}
