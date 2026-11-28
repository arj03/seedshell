// Shared guest source for guests whose frames are addressed to rooms: tracks the rooms and
// linked peers from the context, forwards the context to the view, and provides the
// entrypoint, which dispatches to `guest.peer`, `guest.view` and `guest.boot`. Listed
// after net.js in an app.json's `guest`.

const EMPTY = new Uint8Array(0);

/** The shell's ops into a guest (browser/app-api.js). */
const OP_CONTEXT = "ctx";
const OP_UI = "ui";
const OP_BOOT = "boot";

/** The render type of the note this app kept with the seed the node booted from,
 *  `[255][note]` (view-lib/app.js `onBoot`). guest-lib's types are 0 (the context), 1 (a
 *  room-pipe frame) and this one, from the top so an app's own can count up from 2. */
const RENDER_BOOT = 255;

/** Joined rooms (room id hex → Set of member keys) and linked peers, from the last context. */
let rooms = new Map();
let linked = [];

/** The `ctx` op: keep the rooms and linked peers, and pass the whole context on to the view
 *  as render type 0, `[0][json]`, so guest and view always see the same context. (A realm has
 *  no TextDecoder, hence the prelude's `utf8Decode`.) */
function setContext(json) {
  const ctx = JSON.parse(utf8Decode(json));
  rooms = new Map(ctx.rooms.map((r) => [r.id, new Set(r.members)]));
  linked = ctx.linked;
  const out = new Uint8Array(1 + json.length);
  out.set(json, 1);
  return out;
}

/** Whether `peer` is a member of the joined room `room` (being linked is not enough). */
function inRoom(room, peer) {
  const members = rooms.get(room);
  return members !== undefined && members.has(peer);
}

/** The linked members of the joined room `room`, as key hex. */
function linkedIn(room) {
  return linked.filter((p) => inRoom(room, p));
}

/** The guest's handlers. Each returns bytes, or `EMPTY` for nothing:
 *
 *    guest.peer(caller, frame)   a peer's frame under a claimed protocol; `caller` is the
 *                                authenticated 32-byte key. To a request, the answer is the
 *                                peer's reply; to a one-way frame, render bytes for the
 *                                view (delivered via the page's onInbound, §12.10).
 *    guest.view(bytes)           a `call` from the app's view. The answer is the call's reply.
 *    guest.boot(note)            the boot note (app-api.js `boot`). The answer is render
 *                                bytes for the view; by default the note as render type
 *                                255, or nothing for an empty one.
 *
 *  Later files in an app's `guest` list can override or wrap these, as jam's does with
 *  room-pipe.js's. */
const guest = {
  peer: () => EMPTY,
  view: () => EMPTY,
  boot: (note) => {
    if (note.length === 0) return EMPTY;
    const out = new Uint8Array(1 + note.length);
    out[0] = RENDER_BOOT;
    out.set(note, 1);
    return out;
  },
};

/** The guest's entrypoints (seedkernel §12.3): a peer's frame, and the shell's ops. An app
 *  that names this file claims no service, so it defines no onApp, and no app reaches it. */
async function onPeer(peer, frame) { return await guest.peer(peer, frame); }

async function onHost(body) {
  const { op, args } = readOp(body);
  if (op === OP_CONTEXT) return setContext(args);
  if (op === OP_UI) return await guest.view(args);
  return op === OP_BOOT ? await guest.boot(args) : EMPTY;
}
