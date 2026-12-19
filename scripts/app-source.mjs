// Read an app's source directory into the input for `authorBundle`. Used by both the
// builder and smoke.mjs, so the test signs exactly what the builder would.
//
// An app is a directory with an `app.json`. Paths in it are relative to it; only `app` and
// `api` are required:
//
//   app           the install label (also its fs and signing scope)
//   api           the shell contract version (browser/app-api.js `APP_API`)
//   name, version, description   shown on its row in the shell
//   protocols     protocol ids it claims; default: [app]. Also given to the guest as
//                 `APP.protocols`
//   services      local service ids it claims, which other apps on the node may call;
//                 default: none
//   requires      what its guest may reach: `_net`, `identity`, `fs`, `timer`, or a service
//                 id another app claims; default: ["_net"]
//   guest         guest source files, concatenated in order after seedkernel's op-frame
//                 and guest-lib's `PRELUDE`. Default: the room pipe (assembly/guest-lib)
//   ui            its view, an HTML page; omit for no UI. Linked CSS/JS is inlined
//                 (`readView`)
//   modules       pure wasm modules by name, each a built `.wasm`
//   boot          true for a shell boot bundle, loaded by pin rather than installed

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isHostService } from "seedkernel-wasm/bundle";
import { NET_PROTO, appFacts } from "../browser/app-api.js";

/** Allowed labels. The label names the bundle file, so it must be filename-safe. */
const APP_LABEL = /^[A-Za-z0-9_-]{1,64}$/;

/** Read as LF: these bytes are signed, and must not depend on the checkout's line endings. */
const lf = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

/** browser/bytes.js as a plain script, in front of every app's guest and of view-lib/app.js. */
const BYTES = lf(join(dirname(fileURLToPath(import.meta.url)), "../browser/bytes.js")).replace(/^export /gm, "");

/** A file from assembly/guest-lib. */
const GUEST_LIB = join(dirname(fileURLToPath(import.meta.url)), "../assembly/guest-lib");
export const guestLib = (name) => lf(join(GUEST_LIB, name));

/** What every app's guest stands on, after `BYTES` and before its own files: the network, fs,
 *  then the node's context and the entrypoints. A boot bundle's guest is its files alone. */
const PRELUDE = ["net.js", "base.js", "context.js"];

/** The view at `rel` as one self-contained page. A view runs from a blob: URL with nothing
 *  beside it to fetch, so stylesheets (`<link rel="stylesheet">`) and scripts (`<script src>`)
 *  are inlined. Each must be a relative path (a sibling file, or assembly/view-lib). `text`
 *  reads an app file as LF text. */
function readView(rel, text) {
  const beside = (ref, close) => {
    if (/^([a-z][a-z0-9+.-]*:|\/)/i.test(ref))
      throw new Error(`${rel}: "${ref}" must be a file named by its path from the view, which is all a view can carry`);
    const body = text(join(dirname(rel), ref));
    // The inlined text must not contain its own closing tag.
    if (body.toLowerCase().includes(close))
      throw new Error(`${rel}: ${ref} contains "${close}", which would end it early inside the page`);
    return body.endsWith("\n") ? body : body + "\n";
  };
  return text(rel)
    .replace(/<link\b[^>]*>/gi, (tag) => {
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
      if (!/\brel\s*=\s*["']stylesheet["']/i.test(tag) || !href) return tag;
      return `<style>\n${beside(href, "</style")}</style>`;
    })
    .replace(/<script\b([^>]*?)\s*\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
      (tag, before, src, after) => `<script${before}${after}>\n${src.endsWith("view-lib/app.js") ? BYTES : ""}${beside(src, "</script")}</script>`);
}

/** Everything `authorBundle` needs for the app in `appDir` except `version` (the author's
 *  count), plus `boot`. `guestOpFraming` comes from seedkernel-wasm/bundle-author. */
export async function readAppSource(appDir, guestOpFraming) {
  const text = (rel) => lf(join(appDir, rel));
  const app = JSON.parse(text("app.json"));
  if (typeof app.app !== "string" || !APP_LABEL.test(app.app))
    throw new Error(`${appDir}/app.json: "app" must be 1-64 chars of [A-Za-z0-9_-]`);
  if (app.guest !== undefined && (!Array.isArray(app.guest) || app.guest.length === 0))
    throw new Error(`${appDir}/app.json: "guest" must list the guest's source files, or be left out for the room pipe`);
  const protocols = app.protocols ?? [app.app];
  const modules = Object.entries(app.modules ?? {})
    .map(([name, rel]) => ({ name, wasm: new Uint8Array(readFileSync(join(appDir, rel))) }));
  const guest = [...(app.boot ? [] : [BYTES, ...PRELUDE.map(guestLib)]),
    ...(app.guest ? app.guest.map(text) : [guestLib("room-pipe.js")])];

  const source = {
    boot: app.boot === true,
    app: app.app,
    protocols,
    ...(app.services ? { services: app.services } : {}),
    modules,
    guestSource: [guestOpFraming(), ...guest].join("\n"),
    guestRequires: app.requires ?? [NET_PROTO],
    guestConfig: {
      // The guest receives its config (`APP`) but not the manifest, so repeat the claims here.
      protocols,
      // What the shell reads (`appFacts`) lives in the signed manifest, so the app's name and
      // view are signed by the same key as its code.
      shell: {
        api: app.api,
        name: app.name ?? app.app,
        version: app.version ?? "",
        description: app.description ?? "",
        ...(app.ui ? { ui: readView(app.ui, text) } : {}),
      },
    },
  };
  // Refuse to sign what the shell would refuse to run.
  appFacts({ app: source.app, protocols: source.protocols, services: source.services,
    guest: { requires: source.guestRequires, config: source.guestConfig } }, isHostService);
  return source;
}
