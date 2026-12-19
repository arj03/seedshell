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

const logHost = $("log");
const form = $("form");
const msgInput = $("msg");
const meLabel = $("me");
const imageBtn = $("image-btn");
const imageFile = $("image-file");
const lightbox = $("lightbox");
const lightboxImg = $("lightbox-img");
const side = $("side");
const roomList = $("room-list");
const directList = $("direct-list");
const convName = $("conv-name");
const leaveBtn = $("leave-btn");
const menuBtn = $("menu-btn");
const emptyNote = $("empty");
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
// id → { id, room, log, unread }: a room, by its id, or a direct chat, by the peer's key.
// `log` is what is drawn of it. `active` is the one open, or null while there is none to show.
const convs = new Map();
let active = null;

function getConv(id) {
  let c = convs.get(id);
  if (c) return c;
  c = { id, room: rooms.has(id), log: el("div", { hidden: true }), unread: 0 };
  logHost.append(c.log);
  convs.set(id, c);
  renderSide();
  return c;
}

function convLabel(c) {
  return c.room ? (rooms.get(c.id)?.name ?? "(left)") : nameOfId(c.id);
}

/** Open one conversation, and tell the shell which: a call started now is with it. */
function openConv(id) {
  const c = getConv(id);
  if (active) active.log.hidden = true;
  active = c;
  c.unread = 0;
  c.log.hidden = false;
  emptyNote.hidden = true;
  scrollToBottom();
  // A room is left on the shell's Network tab, not closed here.
  leaveBtn.hidden = c.room;
  side.classList.remove("open");
  app.conv(c.room ? { room: c.id } : { to: c.id });
  renderSide();
}

/** Drop a conversation. With the open one gone, the first room takes its place. */
function closeConv(c) {
  c.log.remove();
  convs.delete(c.id);
  if (active !== c) { renderSide(); return; }
  active = null;
  const first = [...rooms.keys()][0];
  if (first) { openConv(first); return; }
  emptyNote.hidden = false;
  leaveBtn.hidden = true;
  app.conv();
  renderSide();
}

function convButton(id, label) {
  const unread = convs.get(id)?.unread ?? 0;
  const b = el("button", { type: "button", className: active?.id === id ? "conv active" : "conv" },
    el("span", { className: "name", textContent: label }));
  if (unread > 0) {
    b.append(el("span", { className: "unread", textContent: unread > 99 ? "99+" : String(unread) }));
  }
  b.addEventListener("click", () => openConv(id));
  return b;
}

const sideNote = (text) =>
  el("div", { className: "sys", style: "padding: 0.2em 0.8em;", textContent: text });

function renderSide() {
  const joined = [...rooms.values()].sort((a, b) => a.name.localeCompare(b.name));
  roomList.replaceChildren(...joined.map((room) => convButton(room.id, room.name)));
  if (joined.length === 0) roomList.append(sideNote("no room joined"));
  // Every contact and everyone linked is one click from a direct chat, as well as everyone
  // we have one with.
  const ids = new Set();
  for (const p of people.values()) if (p.linked || p.contact) ids.add(p.id);
  for (const c of convs.values()) if (!c.room) ids.add(c.id);
  const direct = [...ids].map((id) => ({ id, label: nameOfId(id) }));
  direct.sort((a, b) => a.label.localeCompare(b.label));
  directList.replaceChildren(...direct.map(({ id, label }) => convButton(id, label)));
  if (direct.length === 0) directList.append(sideNote("no one linked yet"));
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
  c.log.append(node);
  if (c === active) { if (stick) scrollToBottom(); }
  else { c.unread++; renderSide(); }
}

function print(text, cls, c = active) {
  appendLine(c, el("div", { className: cls, textContent: text }));
}

// The author is a click target for a direct chat with them (not for ourselves).
function authorSpan(pk, tag) {
  const author = el("span", { className: "line-author", textContent: tag + ":" });
  if (pk !== me) {
    author.classList.add("clickable");
    author.title = "Direct message";
    author.addEventListener("click", () => openConv(pk));
  }
  return author;
}

function printMessage(c, pk, tag, text, cls) {
  appendLine(c, el("div", { className: cls }, authorSpan(pk, tag), text));
}

function appendImage(c, pk, tag, jpeg, cls) {
  const src = jpegUrl(jpeg), img = el("img", { src, alt: "image" });
  img.addEventListener("click", () => {
    lightboxImg.src = src;
    lightbox.classList.add("open");
  });
  const head = el("div", {}, authorSpan(pk, tag), "[image]");
  appendLine(c, el("div", { className: cls }, head, img));
}

lightbox.addEventListener("click", () => {
  lightbox.classList.remove("open");
  lightboxImg.src = "";
});

/** Send text or an image into one conversation. The guest sends it and answers it drawn as
 *  this node's own: the local echo. A direct message makes its addressee a contact, so the
 *  link to it outlives any shared room; contacts are the shell's, so it is asked first. */
function sendInto(c, msg) {
  if (!c.room) app.contact(c.id);
  app.call({ conv: c.id, ...msg }).then(draw, (err) => {
    if (convs.has(c.id)) print(`Not sent: ${err.message}`, "err", c);
  });
}

/** Say that `id` has a new nick, in every conversation it is part of: the rooms it is in,
 *  and a direct chat with it. */
function sayNick(id, nick, isMe) {
  const said = nick ? `${short(id)} is now known as ${nick}` : `${short(id)} no longer has a nick`;
  for (const [roomId, room] of rooms) {
    if (isMe || room.members.has(id)) print(said, "sys", getConv(roomId));
  }
  const direct = convs.get(id);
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
  // Nicks are the names app's, a peer's and this node's own alike.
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
  for (const c of [...convs.values()]) if (c.room && !rooms.has(c.id)) closeConv(c);
  if (!active && rooms.size > 0) openConv([...rooms.keys()][0]);
  else renderSide();
}

/** A message the guest drew, a peer's or this node's own, filed under its conversation. */
function draw(m) {
  if (!m) return;
  const pk = m.from, c = getConv(m.conv);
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
    if (convs.has(target.id)) sendInto(target, { image: bytes });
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
