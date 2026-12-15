// The keeper: a storage box for circles. An always-on node with no page that joins circles
// like any member and keeps every member's data whole: every writer's lanes of the circle,
// their forum posts in the circle's space and the images those show, each from its start, and
// every member's persona log and profile. It writes nothing but its own persona's record and
// profile. A member whose browser lost what it held gets it back from the keeper alone.
//
//   npm run keeper -- --relay <ws://<relay key>.<secret>@host:port> --room <name>
//                     [--join <circle code>]... [--relay-secret <secret>] [--dir keeper-data]
//                     [--key keeper.key] [--nick keeper] [--every 60]
//
// It runs bundle/persona.skb, circles.skb and forum.skb in the headless shell
// (node/shell.mjs, `hostNode`), storing on disk in `--dir`. Its key, minted on its
// first start, is kept in `--key`, so after a restart it is the same peer, the same persona
// (one of its own key, as a browser with no phrase is), holding the same data. Its nick
// (`--nick`) is what members see it by.
// The room is only where it meets members on the relay; it stores nothing of a room.
//
// It calls each app's `keep` when it starts, before it meets anyone, and then every minute
// (`--every`, in seconds), printing what it holds when that changes.
//
// It joins a circle as anyone does, by asking: `--join` takes a circle's code, which a member
// gives its operator, and the keeper knocks with it, now and on every peer it meets until a
// member lets it in from the Circles view. Nobody can put it in a circle it was not started
// to ask for. Once in, members push to it as they write.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadCrypto } from "seedkernel-wasm";
import { NodeFs } from "seedkernel-wasm/fs-node";
import { hostNode, identityAt, relayAt } from "./shell.mjs";
import { ROOM_NAME_RE } from "../browser/peers.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Installed in this order: persona serves names to the other two, circles serves forum. */
export const KEEPER_APPS = ["persona", "circles", "forum"];
/** How often it catches up on everything, beside what pushes and newly linked peers bring. */
export const KEEP_EVERY_MS = 60_000;

const enc = (v) => new TextEncoder().encode(JSON.stringify(v));
const dec = (b) => JSON.parse(new TextDecoder().decode(b));

/** One round of keeping, on `node` (hostNode's): circles followed whole from every linked
 *  peer, the persona log of every member of every circle asked for, and every circle space's
 *  forum space taken whole. Answers what is held. */
export async function keepOnce(node) {
  const call = async (label, request) => {
    const a = dec(await node.invoke(label, "ui", enc(request)));
    if (!a.ok) throw new Error(`${label}: ${a.error}`);
    return a;
  };
  const { state } = await call("circles", { op: "keep" });
  const ids = [...new Set(state.circles.flatMap((c) => c.members.map((m) => m.id)))];
  const names = await call("persona", { op: "keep", ids });
  const { spaces } = await call("forum", { op: "keep" });
  return {
    circles: state.circles.map((c) => ({ id: c.id, name: c.name, members: c.members.length })),
    members: ids.length,
    personas: names.personas,
    trees: spaces.reduce((n, s) => n + s.trees, 0),
    posts: spaces.reduce((n, s) => n + s.posts, 0),
    images: spaces.reduce((n, s) => n + s.images, 0),
    spaces,
  };
}

/** A line saying what `held` (keepOnce's) is. */
export const holding = (held) =>
  `holds ${held.circles.length} circle(s), ${held.members} member(s), ${held.trees} forum tree(s), ${held.posts} post(s), ${held.images} image(s)`;

/** Ask to join the circles in `codes` (each a circle id and its secret, in hex) that this
 *  keeper is not in yet. */
async function ask(node, codes) {
  if (!codes.length) return;
  const { state } = dec(await node.invoke("circles", "ui", enc({ op: "state" })));
  for (const code of codes) {
    const id = code.slice(0, 64);
    if (state.circles.some((c) => c.id === id && c.in) || state.joining.includes(id)) continue;
    const a = dec(await node.invoke("circles", "ui", enc({ op: "knock", code })));
    if (!a.ok) throw new Error(`circles: ${a.error}`);
  }
}

/** Give the keeper's persona the nick `nick`, unless it has it already. */
async function giveNick(node, nick, say) {
  const s = dec(await node.invoke("persona", "ui", enc({ op: "status" })));
  if (!nick || s.profile?.nick === nick) return;
  const picture = s.profile?.picture ?? "";
  const a = dec(await node.invoke("persona", "ui", enc({ op: "profile", nick, picture })));
  if (!a.ok) say(`persona: ${a.error}`);
}

/** Start a keeper: `bundles` the three apps' .skb bytes in KEEPER_APPS' order, its store on
 *  disk in `dir`, its key `identity` (`identityAt`), with the nick `nick`. It
 *  asks to join the circles `join` names, keeps once before it meets anyone, then every
 *  `everyMs`, and `onHeld` is told what it holds after each round.
 *  Answers `{ key, join, keep, close }`: `join(code)` asks to join one more circle, and
 *  `keep()` runs a round now. */
export async function startKeeper({
  sodium, identity, nick = "keeper", relay, relaySecret = null, room, dir, bundles,
  join: codes = [], everyMs = KEEP_EVERY_MS, onHeld = () => {}, say = console.log,
}) {
  mkdirSync(dir, { recursive: true });
  let running = null, closed = false;
  /** One round at a time: a round asked for while one runs waits for it, then runs. */
  const keep = async (node) => {
    while (running) await running.catch(() => {});
    running = keepOnce(node);
    try {
      const held = await running;
      onHeld(held);
      return held;
    } finally { running = null; }
  };
  const node = await hostNode({
    sodium, identity, relay, relaySecret, rooms: [room], bundles,
    fs: new NodeFs(dir),
    ready: async (n) => {
      await giveNick(n, nick, say);
      await ask(n, codes);
      await keep(n);
    },
    say,
  });
  const timer = setInterval(() => {
    if (!closed) keep(node).catch((err) => say(`keeping: ${err.message}`));
  }, everyMs);
  return {
    key: node.key,
    join: (code) => ask(node, [code]),
    keep: () => keep(node),
    async close() {
      closed = true;
      clearInterval(timer);
      await running?.catch(() => {});
      node.close();
    },
  };
}

// ── the command ───────────────────────────────────────────────────────────────

async function main() {
  function usage(why) {
    if (why) console.error(`keeper: ${why}`);
    console.error("usage: npm run keeper -- --relay <ws://<relay key>.<secret>@host:port> --room <name>\n" +
      "                          [--join <circle code>]... [--relay-secret <secret>] [--dir keeper-data] [--key keeper.key]\n" +
      "                          [--nick keeper] [--every 60]");
    process.exit(2);
  }
  const flags = { relay: null, room: null, "relay-secret": null, dir: "keeper-data", key: "keeper.key", nick: "keeper", every: "60" };
  const codes = [];
  for (let args = process.argv.slice(2), i = 0; i < args.length; i++) {
    const name = args[i].startsWith("--") ? args[i].slice(2) : null;
    if (name === "join" && i + 1 < args.length) {
      const code = args[++i].trim().toLowerCase();
      if (!/^[0-9a-f]{96}$/.test(code)) usage(`${code} is not a circle's code, which is 96 hex digits`);
      codes.push(code);
    } else if (name !== null && Object.hasOwn(flags, name) && i + 1 < args.length) flags[name] = args[++i];
    else usage(`${args[i]} is not something it takes`);
  }
  if (flags.relay === null) usage("--relay names the relay, ws://<relay key>.<secret>@host:port, as it prints it");
  if (flags.room === null) usage("--room names the room it meets members in");
  if (!ROOM_NAME_RE.test(flags.room)) usage("a room's name is 1 to 128 of A-Z a-z 0-9 . _ -");
  const every = Number(flags.every);
  if (!(every >= 1 && every <= 86400)) usage("--every is how many seconds between rounds, 1 to 86400");
  let relay;
  try { relay = relayAt(flags.relay); } catch (err) { usage(err.message); }
  const bundles = KEEPER_APPS.map((label) => {
    const path = join(root, "bundle", `${label}.skb`);
    if (!existsSync(path)) usage(`${path} not found: run \`npm run build\` first`);
    return new Uint8Array(readFileSync(path));
  });

  const sodium = await loadCrypto();
  const dir = resolve(flags.dir);
  let identity;
  try { identity = identityAt(sodium, resolve(flags.key), "keeper's"); }
  catch (err) { usage(err.message); }
  console.log(`the keeper stores in ${dir}`);
  let said = null;
  const keeper = await startKeeper({
    sodium, identity, nick: flags.nick, relay, relaySecret: flags["relay-secret"],
    room: flags.room, dir, bundles, join: codes, everyMs: every * 1000,
    onHeld: (held) => {
      const line = holding(held);
      if (line !== said) console.log((said = line));
    },
  });
  console.log(`the keeper is ${keeper.key}; it keeps a circle once it asked to join (--join) and a member let it in`);

  const stop = () => { void keeper.close().finally(() => process.exit(0)); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
