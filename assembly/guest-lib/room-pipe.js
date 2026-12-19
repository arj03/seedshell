// A complete guest for apps whose state lives in the view: a pipe scoped to rooms. The guest
// decides what the view can't be trusted to: who a message goes to, and whether an incoming
// one comes from a member of the room it names. An app that names no guest gets this one
// (after net.js and context.js). The view side is assembly/view-lib/app.js.
//
// On the wire a message is `{ room, msg }` (`toJson`, bytes.js), the room by its id in hex.
// The pipe reads only the room; `msg`, an object, is the view's. An app needing more can
// list its own guest after this file, and wrap `guest.peer` or `guest.view`.

/** The protocol the pipe speaks: the app's first claimed protocol. */
const PIPE_PROTO = APP.protocols[0];

/** Pass a member's message to the view as `{ type: "frame", from, room, msg }`, and drop
 *  anyone else's, whatever its sender's guest did. It stays in `msg`, so none can pass for
 *  another render. */
guest.peer = (caller, frame) => {
  const { room, msg } = peerJson(frame) ?? {}, from = toHex(caller);
  return inRoom(room, from) && msg && typeof msg === "object" ? { type: "frame", from, room, msg } : null;
};

/** A call from the view: `{ room, msg }` goes to every linked member of the room, and
 *  `{ room, to, msg }` to one member. Fire-and-forget; failures to send are ignored. */
guest.view = async ({ room, to, msg }) => {
  if (!rooms.has(room)) return null;
  const frame = toJson({ room, msg });
  const peers = to === undefined ? linkedIn(room) : inRoom(room, to) ? [to] : [];
  await Promise.all(peers.map((p) => netSend(fromHex(p), PIPE_PROTO, frame).catch(() => {})));
  return null;
};
