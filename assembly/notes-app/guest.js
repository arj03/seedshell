// Notes: the step after hello, an app with a guest of its own that keeps data. Each room's
// notes are kept in the app's fs, so they outlive a reload, and a note goes to the room's
// linked members, who keep it too. A member linking later does not catch up: forum's
// sync.js is where to look for that.
//
// The builder puts guest-lib's prelude in front of this file, which gives it `netSend`,
// `fs`, `toJson`/`fromJson`, `answerView`, `context`, `inRoom`, `linkedIn` and `guest`.

/** The protocol this app claims: its label, as app.json leaves `protocols` out. */
const NOTES = "notes";
/** The render that tells the view a room's notes changed: `[2][room 32]`. */
const RENDER_CHANGED = 2;

/** A room's notes, `[{ by, text }]`, kept as JSON under one fs key per room. */
const keyOf = (room) => `room/${room}`;
async function notesOf(room) {
  const kept = await fs.get(keyOf(room));
  return kept ? fromJson(kept) : [];
}
async function keep(room, note) {
  await fs.put(keyOf(room), toJson([...(await notesOf(room)), note]));
}

/** The view asks in JSON, `{ room }` for a room's notes or `{ room, text }` to add one,
 *  which is also sent to the room's linked members as `[room 32][utf-8 text]`. */
guest.view = (bytes) => answerView(bytes, async ({ room, text }) => {
  if (text) {
    await keep(room, { by: context.me, text });
    const frame = concat([fromHex(room), utf8Encode(text)]);
    const send = (p) => netSend(fromHex(p), NOTES, frame).catch(() => {});
    await Promise.all(linkedIn(room).map(send));
  }
  return { notes: await notesOf(room) };
});

/** A peer's note is kept only from a member of the room it names. The answer to a peer's
 *  one-way frame goes to the view, as a render saying which room changed. */
guest.peer = async (caller, frame) => {
  const room = toHex(frame.subarray(0, 32)), by = toHex(caller);
  if (frame.length <= 32 || !inRoom(room, by)) return EMPTY;
  await keep(room, { by, text: utf8Decode(frame.subarray(32)) });
  return concat([[RENDER_CHANGED], frame.subarray(0, 32)]);
};
