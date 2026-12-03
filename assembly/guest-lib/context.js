// Shared guest source for guests that live in the node's context: keeps the context, forwards
// it to the view, and provides the entrypoints, which dispatch to `guest.peer`, `guest.view`,
// `guest.context`, `guest.boot` and `guest.names`. Listed after net.js in an app.json's
// `guest`.

/** The shell's ops into a guest (browser/app-api.js). */
const OP_CONTEXT = "ctx";
const OP_UI = "ui";
const OP_BOOT = "boot";
const OP_NAMES = "names";

/** The render type of the note this app kept with the seed the node booted from,
 *  `[255][note]` (view-lib/app.js `onBoot`). guest-lib's types are 0 (the context), 1 (a
 *  room-pipe frame) and this one, from the top so an app's own can count up from 2. */
const RENDER_BOOT = 255;

/** The node's last context (docs/APPS.md): this node's key, the rooms with their members,
 *  linked peers, contacts and nicks, every key in hex. */
let context = { me: HOST.identity, nick: "", rooms: [], linked: [], contacts: [], nicks: {} };
/** Joined rooms: room id hex → Set of member keys. */
let rooms = new Map();

/** The `ctx` op: keep the context, tell `guest.context`, and pass the whole context on to
 *  the view as render type 0, `[0][json]`, so guest and view always see the same context.
 *  (A realm has no TextDecoder, hence the prelude's `utf8Decode`.) */
async function setContext(json) {
  const was = new Set(context.linked);
  context = JSON.parse(utf8Decode(json));
  rooms = new Map(context.rooms.map((r) => [r.id, new Set(r.members)]));
  await guest.context(context, context.linked.filter((p) => !was.has(p)).map(fromHex));
  return concat([[0], json]);
}

/** Whether `peer` is a member of the joined room `room` (being linked is not enough). */
function inRoom(room, peer) {
  const members = rooms.get(room);
  return members !== undefined && members.has(peer);
}

/** The linked members of the joined room `room`, as key hex. */
function linkedIn(room) {
  return context.linked.filter((p) => inRoom(room, p));
}

/** The guest's handlers. Each returns bytes, or `EMPTY` for nothing:
 *
 *    guest.peer(caller, frame)   a peer's frame under a claimed protocol; `caller` is the
 *                                authenticated 32-byte key. To a request, the answer is the
 *                                peer's reply; to a one-way frame, render bytes for the
 *                                view (delivered via the page's onInbound, §12.10).
 *    guest.view(bytes)           a `call` from the app's view. The answer is the call's reply.
 *    guest.context(ctx, met)     the context changed, after it is kept; `met` are the peers
 *                                linked since the last one, as 32-byte keys. Answers nothing.
 *    guest.boot(note)            the boot note (app-api.js `boot`). The answer is render
 *                                bytes for the view; by default the note as render type
 *                                255, or nothing for an empty one.
 *    guest.names()               for an app serving `names`: `{ [key]: nick }` as UTF-8 JSON.
 *
 *  And `guest.defer`: set, every entrypoint defers (seedkernel §12.2, `__deferred`), so a
 *  guest that waits for a peer's reply holds no queue meanwhile, and the peer's own request
 *  of this node gets in. An app that also serves other apps sets it in its `onApp` too.
 *
 *  Later files in an app's `guest` list can override or wrap these, as jam's does with
 *  room-pipe.js's. */
const guest = {
  peer: () => EMPTY,
  view: () => EMPTY,
  context: () => {},
  boot: (note) => (note.length === 0 ? EMPTY : concat([[RENDER_BOOT], note])),
  names: () => EMPTY,
  defer: false,
};

/** The guest's entrypoints (seedkernel §12.3): a peer's frame, and the shell's ops. */
async function onPeer(peer, frame) {
  if (guest.defer) globalThis.__deferred = true;
  return await guest.peer(peer, frame);
}

async function onHost(body) {
  if (guest.defer) globalThis.__deferred = true;
  const { op, args } = readOp(body);
  if (op === OP_CONTEXT) return await setContext(args);
  if (op === OP_UI) return await guest.view(args);
  if (op === OP_BOOT) return await guest.boot(args);
  return op === OP_NAMES ? await guest.names() : EMPTY;
}
