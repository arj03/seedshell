// Chat's guest: rooms and direct chats, text and images. It holds the chat wire protocol's
// vocabulary and the whole of what chat does with a frame: decide whether a peer's is for
// this node, send its own to the peers it is for, and draw it for the view.
//
// The builder puts guest-lib's prelude in front of it: net.js, the way onto the network,
// base.js, and context.js, the node's context, the rooms a guest reads out of it, and the
// entrypoint that tells its two callers apart (`guest.peer`, `guest.view`).

/** The wire protocol every chat app speaks (§12.10), the one id the app claims, which its
 *  label spells. It names the conversation, not the code: two peers running different
 *  versions, or different authors' chat apps, interoperate because both claim it, and a
 *  frame says only which protocol it is. */
const CHAT = "chat";

/** A chat message on the wire is `toJson`'s (bytes.js): `{ room, text }` to a room, by its id
 *  on the relay, or `{ to, text }` to one peer, by its key, with `image`, a JPEG's bytes, in
 *  place of `text` for a picture. There is no message for a name: what a peer calls itself
 *  is the shell's, and reaches a view in the node's context. */

/** This node's key in hex, which the host writes (seedkernel §12.3). */
const ME = HOST.identity;
const isConv = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
/** A message's content: its text, or its image. */
const contentOf = ({ text, image }) =>
  (image instanceof Uint8Array ? { image } : typeof text === "string" ? { text } : null);

/** What a message from `from` says, for the view, or null when it is not for this node: a
 *  room message from someone in its room, a direct one to this node, or this node's own.
 *  Its conversation is the room, or the other party: `{ type: "said", from, conv, text }`,
 *  or `image` in place of `text`. The decision is made here, on the receiving side,
 *  whatever the sender's guest chose to send. */
function said(from, m) {
  const content = m && contentOf(m);
  if (!content) return null;
  let conv;
  if (isConv(m.room) && (from === ME || inRoom(m.room, from))) conv = m.room;
  else if (isConv(m.to) && from === ME) conv = m.to;
  else if (m.to === ME) conv = from;
  else return null;
  return { type: "said", from, conv, ...content };
}

/** A PEER's message is drawn when it is for this node. */
guest.peer = (caller, frame) => said(toHex(caller), peerJson(frame));

/** The VIEW hands a message for one conversation, a room or a peer: `{ conv, text }`, or
 *  `{ conv, image }`. It goes to the room's linked members, or to the peer, linked or not:
 *  the transport dials a contact it has an address for, and the view asks the shell to make
 *  it one. A peer that cannot be reached is not, and the rest still are. The answer is the
 *  message drawn as this node's own: the local echo. */
guest.view = async ({ conv, ...rest }) => {
  const content = contentOf(rest);
  if (!isConv(conv) || !content) return null;
  const room = rooms.has(conv);
  const m = { [room ? "room" : "to"]: conv, ...content }, frame = toJson(m);
  const send = (p) => netSend(fromHex(p), CHAT, frame).catch(() => {});
  await Promise.all((room ? linkedIn(conv) : [conv]).map(send));
  return said(ME, m);
};
