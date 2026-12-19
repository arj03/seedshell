// Notes: the step after hello, an app with a guest of its own that keeps data. Each room's
// notes are kept in the app's fs, so they outlive a reload, and a note goes to the room's
// linked members, who keep it too. A member linking later does not catch up: forum's
// sync.js is where to look for that.
//
// The builder puts guest-lib's prelude in front of this file, which gives it `netSend`,
// `fs`, `toJson`/`fromJson`, `peerJson`, `answerView`, `context`, `inRoom`, `linkedIn` and
// `guest`.

/** The protocol this app claims: its label, as app.json leaves `protocols` out. */
const NOTES = "notes";

/** A room's notes, `[{ by, text }]`, kept as JSON under one fs key per room. */
const keyOf = (room) => `room/${room}`;
async function notesOf(room) {
  const kept = await fs.get(keyOf(room));
  return kept ? fromJson(kept) : [];
}
async function keep(room, note) {
  await fs.put(keyOf(room), toJson([...(await notesOf(room)), note]));
}

/** The view asks `{ room }` for a room's notes or `{ room, text }` to add one, which is
 *  also sent to the room's linked members as the same `{ room, text }`. */
guest.view = (request) => answerView(request, async ({ room, text }) => {
  if (text) {
    await keep(room, { by: context.me, text });
    const frame = toJson({ room, text });
    const send = (p) => netSend(fromHex(p), NOTES, frame).catch(() => {});
    await Promise.all(linkedIn(room).map(send));
  }
  return { notes: await notesOf(room) };
});

/** A peer's note is kept only from a member of the room it names. The answer to a peer's
 *  one-way frame goes to the view: `{ type: "changed", room }`. */
guest.peer = async (caller, frame) => {
  const { room, text } = peerJson(frame) ?? {}, by = toHex(caller);
  if (typeof text !== "string" || !text || !inRoom(room, by)) return null;
  await keep(room, { by, text });
  return { type: "changed", room };
};
