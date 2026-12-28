// The keeper, in real hosts on a real relay: members write in a circle while a keeper is
// linked; then their nodes are replaced by empty ones with the same keys, as a reload does,
// and they get everything back from the keeper alone. Then the keeper restarts from its
// directory and still serves it all.
//
// The keeper is seedkernel's own command line, as the native binary runs it, with keeper.skb
// beside the three apps. The members are seedshell's headless shell (node/shell.mjs
// `hostNode`), their store in memory, which add the keeper as a contact.
//
//   node --test test/keeper.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { verifyBundle } from "seedkernel-wasm/bundle";
import { NodeFs } from "seedkernel-wasm/fs-node";
import { fromHex, hostNode, toHex } from "../node/shell.mjs";
import { sodium, until, appBundle } from "./nodes.mjs";

import { toJson as enc, fromJson as dec } from "../browser/bytes.js";
const APPS = ["persona", "circles", "forum"];
const bundles = await Promise.all(APPS.map((app) => appBundle(app)));
const ROOM = "keeper-test";
const quiet = () => {};

// ── a relay ─────────────────────────────────────────────────────────────────────

const RELAY = fileURLToPath(new URL("../node_modules/seedrelay/server.mjs", import.meta.url));
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const relayProc = spawn(process.execPath, [RELAY, "--port", String(await freePort()),
  "--stun", "off", "--register-rate", "0", "--max-per-room-ip", "64"], { stdio: ["ignore", "pipe", "inherit"] });
const relay = await new Promise((resolve, reject) => {
  let out = "";
  const timer = setTimeout(() => reject(new Error("the relay did not start")), 10000);
  relayProc.stdout.on("data", (d) => {
    out += d;
    const m = /listening on (ws:\/\/[0-9a-f]{64}\.[0-9a-f]{64}@127\.0\.0\.1:\d+)/.exec(out);
    if (m) { clearTimeout(timer); resolve(m[1]); }
  });
});
relayProc.stdout.resume();

const work = mkdtempSync(join(tmpdir(), "seedshell-keeper-"));
const open = new Set();
after(async () => {
  for (const n of open) await n.close();
  relayProc.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
});

// ── members ─────────────────────────────────────────────────────────────────────

/** A member: the three apps in a headless shell, its store in memory, in `rooms`, with the
 *  keeper `box` as a contact. Started again with the same `identity`, it is the same peer and
 *  persona, holding nothing. */
async function member(name, box, { identity = sodium.crypto_sign_keypair(), rooms = [ROOM] } = {}) {
  const node = await hostNode({ sodium, identity, relay, rooms, bundles, say: quiet });
  node.addContact(box.key, fromHex(box.secret));
  const call = async (label, request) => {
    const a = dec(await node.invoke(label, "ui", enc(request)));
    if (!a.ok) throw new Error(`${name}: ${a.error}`);
    return a;
  };
  const m = {
    name, identity, me: node.key,
    // It opens a space or a thread as the view does: news of it is asked for, and drawn as it
    // comes.
    forum: async (request) => {
      if (["open", "thread"].includes(request.op)) await call("forum", { ...request, op: "catchUp" });
      return await call("forum", request);
    },
    circles: async (request) => (await call("circles", request)).state,
    nick: (nick) => call("persona", { op: "profile", nick }),
    linked: async () => [...(await m.circles({ op: "state" })).linked].sort(),
    /** What this member's persona app calls each peer key, as the shell asks it. */
    names: async () => dec(await node.invoke("persona", "names")),
    close: async () => { open.delete(m); node.close(); },
  };
  open.add(m);
  return m;
}

// ── the keeper ──────────────────────────────────────────────────────────────────

const LOADER = join(dirname(fileURLToPath(import.meta.resolve("seedkernel-wasm/shell-node"))),
  "loader-node.js");
const at = (name) => join(work, name);
const keeperSkb = await appBundle("keeper");
[...bundles, keeperSkb].forEach((skb, i) => writeFileSync(at(`${[...APPS, "keeper"][i]}.skb`), skb));
writeFileSync(at("policy.json"),
  JSON.stringify({ authors: [toHex(verifyBundle(sodium, keeperSkb).author)] }));
writeFileSync(at("transport.json"),
  JSON.stringify({ linkIdleTimeoutMs: 0, requestTimeoutMs: 4000 }));

/** seedkernel's command line, with `stdin`: what it printed so far is in `said`. */
function seedkernel(args, stdin = "") {
  const p = spawn(process.execPath, [LOADER, ...args], { stdio: ["pipe", "pipe", "pipe"] });
  p.said = "";
  for (const out of [p.stdout, p.stderr]) out.on("data", (d) => { p.said += d; });
  p.gone = new Promise((done) => p.on("exit", done));
  p.stdin.end(stdin);
  return p;
}

/** The keeper `name`, storing under that name. Started again, it is the same peer, holding the
 *  same data. */
async function keeperAt(name) {
  const dir = at(`${name}-data`);
  const p = seedkernel(["--policy", at("policy.json"), "--dir", dir, "--key", at(`${name}.key`),
    "--relay", relay, "--transport-config", at("transport.json"), "--op", "start",
    "--bundle", [...APPS, "keeper"].map((app) => at(`${app}.skb`)).join()]);
  const box = { close: async () => { open.delete(box); p.kill(); await p.gone; } };
  open.add(box);
  await until(() => {
    if (p.exitCode !== null) throw new Error(`the keeper stopped: ${p.said}`);
    return /^serving/m.test(p.said);
  }, 20000, `the keeper to stand: ${p.said}`);
  box.key = /^seedkernel-shell ([0-9a-f]{64})/m.exec(p.said)[1];
  box.secret = /contact ([0-9a-f]{64})/.exec(p.said)[1];
  /** An op to one of its apps as it runs, as its operator sends one. */
  box.op = async (app, op, stdin) => {
    const sent = seedkernel(["--dir", dir, "--op", op, "--app", app], stdin);
    await sent.gone;
    try { return JSON.parse(sent.said); } catch { throw new Error(`${app}: ${sent.said}`); }
  };
  /** What a user does in the page: a call of `app`'s view. */
  const call = async (app, request) => {
    const a = await box.op(app, "ui", JSON.stringify(request));
    if (!a.ok) throw new Error(`${app}: ${a.error}`);
    return a;
  };
  box.nick = (nick) => call("persona", { op: "profile", nick });
  box.join = (code) => call("circles", { op: "knock", code });
  box.circles = async () => (await call("circles", { op: "state" })).state.circles;
  /** Have it keep every circle's posts, and answer what it holds of each. */
  box.keep = async () => (await call("forum", { op: "keep" })).spaces;
  return box;
}

/** `by`, a member, lets in whoever with peer key `key` asked to join `circle`. */
async function letIn(by, circle, key) {
  const asked = async () => (await by.circles({ op: "state" })).circles.find((c) => c.id === circle)?.requests.find((r) => r.key === key);
  await until(asked, 20000, `${by.name} hears ${key.slice(0, 8)} ask to join`);
  await by.circles({ op: "accept", circle, knock: (await asked()).knock });
}
const titles = (open) => open.threads.map((t) => t.title).sort();
const topics = (n) => Array.from({ length: n }, (_, i) => `topic ${i + 1}`);

test("members get a circle and its forum back from the keeper alone, and again once it restarts", async () => {
  let box = await keeperAt("keeper");
  await box.nick("keeper");
  await box.keep();
  const ann = await member("ann", box), bob = await member("bob", box);
  await ann.nick("ann");
  await bob.nick("bob");
  await until(async () => (await ann.linked()).length === 2 && (await bob.linked()).length === 2, 30000, "everyone linked on the relay");
  // The keeper is a persona of its own key, and members know it by its nick.
  await until(async () => (await ann.names())[box.key] === "keeper", 20000, "ann names the keeper by its nick");

  // Ann makes a circle. Bob and the keeper ask to join it with its code, as anyone does, and
  // Ann lets them in.
  const { id: circle, code } = (await ann.circles({ op: "create", name: "club" })).circles[0];
  await bob.circles({ op: "knock", code });
  await box.join(code);
  await letIn(ann, circle, bob.me);
  await letIn(ann, circle, box.key);
  await until(async () => (await box.circles()).some((c) => c.id === circle && c.in && c.members.length === 3), 20000, "the keeper is in the circle");
  const space = "02" + circle;
  await until(async () => (await bob.forum({ op: "spaces" })).spaces.some((s) => s.context === space), 20000, "bob has the circle");

  // They write: twelve threads by Ann, more than a member reads at first, and Bob's reply.
  for (const t of topics(12)) await ann.forum({ op: "start", space, title: t, text: `about ${t}` });
  await until(async () => titles(await bob.forum({ op: "open", space })).includes("topic 12"), 20000, "bob reads ann's newest");
  const newest = (await bob.forum({ op: "open", space })).threads.find((t) => t.title === "topic 12").thread;
  const start = (await bob.forum({ op: "thread", space, thread: newest })).posts[0];
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...new Uint8Array(400).fill(7)]);
  await bob.forum({ op: "reply", space, thread: newest, parent: start.link, text: "count me in", image: jpeg });
  await until(async () => {
    const [h] = await box.keep();
    return h.trees === 2 && h.posts === 13 && !h.lacking && h.images === 1;
  }, 20000, "the keeper holds both trees whole");
  // The keeper writes in no space, and keeps nothing of the room.
  assert.deepEqual((await box.keep()).map((s) => s.space), [space]);
  const named = { [box.key]: "keeper", [ann.me]: "ann", [bob.me]: "bob" };
  await until(async () => {
    const { version, ...nicks } = await box.op("persona", "names");
    return Object.entries(named).every(([key, nick]) => nicks[key] === nick);
  }, 20000, "it holds every member's persona");

  // Both lose everything, as a reload does, and are gone while Ann comes back alone.
  await ann.close();
  await bob.close();
  const ann2 = await member("ann", box, ann);
  assert.equal(ann2.me, ann.me);
  await until(async () => (await ann2.linked()).join() === box.key, 30000, "ann, reloaded, is linked to the keeper alone");
  await until(async () => (await ann2.circles({ op: "state" })).circles.some((c) => c.id === circle && c.rank === 2), 20000, "ann learns her circle again from the keeper");
  await until(async () => (await ann2.forum({ op: "spaces" })).spaces.some((s) => s.context === space), 20000, "the forum offers it");
  // Her own tree is read whole, as a member's own always is.
  let opened;
  const opens = async (n, threads, unread) => await until(async () => {
    opened = await n.forum({ op: "open", space });
    const { length } = opened.threads.filter((t) => t.title !== "(its text is not here yet)");
    return length === threads && opened.unread === unread;
  }, 20000, `${n.name} has read ${threads} threads`);
  await opens(ann2, 12, 0);
  assert.deepEqual(titles(opened), topics(12).sort());
  const texts = async (n) => (await n.forum({ op: "thread", space, thread: newest })).posts.map((p) => p.text).join();
  await until(async () => (await texts(ann2)) === "topic 12\nabout topic 12,count me in", 20000, "and bob's reply");
  // Her own tree came back whole, so she writes on in it.
  await ann2.forum({ op: "start", space, title: "after the reload", text: "all here" });
  await until(async () => {
    const [h] = await box.keep();
    return h.posts === 14 && !h.lacking;
  }, 20000, "the keeper takes her new thread");

  // The keeper restarts from its directory, with nobody else around, then Bob comes back.
  await ann2.close();
  await box.close();
  const was = box.key;
  box = await keeperAt("keeper");
  assert.equal(box.key, was, "the same peer after a restart");
  const [after] = await box.keep();
  assert.deepEqual([after.space, after.trees, after.posts], [space, 2, 14], "and the same data");
  const bob2 = await member("bob", box, bob);
  await until(async () => (await bob2.linked()).join() === box.key, 30000, "bob, reloaded, is linked to the keeper alone");
  await until(async () => (await bob2.circles({ op: "state" })).circles.some((c) => c.id === circle && c.in && c.members.length === 3), 20000, "bob learns the circle again");
  await until(async () => (await bob2.forum({ op: "spaces" })).spaces.some((s) => s.context === space), 20000, "the forum offers it");
  await opens(bob2, 10, 3);             // another member's tree is read newest ten first, as ever
  await bob2.forum({ op: "all", space });
  await opens(bob2, 13, 0);
  assert.deepEqual(titles(opened), [...topics(12), "after the reload"].sort());
  await until(async () => (await texts(bob2)).endsWith(",count me in"), 20000, "bob has his reply");
  const mine = (await bob2.forum({ op: "thread", space, thread: newest })).posts[1];
  // The image his reply shows came with nothing he read: shown, it is fetched from the keeper,
  // which fetched it when it kept the space.
  assert.deepEqual((await bob2.forum({ op: "image", space, thread: newest, hash: mine.image.hash })).image, jpeg);
  // His own reply came back whole too: he edits it.
  await bob2.forum({ op: "edit", space, thread: newest, link: mine.link, text: "count me in, twice" });
  assert.equal((await bob2.forum({ op: "thread", space, thread: newest })).posts[1].text, "count me in, twice");
});

test("a keeper forwards a knock kept while every member was away", async () => {
  const box = await keeperAt("knocks"), rooms = [];
  const ann = await member("ann-k", box, { rooms });
  await until(async () => (await ann.linked()).includes(box.key), 30000, "ann and the keeper are linked");
  const { id: circle, code } = (await ann.circles({ op: "create", name: "waiting" })).circles[0];
  await box.join(code);
  await letIn(ann, circle, box.key);
  await until(async () => (await box.circles()).some((c) => c.id === circle && c.in && c.members.length === 2), 20000, "the keeper is in");
  await ann.close();

  // Bob knocks while Ann is gone: the keeper is the only member online and keeps it. They are
  // in no room, so neither ever links to the other.
  const bob = await member("bob-k", box, { rooms });
  await until(async () => (await bob.linked()).includes(box.key), 30000, "bob and the keeper are linked");
  await bob.circles({ op: "knock", code });

  // Ann comes back on a fresh node, gets her circle and the held knock from the keeper alone,
  // and lets Bob in.
  const ann2 = await member("ann-k2", box, { identity: ann.identity, rooms });
  await until(async () => (await ann2.linked()).includes(box.key), 30000, "ann2 and the keeper are linked");
  const heard = async () => (await ann2.circles({ op: "refresh" })).circles.find((c) => c.id === circle)?.requests.find((r) => r.key === bob.me);
  await until(heard, 20000, "ann2 gets bob's knock from the keeper");
  await ann2.circles({ op: "accept", circle, knock: (await heard()).knock });
  await until(async () => (await bob.circles({ op: "refresh" })).circles.some((c) => c.id === circle && c.in), 20000, "bob is let in");
});

test("a node started again has its nick in the context, though nothing changed", async () => {
  const dir = mkdtempSync(join(work, "nick-")), identity = sodium.crypto_sign_keypair();
  let nick = null;
  const start = async () => {
    const n = await hostNode({
      sodium, identity, relay, rooms: ["nick-test"], bundles: [bundles[0]], fs: new NodeFs(dir), say: quiet,
      onRender: (label, bytes) => { const m = dec(bytes); if (m.type === "context") nick = m.nick; },
    });
    open.add(n);
    return n;
  };
  const first = await start();
  await first.invoke("persona", "ui", enc({ op: "profile", nick: "ann" }));
  await until(() => nick === "ann", 8000, "the nick set is in the context");
  open.delete(first);
  await first.close();
  nick = null;
  await start();
  await until(() => nick === "ann", 8000, "and is there again after a restart");
});
