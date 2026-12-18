// Notes' view: the first room's notes, asked of the app's guest (guest.js), which keeps
// them. It holds nothing itself, so a reload shows what the guest kept.
const enc = new TextEncoder(), dec = new TextDecoder();
const list = document.getElementById("notes");
const form = document.getElementById("form");
const text = document.getElementById("text");
let room = null;   // the room shown: the first this node is in

/** Ask the guest in JSON, and show the notes it answers with. */
async function ask(request) {
  const got = JSON.parse(dec.decode(await app.call(enc.encode(JSON.stringify(request)))));
  if (!got.ok) throw new Error(got.error);
  list.replaceChildren(...got.notes.map((n) => {
    const li = document.createElement("li");
    li.textContent = `${app.nameOf(n.by)}: ${n.text}`;
    return li;
  }));
}

app.onContext((ctx) => {
  text.placeholder = ctx.rooms[0]
    ? `A note for #${ctx.rooms[0].name}` : "Join a room on the Network tab";
  if (ctx.rooms[0]?.id === room) return;
  room = ctx.rooms[0]?.id ?? null;
  if (room) ask({ room });
  else list.replaceChildren();
});
// Render type 2: a peer added a note to `[room 32]`.
app.onRender((b) => { if (b[0] === 2 && toHex(b.subarray(1, 33)) === room) ask({ room }); });
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!room || !text.value) return;
  ask({ room, text: text.value });
  text.value = "";
});
app.ready();
