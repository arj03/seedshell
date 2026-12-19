// A complete guest for apps whose state lives in the view: a pipe scoped to rooms. The guest
// decides what the view can't be trusted to: who a frame goes to, and whether an incoming
// frame comes from a member of the room it names. An app that names no guest gets this one
// (after net.js and context.js). The view side is assembly/view-lib/app.js.
//
// Apps needing more can list their own guest after this file and wrap `pipePeer` /
// `pipeView`, as jam does.

/** The protocol pipe frames use: the app's first claimed protocol. */
const PIPE_PROTO = APP.protocols[0];

/** A wire frame is `[room 32][body]`. The pipe reads only the room; the body is the view's.
 *  The view hands it `{ room, body }`, to cast to every linked member of the room, or
 *  `{ room, to, body }`, to tell one member, ids in hex. */

/** A frame's room id, in hex. */
function roomOf(frame) {
  return toHex(frame.subarray(0, 32));
}

/** Whether a frame's sender is a member of the room it names. Checked on receipt, whatever
 *  the sender's guest did. */
function fromMember(caller, frame) {
  return frame.length >= 32 && inRoom(roomOf(frame), toHex(caller));
}

/** Pass a member's frame to the view as `{ type: "frame", from, room, body }`; drop anyone
 *  else's. */
function pipePeer(caller, frame) {
  if (!fromMember(caller, frame)) return null;
  return { type: "frame", from: toHex(caller), room: roomOf(frame), body: frame.subarray(32) };
}

/** A call from the view: cast to every linked member of the frame's room, or tell one
 *  member. Fire-and-forget; send failures to individual peers are ignored. */
async function pipeView({ room, to, body }) {
  if (!rooms.has(room) || !(body instanceof Uint8Array)) return null;
  const frame = concat([fromHex(room), body]);
  const peers = to === undefined ? linkedIn(room) : inRoom(room, to) ? [to] : [];
  await Promise.all(peers.map((p) => netSend(fromHex(p), PIPE_PROTO, frame).catch(() => {})));
  return null;
}

guest.peer = pipePeer;
guest.view = pipeView;
