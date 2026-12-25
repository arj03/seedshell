// Guest source in front of every app's guest, after net.js and base.js: keeps the node's
// context, forwards it to the view, and provides the entrypoints, which dispatch to
// `guest.peer`, `guest.view`, `guest.context`, `guest.boot` and `guest.names`.

/** The shell's ops into a guest (browser/app-api.js). */
const OP_CONTEXT = "ctx";
const OP_UI = "ui";
const OP_BOOT = "boot";
const OP_NAMES = "names";

/** What a handler answers, as bytes: an object for the view through `toJson` (bytes.js), so
 *  any of its values may be bytes; bytes, such as a peer's reply, as they are; or nothing. */
const answer = (m) => (m instanceof Uint8Array ? m : m ? toJson(m) : EMPTY);

/** The node's last context (docs/APPS.md): this node's key, the rooms with their members,
 *  linked peers, contacts and nicks, every key in hex. */
let context = { me: HOST.identity, nick: "", rooms: [], linked: [], contacts: [], nicks: {},
  lost: 0 };
/** Joined rooms: room id hex → Set of member keys. */
let rooms = new Map();
/** The linked peers `guest.context` is done with. */
let known = new Set();

/** The `ctx` op: keep the context, tell `guest.context`, and pass the whole context on to
 *  the view as `{ type: "context", ..., caughtUp: true }`. The shell gave the view the same one
 *  as it told this guest, but for that, which says what `guest.context` waited for is in. */
async function setContext(json) {
  context = fromJson(json);
  rooms = new Map(context.rooms.map((r) => [r.id, new Set(r.members)]));
  const { linked } = context, met = linked.filter((p) => !known.has(p));
  for (const p of met) silent.delete(p);
  known = new Set(linked.filter((p) => known.has(p)));
  await guest.context(context, met.map(fromHex));
  // Only now: if that failed, or ran out of time, they are told of again with the next context.
  known = new Set(linked);
  return { type: "context", ...context, caughtUp: true };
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
 *    guest.context(ctx, met)     the context changed, after it is kept; `met` are the peers
 *                                linked since the last one it took, as 32-byte keys. Answers
 *                                nothing.
 *    guest.boot(note)            the boot note (app-api.js `boot`). The answer is a render;
 *                                by default `{ type: "boot", note }`, or nothing for an
 *                                empty one.
 *    guest.names()               for an app serving `names`: `{ [key]: nick }` as UTF-8 JSON.
 *
 *  And `guest.defer`: set, every entrypoint defers (seedkernel §12.2, `__deferred`), so a
 *  guest that waits for a peer's reply holds no queue meanwhile, and the peer's own request
 *  of this node gets in. An app that also serves other apps sets it in its `onApp` too.
 *
 *  Later files in an app's `guest` list can override or wrap these. */
const guest = {
  peer: () => null,
  view: () => null,
  context: () => {},
  boot: (note) => (note.length === 0 ? null : { type: "boot", note }),
  names: () => EMPTY,
  defer: false,
};

/** The guest's entrypoints (seedkernel §12.3): a peer's frame, and the shell's ops. */
async function onPeer(peer, frame) {
  if (guest.defer) globalThis.__deferred = true;
  silent.delete(toHex(peer));
  return answer(await guest.peer(peer, frame));
}

async function onHost(body) {
  if (guest.defer) globalThis.__deferred = true;
  const { op, args } = readOp(body);
  if (op === OP_CONTEXT) return answer(await setContext(args));
  if (op === OP_UI) return answer(await guest.view(fromJson(args)));
  if (op === OP_BOOT) return answer(await guest.boot(args));
  return op === OP_NAMES ? await guest.names() : EMPTY;
}
