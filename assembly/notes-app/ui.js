// Notes' view: the first room's notes, asked of the app's guest (guest.js), which keeps
// them. It holds nothing itself, so a reload shows what the guest kept.
const list = document.getElementById("notes");
const form = document.getElementById("form");
const text = document.getElementById("text");
let room = null;   // the room shown: the first this node is in

/** Ask the guest, and show the notes it answers with. */
async function ask(request) {
  const got = await app.call(request);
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
// A peer added a note to a room.
app.on("changed", (m) => { if (m.room === room) ask({ room }); });
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!room || !text.value) return;
  ask({ room, text: text.value });
  text.value = "";
});
app.ready();
