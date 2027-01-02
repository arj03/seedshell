// Guest source in front of every app's guest, after net.js and base.js: keeps the node's
// context, forwards it to the view, and provides the entrypoints, which dispatch to
// `guest.peer`, `guest.view`, `guest.app`, `guest.context`, `guest.boot` and `guest.names`.

/** The shell's ops into a guest (browser/app-api.js), and seedkernel's `wake`. */
const OP_CONTEXT = "ctx";
const OP_NEXT = "next";
const OP_UI = "ui";
const OP_BOOT = "boot";
const OP_NAMES = "names";
const OP_WAKE = "wake";

/** What a handler answers, as bytes: an object for the view through `toJson` (bytes.js), so
 *  any of its values may be bytes; bytes, such as a peer's reply, as they are; or nothing. */
const answer = (m) => (m instanceof Uint8Array ? m : m ? toJson(m) : EMPTY);

/** The node's last context (docs/APPS.md): this node's key, the rooms with their members,
 *  linked peers, contacts and nicks, every key in hex. */
let context = { me: HOST.identity, nick: "", rooms: [], linked: [], contacts: [], nicks: {},
  lost: 0 };
/** Joined rooms: room id hex → Set of member keys. */
let rooms = new Map();
/** What there is to do with each peer, by key in hex: jobs by name, done one a call, in turn.
 *  A peer may have something to say before the shell has told that it is linked. */
const jobs = new Map();
/** Have `job()` done with `peer`: once, however often that is asked for before it is. The last
 *  asked for takes the place of others of its `name`, so that has to say all it is to read. A
 *  job reads a little from that peer and keeps it, and decides nothing. It answers what the view
 *  is to see of that, if anything, and may ask for more to be done. */
function todo(peer, name, job) {
  const hex = toHex(peer);
  if (!jobs.has(hex)) jobs.set(hex, new Map());
  jobs.get(hex).set(name, { job });
}
/** The `next` op: do the first job there is with `peer`. It stays to be done where the peer
 *  does not answer, or the call runs out of time. */
async function next(peer) {
  const hex = toHex(peer);
  if (!jobs.get(hex)?.size) await guest.look(peer);
  const mine = jobs.get(hex), [first] = mine ?? [];
  if (!first) return EMPTY;
  const [name, one] = first;
  asleep.delete(hex);
  let seen = null, failed = null;
  try { seen = await one.job(); } catch (e) { failed = e; }
  if (asleep.has(hex)) throw new Error("no answer");
  // Asked for again meanwhile, it is done again, after the others.
  const again = mine.get(name);
  mine.delete(name);
  if (again !== one) mine.set(name, again);
  if (failed) throw failed;
  return seen ? answer(seen) : u8(1);
}

/** The `ctx` op: keep the context, and tell the guest of it and of each peer newly linked. */
async function setContext(json) {
  const before = context.linked;
  context = fromJson(json);
  rooms = new Map(context.rooms.map((r) => [r.id, new Set(r.members)]));
  for (const p of before) if (!context.linked.includes(p)) jobs.delete(p);
  for (const p of context.linked) if (!before.includes(p)) guest.linked(fromHex(p));
  await guest.context(context);
}

/** Whether `peer` is a member of the joined room `room` (being linked is not enough). */
function inRoom(room, peer) {
  const members = rooms.get(room);
  return members !== undefined && members.has(peer);
}

/** The linked peers' keys. One that does not run this app answers its requests with nothing,
 *  at once. */
const linked = () => context.linked.map(fromHex);

/** The linked members of the joined room `room`, as key hex. */
function linkedIn(room) {
  return context.linked.filter((p) => inRoom(room, p));
}

/** The guest's handlers. What goes to the view is an object, or nothing:
 *
 *    guest.peer(caller, frame)   a peer's frame under a claimed protocol; `caller` is the
 *                                authenticated 32-byte key. To a request, the answer is the
 *                                peer's reply, always bytes; to a one-way frame, a render
 *                                for the view (via the page's onInbound, §12.10), or null.
 *    guest.view(msg)             a `call` from the app's view. The answer is the call's
 *                                reply.
 *    guest.app(ask, app)         another app's call of this one's service, and that app's id. The
 *                                answer goes back to it. Both are JSON.
 *    guest.linked(peer)          a peer is linked, by its 32-byte key: what there is to do
 *                                with it (`todo`).
 *    guest.look(peer)            no job is left with that peer: whether there is more to do
 *                                goes by something else, such as what another app has.
 *    guest.context(ctx)          the context changed, after it is kept. None of these waits
 *                                on a peer.
 *    guest.boot(note)            the boot note (app-api.js `boot`). The answer is a render;
 *                                by default `{ type: "boot", note }`, or nothing for an
 *                                empty one.
 *    guest.wake()                the timer it armed ran out (seedkernel's `timer`).
 *    guest.names()               for an app serving `names`: `{ [key]: nick }` as UTF-8 JSON.
 *
 *  And `guest.defer`: set, every entrypoint defers (seedkernel §12.2, `__deferred`), so a
 *  guest that waits for a peer's reply holds no queue meanwhile, and the peer's own request
 *  of this node gets in.
 *
 *  Later files in an app's `guest` list can override or wrap these. */
const guest = {
  peer: () => null,
  view: () => null,
  app: () => { throw new Error("no such call"); },
  linked: () => {},
  look: () => {},
  context: () => {},
  boot: (note) => (note.length === 0 ? null : { type: "boot", note }),
  wake: () => {},
  names: () => EMPTY,
  defer: false,
};

/** Whether `guest.boot` was called. */
let booted = false;
async function boot(note) {
  const got = await guest.boot(note);
  booted = true;
  return got;
}

/** The guest's entrypoints (seedkernel §12.3): a peer's frame, another app's call, and the
 *  shell's ops. */
async function onPeer(peer, frame) {
  if (guest.defer) globalThis.__deferred = true;
  asleep.delete(toHex(peer));
  return answer(await guest.peer(peer, frame));
}

/** On a node with no shell another app has its part (assembly/keeper-app): `linked` says which
 *  `peers` are, and the version of `names`, and with `meet` to meet them all as if newly
 *  linked; `next` has one thing done with `peer`, and answers whether there was any. */
async function onApp(app, body) {
  if (guest.defer) globalThis.__deferred = true;
  const ask = fromJson(body);
  if (ask.op === "next") return toJson((await next(fromHex(ask.peer))).length > 0);
  if (ask.op !== "linked") return toJson(await guest.app(ask, app));
  if (!booted) await boot(EMPTY);
  if (ask.meet) context.linked = [];
  await setContext(toJson({ ...context, linked: ask.peers, namesVersion: ask.names }));
  return toJson(true);
}

async function onHost(body) {
  if (guest.defer) globalThis.__deferred = true;
  const { op, args } = readOp(body);
  if (op === OP_CONTEXT) return answer(await setContext(args));
  if (op === OP_NEXT) return await next(args);
  if (op === OP_UI) return answer(await guest.view(fromJson(args)));
  if (op === OP_BOOT) return answer(await boot(args));
  if (op === OP_WAKE) return answer(await guest.wake());
  return op === OP_NAMES ? await guest.names() : EMPTY;
}
