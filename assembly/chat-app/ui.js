// chat-app v3 UI. Loaded into a sandboxed iframe by the shell.
//
// With the shell (browser/app-api.js), through view-lib/app.js, which the page names ahead
// of this file:
//   app.ready()                    this view is listening
//   app.call(msg)                  a message for this app's guest, which sends it and
//                                  answers it drawn as this node's own
//   app.conv({ room } | { to })    the conversation now open, which is who a call started
//                                  from the shell is with
//   app.contact(peer)              make a peer a contact, ahead of a direct message to it
//   app.onContext                  the node's context: who this node is, its rooms, who is
//                                  linked, its contacts, and every peer's nick
//   app.on("said")                 a message drawn by the guest, a peer's or this node's own
//
// With this app's guest (guest.js). A conversation is a room, by its id, or a peer, by its
// key. The view hands it `{ conv, text }`, or `{ conv, image }` with the JPEG's bytes, and
// is handed back `{ type: "said", from, conv, text | image }`. The guest knows who each goes
// to, and draws a room message only from a peer who is in that room, and a direct one only
// when it is to this node. A direct message's body is not secret from the shell or the
// relay's peer, but only the addressee is sent it.
//
// What a peer is called is not in a message. A nick is a names app's, such as a persona
// app, and this node's and every peer's arrive in the context; with none, a key.

// A picture is sent as a JPEG that fits this many pixels on its longer side and this many
// bytes, which goes to every member of a room; the transport's own frame cap is far above.
const IMAGE = { side: 1280, minSide: 320, maxBytes: 200 * 1024 };

const logHost = document.getElementById("log");
const form = document.getElementById("form");
const msgInput = document.getElementById("msg");
const meLabel = document.getElementById("me");
const imageBtn = document.getElementById("image-btn");
const imageFile = document.getElementById("image-file");
const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightbox-img");
const side = document.getElementById("side");
const roomList = document.getElementById("room-list");
const directList = document.getElementById("direct-list");
const convName = document.getElementById("conv-name");
const leaveBtn = document.getElementById("leave-btn");
const menuBtn = document.getElementById("menu-btn");
const emptyNote = document.getElementById("empty");
// This node's key, in hex as every key here is: "" until the context has said.
let me = "";
// What this node calls itself, as the context says: "" for nothing.
let myNick = "";

// ── who we know ─────────────────────────────────────────────────────────
// pk hex → { id, nick, linked, contact }. Fed by the node's context, and by a render
// from someone it does not list.
const people = new Map();
function person(id) {
  let p = people.get(id);
  if (!p) { p = { id, nick: "", linked: false, contact: false }; people.set(id, p); }
  return p;
}
// The rooms this node is in, as the context says: room id hex → { id, name, members },
// `members` the key hex of everyone the relay lists there.
const rooms = new Map();
function personName(p) { return p.nick ? `${p.nick} (${short(p.id)})` : short(p.id); }
function nameOfId(id) {
  const p = people.get(id);
  return p ? personName(p) : short(id);
}

// ── conversations ───────────────────────────────────────────────────────
// key "r:<room id hex>" or "d:<pk hex>" → { key, kind, name, el, unread }, `name` the id
// after the prefix. `active` is the one open, or null while there is none to show.
const convs = new Map();
let active = null;

function roomKey(id) { return "r:" + id; }
function directKey(id) { return "d:" + id; }

function getConv(key) {
  let c = convs.get(key);
  if (c) return c;
  const el = document.createElement("div");
  el.hidden = true;
  logHost.appendChild(el);
  c = { key, kind: key[0] === "r" ? "room" : "direct", name: key.slice(2), el, unread: 0 };
  convs.set(key, c);
  renderSide();
  return c;
}

function convLabel(c) {
  return c.kind === "room" ? (rooms.get(c.name)?.name ?? "(left)") : nameOfId(c.name);
}

/** Open one conversation, and tell the shell which: a call started now is with it. */
function openConv(key) {
  const c = getConv(key);
  if (active) active.el.hidden = true;
  active = c;
  c.unread = 0;
  c.el.hidden = false;
  emptyNote.hidden = true;
  scrollToBottom();
  // A room is left on the shell's Network tab, not closed here.
  leaveBtn.hidden = c.kind === "room";
  side.classList.remove("open");
  app.conv(c.kind === "room" ? { room: c.name } : { to: c.name });
  renderSide();
}

/** Drop a conversation. With the open one gone, the first room takes its place. */
function closeConv(c) {
  c.el.remove();
  convs.delete(c.key);
  if (active !== c) { renderSide(); return; }
  active = null;
  const first = [...rooms.keys()][0];
  if (first) { openConv(roomKey(first)); return; }
  emptyNote.hidden = false;
  leaveBtn.hidden = true;
  app.conv();
  renderSide();
}

function convButton(key, label, unread) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "conv" + (active && active.key === key ? " active" : "");
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = label;
  b.appendChild(name);
  if (unread > 0) {
    const u = document.createElement("span");
    u.className = "unread";
    u.textContent = unread > 99 ? "99+" : String(unread);
    b.appendChild(u);
  }
  b.addEventListener("click", () => openConv(key));
  return b;
}

function sideNote(list, text) {
  const none = document.createElement("div");
  none.className = "sys";
  none.style.padding = "0.2em 0.8em";
  none.textContent = text;
  list.appendChild(none);
}

function renderSide() {
  roomList.replaceChildren();
  directList.replaceChildren();
  const joined = [...rooms.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const room of joined) {
    const c = convs.get(roomKey(room.id));
    roomList.appendChild(convButton(roomKey(room.id), room.name, c ? c.unread : 0));
  }
  if (joined.length === 0) sideNote(roomList, "no room joined");
  // Every contact and everyone linked is one click from a direct chat, as well as everyone
  // we have one with.
  const ids = new Set();
  for (const p of people.values()) if (p.linked || p.contact) ids.add(p.id);
  for (const c of convs.values()) if (c.kind === "direct") ids.add(c.name);
  const rows = [...ids].map(id => ({ id, label: nameOfId(id) }));
  rows.sort((a, b) => a.label.localeCompare(b.label));
  for (const { id, label } of rows) {
    const c = convs.get(directKey(id));
    directList.appendChild(convButton(directKey(id), label, c ? c.unread : 0));
  }
  if (rows.length === 0) sideNote(directList, "no one linked yet");
  convName.textContent = active ? convLabel(active) : "";
}

// ── log rendering ───────────────────────────────────────────────────────
function isAtBottom() {
  // 32px slop so floaty scroll positions still count as "at bottom".
  return logHost.scrollHeight - logHost.scrollTop - logHost.clientHeight < 32;
}
function scrollToBottom() { logHost.scrollTop = logHost.scrollHeight; }

function appendLine(c, node) {
  const stick = c === active && isAtBottom();
  c.el.appendChild(node);
  if (c === active) { if (stick) scrollToBottom(); }
  else { c.unread++; renderSide(); }
}

function print(text, cls, c = active) {
  const line = document.createElement("div");
  if (cls) line.className = cls;
  line.textContent = text;
  appendLine(c, line);
}

// The author is a click target for a direct chat with them (not for ourselves).
function authorSpan(pk, tag) {
  const author = document.createElement("span");
  author.className = "line-author";
  author.textContent = tag + ":";
  if (pk !== me) {
    author.classList.add("clickable");
    author.title = "Direct message";
    author.addEventListener("click", () => openConv(directKey(pk)));
  }
  return author;
}

function printMessage(c, pk, tag, text, cls) {
  const line = document.createElement("div");
  if (cls) line.className = cls;
  line.appendChild(authorSpan(pk, tag));
  line.appendChild(document.createTextNode(text));
  appendLine(c, line);
}

function appendImage(c, pk, tag, imageBytes, cls) {
  const wrap = document.createElement("div");
  if (cls) wrap.className = cls;
  const head = document.createElement("div");
  head.appendChild(authorSpan(pk, tag));
  head.appendChild(document.createTextNode("[image]"));
  wrap.appendChild(head);
  const url = jpegUrl(imageBytes);
  const img = document.createElement("img");
  img.src = url;
  img.alt = "image";
  img.addEventListener("click", () => {
    lightboxImg.src = url;
    lightbox.classList.add("open");
  });
  wrap.appendChild(img);
  appendLine(c, wrap);
}

lightbox.addEventListener("click", () => {
  lightbox.classList.remove("open");
  lightboxImg.src = "";
});

/** Send text or an image into one conversation. The guest sends it and answers it drawn as
 *  this node's own: the local echo. A direct message makes its addressee a contact, so the
 *  link to it outlives any shared room; contacts are the shell's, so it is asked first. */
function sendInto(c, msg) {
  if (c.kind !== "room") app.contact(c.name);
  app.call({ conv: c.name, ...msg }).then(draw, (err) => {
    if (convs.has(c.key)) print(`Not sent: ${err.message}`, "err", c);
  });
}

/** Say that `id` has a new nick, in every conversation it is part of: the rooms it is in,
 *  and a direct chat with it. */
function sayNick(id, nick, isMe) {
  const said = nick ? `${short(id)} is now known as ${nick}` : `${short(id)} no longer has a nick`;
  for (const [roomId, room] of rooms) {
    if (isMe || room.members.has(id)) print(said, "sys", getConv(roomKey(roomId)));
  }
  const direct = convs.get(directKey(id));
  if (direct) print(said, "sys", direct);
}

/** The node's context: who this node is and what it calls itself, the rooms it is in and
 *  who is in each, the linked peers, the contacts, and what each peer calls itself. */
function onContext(ctx) {
  // The first context is where things stand, not news: nobody's nick is announced for it.
  const first = !me;
  if (first) {
    me = ctx.me;
    emptyNote.textContent = `You are ${short(me)}. Join a room on the Network tab, or add a contact, to start chatting.`;
  }
  rooms.clear();
  for (const r of ctx.rooms) rooms.set(r.id, { id: r.id, name: r.name, members: new Set(r.members) });
  for (const p of people.values()) p.linked = p.contact = false;
  for (const id of ctx.linked) person(id).linked = true;
  for (const id of ctx.contacts) person(id).contact = true;
  // Nicks are the shell's, a peer's and this node's own alike.
  for (const id of Object.keys(ctx.nicks)) person(id);
  for (const p of people.values()) {
    const nick = ctx.nicks[p.id] ?? "";
    if (nick === p.nick) continue;
    p.nick = nick;
    if (!first) sayNick(p.id, nick, false);
  }
  if (ctx.nick !== myNick) {
    myNick = ctx.nick;
    if (!first) sayNick(ctx.me, myNick, true);
  }
  meLabel.textContent = myNick ? `${myNick} (${short(me)})` : short(me);
  // A room this node left takes its conversation with it.
  for (const c of [...convs.values()]) if (c.kind === "room" && !rooms.has(c.name)) closeConv(c);
  if (!active && rooms.size > 0) openConv(roomKey([...rooms.keys()][0]));
  else renderSide();
}

/** A message the guest drew, a peer's or this node's own, filed under its conversation. */
function draw(m) {
  if (!m) return;
  const pk = m.from, c = getConv(rooms.has(m.conv) ? roomKey(m.conv) : directKey(m.conv));
  const isMe = pk === me;
  // The sender's nick is the context's, whoever drew the message.
  const nick = isMe ? myNick : person(pk).nick;
  const tag = nick ? `${nick} (${short(pk)})` : short(pk);
  const cls = isMe ? "me" : "peer";
  if (m.image) appendImage(c, pk, tag, m.image, cls);
  else printMessage(c, pk, tag, m.text, cls);
}

app.onContext(onContext);
app.on("said", draw);

leaveBtn.addEventListener("click", () => { if (active) closeConv(active); });
menuBtn.addEventListener("click", () => side.classList.toggle("open"));

imageBtn.addEventListener("click", () => imageFile.click());
imageFile.addEventListener("change", async () => {
  const file = imageFile.files && imageFile.files[0];
  imageFile.value = "";
  if (!file) return;
  const target = active;
  if (!target) return;
  try {
    const bytes = await encodeJpeg(file, IMAGE);
    if (!bytes) { print("Image encode failed.", "err", target); return; }
    // Into the conversation the picture was picked in, even if the user has moved on.
    if (convs.has(target.key)) sendInto(target, { image: bytes });
  } catch (err) {
    print(`Image failed: ${err.message}`, "err", target);
  }
});

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = msgInput.value;
  if (!text || !active) return;
  sendInto(active, { text });
  msgInput.value = "";
});
// A view is a cross-origin frame, which may not take focus without a gesture, so the message
// box is never made to lose it: pressing Send leaves the focus where it is.
form.querySelector('button[type="submit"]').addEventListener("mousedown", (e) => e.preventDefault());

leaveBtn.hidden = true;
renderSide();
app.ready();
