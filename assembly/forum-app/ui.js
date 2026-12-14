// Forum's view: the threads of a space, one thread's posts as a tree of replies, and what
// this node writes in it: threads and replies, each with an image if it likes, and edits and
// deletions of its own posts. A space lists its newest threads held, a page more at each
// "Older threads", taken from members once those held run out, until "Show all" takes the
// whole space. Authors are named by their persona's profile, nick and picture, which the
// guest asks of the persona service.
// It speaks JSON to its guest (forum/guest.js), which keeps the posts and syncs them; a
// render `[2][{ changed: space }]` says a member's push changed a space, which is redrawn.
// The emoji picker is jam's, and images are cut down as chat's are (view-lib/view.js).
const when = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** An image's longer side, and its most bytes (the guest takes up to 256 KB); and its
 *  thumbnail's, which goes in the post itself (the guest takes up to 8 KB). */
const IMAGE_SIDE = 1280, IMAGE_BYTES = 200 * 1024, THUMB_SIDE = 160, THUMB_BYTES = 6 * 1024;
/** How deep replies are drawn indented; deeper ones line up under the last indent. */
const MAX_INDENT = 6;
const EMOJI = ["👍", "❤️", "😂", "🎉", "🔥", "👀", "😍", "🤩", "😎", "🥳", "😭", "😮", "🙏", "👏", "💯", "✨",
  "😀", "😊", "😉", "🙂", "🤗", "🤔", "😅", "🙃", "😇", "🥲", "😴", "😡", "💔", "💜", "🧡", "💚",
  "⭐", "🌈", "☕", "🍕", "🍻", "🚀", "👎", "🤝", "🙌", "💡", "📌", "✅", "❓", "❗", "🎶", "📷"];

let ctx = null, me = null;
let space = null, open = null;        // the space shown, and the thread open in it
let answering = null;                 // the post a reply answers
let editing = null;                   // the post of this node's being edited, instead
const keys = {};                      // author id -> current peer key, for nicks in the context
const profiles = {};                  // author id -> { nick, picture } from persona, or null
/** Images chosen and not posted yet, `{ hex, thumb }`: for a new thread, and for the reply or
 *  edit. An edit starts from the image its post shows, by reference, `{ hash, size, thumb }`.
 *  `replyTouched`: the edit's image was changed, so it is sent. */
const images = { start: null, reply: null };
let replyTouched = false;

/** Call the guest; an error answered is thrown. Author keys that come with an answer are kept. */
async function ask(request) {
  const answer = await call(request);
  if (!answer.ok) throw new Error(answer.error);
  if (answer.keys) Object.assign(keys, answer.keys);
  return answer;
}

/** Ask for the profiles of these authors, which the persona service holds. */
async function loadProfiles(ids) {
  const want = [...new Set(ids)];
  if (want.length === 0) return;
  const { profiles: got } = await ask({ op: "profiles", ids: want });
  for (const id of want) profiles[id] = got[id] ?? null;
}

function nameOf(id) {
  if (id === me) return "you";
  const nick = profiles[id]?.nick || (keys[id] && ctx?.nicks?.[keys[id]]);
  return nick ? `${nick} (${short(id)})` : short(id);
}
/** An author as shown on a post: their picture and name. */
const who = (id) => el("span", { className: `who ${id === me ? "me" : "peer"}` }, avatar(profiles[id]?.picture), nameOf(id));

/** The spaces as last drawn, to redraw only when they change. */
let spacesShown = "";

async function loadSpaces() {
  const { spaces, me: mine } = await ask({ op: "spaces" });
  me = mine;
  if (!(me in profiles)) await loadProfiles([me]);
  drawWho(me, profiles[me]);
  const listed = JSON.stringify(spaces.map((s) => [s.context, s.name]));
  if (listed === spacesShown && space) return;
  spacesShown = listed;
  const pick = $("space");
  const was = space;
  pick.replaceChildren(...spaces.map((s) => el("option", { value: s.context, textContent: `${s.kind === "room" ? "#" : "◯ "}${s.name}` })));
  if (spaces.length === 0) {
    pick.append(el("option", { textContent: "join a room, or a circle", disabled: true }));
    space = null;
    $("threads").replaceChildren(el("li", { className: "empty", textContent: "No space yet: join a room on the Network tab, or install Circles and join a circle." }));
    return;
  }
  space = spaces.some((s) => s.context === was) ? was : spaces[0].context;
  pick.value = space;
  if (space !== was) await showThreads();
}

/** Show one of the panes: the threads, a new thread, one thread, or who keeps the space. */
function pane(name) {
  for (const p of ["threads-pane", "start-pane", "thread-pane", "copies-pane"]) $(p).hidden = p !== name;
}

/** How many threads the list took, of which space, as its guest said: listed again as many,
 *  at least. Those whose start is not held take a place without showing. */
let listing = { space: null, count: 0 };
const shown = () => (listing.space === space ? listing.count : 0);

async function showThreads() {
  if (!space) return;
  open = null;
  const opened = await ask({ op: "open", space, count: shown() });
  await loadProfiles(opened.threads.map((t) => t.author));
  pane("threads-pane");
  showOpened(opened);
}

/** Draw a space's threads, a card each, and how much of the space is not read yet. */
function showOpened({ space: listed, count, threads, unread, older }) {
  listing = { space: listed, count };
  $("older").hidden = !older;
  $("older-text").textContent = !older ? ""
    : unread ? `Showing the newest threads; ${unread} post${unread === 1 ? " in an older one is" : "s in older ones are"} not read.`
    : "Showing the newest threads; members may hold older ones.";
  const list = $("threads");
  list.replaceChildren();
  if (threads.length === 0) list.append(el("li", { className: "empty", textContent: "No threads yet. Start one." }));
  for (const t of threads) {
    const replies = t.posts - 1;
    const meta = [nameOf(t.author), `${replies} repl${replies === 1 ? "y" : "ies"}`];
    if (t.authors > 1) meta.push(`${t.authors} people`);
    meta.push(when(t.time));
    if (t.image && !t.thumb) meta.push("🖼");
    const row = el("li", { className: "thread" },
      t.thumb ? el("img", { className: "thread-thumb", src: pictureUrl(t.thumb), alt: "" }) : "",
      el("span", { className: "title", textContent: t.title }),
      t.snippet ? el("span", { className: "snippet", textContent: t.snippet }) : "",
      el("span", { className: "meta" }, avatar(profiles[t.author]?.picture), meta.join(" · ")));
    row.addEventListener("click", () => run(() => showThread(t.thread)));
    list.append(row);
  }
}

/** A thread's posts as a tree: the start, and under each post the replies that answer it, in
 *  time order. A reply that answers nothing held answers the start. */
function treeOf(posts, thread) {
  const byLink = new Map(posts.map((p) => [p.link, p]));
  const start = posts.find((p) => p.id === thread) ?? null;
  const kids = new Map(), top = [];
  for (const p of posts) {
    if (p === start) continue;
    const parent = p.parent && byLink.has(p.parent) && p.parent !== p.link ? p.parent : start?.link;
    if (!parent) { top.push(p); continue; }
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(p);
  }
  return { start, kids, top };
}

/** Text of nothing but a few emoji, drawn large, as jam draws it. */
const onlyEmoji = (s) => s.length <= 12 && /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\s)+$/u.test(s) && /\p{Extended_Pictographic}/u.test(s);

async function showThread(thread) {
  open = thread;
  const { posts } = await ask({ op: "thread", space, thread });
  await loadProfiles(posts.map((p) => p.author));
  pane("thread-pane");
  const { start, kids, top } = treeOf(posts, thread);
  const lines = (start?.text ?? "").split("\n");
  $("thread-title").textContent = start?.deleted ? "(deleted)" : lines[0] || "(untitled)";
  const drawn = new Set();
  const draw = (p, depth) => {
    drawn.add(p.link);
    const node = postEl(p, p === start ? lines.slice(1).join("\n") : p.text, p === start);
    const under = (kids.get(p.link) ?? []).filter((c) => !drawn.has(c.link));
    if (under.length) {
      const box = el("div", { className: depth >= MAX_INDENT ? "children flat" : "children" });
      for (const c of under) box.append(draw(c, depth + 1));
      node.append(box);
    }
    return node;
  };
  // The reply form may sit under a post about to be drawn afresh: it is kept out of the way.
  $("thread-pane").append($("reply"));
  $("posts").replaceChildren(...(start ? [draw(start, 0)] : []), ...top.map((p) => draw(p, 1)));
  stopReply();
}

/** One post: who wrote it and when, its text and image, and what may be done with it. */
function postEl(p, text, isStart) {
  const node = el("div", { className: `post${p.author === me ? " mine" : ""}${isStart ? " start" : ""}` });
  node.dataset.link = p.link;
  const meta = el("div", { className: "meta" }, who(p.author), el("span", { textContent: when(p.time) }));
  if (p.edited) meta.append(el("span", { className: "edited", textContent: "edited" }));
  const body = p.deleted ? el("div", { className: "body gone", textContent: "(deleted)" })
    : p.text === null ? el("div", { className: "body gone", textContent: "(not held)" })
    : el("div", { className: `body${onlyEmoji(text.trim()) ? " big" : ""}`, textContent: text });
  const card = el("div", { className: "card" }, meta, body);
  if (p.image && !p.deleted) card.append(lazyImage(p.image));
  const actions = el("div", { className: "actions" }, button("Reply", () => replyTo(p)));
  if (p.author === me && !p.deleted) actions.append(button("Edit", () => editPost(p, text)), button("Delete", () => run(async () => {
    await ask({ op: "delete", space, thread: open, link: p.link });
    await showThread(open);
  })));
  card.append(actions);
  node.append(card);
  return node;
}
// ── images, fetched only when shown ──────────────────────────────────────────────────────
// A post names its image by hash and size, and the guest fetches the image from the members
// only when asked: here, when its place in the thread scrolls into view.

/** Images fetched, by hash: an object URL each. */
const shownImages = new Map();
const imageWatch = new IntersectionObserver((seen) => {
  for (const e of seen) if (e.isIntersecting) { imageWatch.unobserve(e.target); void loadImage(e.target); }
}, { rootMargin: "300px" });

/** A post's image: drawn if fetched already, else a place for it, fetched once it is seen,
 *  which shows the post's thumbnail meanwhile, and if nobody linked has the image. */
function lazyImage(ref) {
  const box = el("button", { type: "button", className: "post-image pending" });
  if (ref.thumb) box.append(el("img", { className: "thumb", src: pictureUrl(ref.thumb), alt: "" }));
  box.append(el("span", { className: "image-state", textContent: `image · ${Math.max(1, Math.round(ref.size / 1024))} KB` }));
  box.dataset.hash = ref.hash;
  const url = shownImages.get(ref.hash);
  if (url) return imageEl(url);
  imageWatch.observe(box);
  return box;
}
function imageEl(url) {
  const img = el("img", { className: "post-image", src: url, alt: "image" });
  img.addEventListener("click", () => openLightbox(url));
  return img;
}
async function loadImage(box) {
  const hash = box.dataset.hash, thread = open;
  const state = box.querySelector(".image-state");
  box.disabled = true;
  state.textContent = "loading image…";
  try {
    const { image } = await ask({ op: "image", space, thread, hash });
    if (!image) throw new Error("nobody linked has this image now");
    const url = URL.createObjectURL(new Blob([fromHex(image)], { type: "image/jpeg" }));
    shownImages.set(hash, url);
    box.replaceWith(imageEl(url));
  } catch (e) {
    // Asked again on a click, once someone who has it may be linked.
    box.disabled = false;
    state.textContent = `${String(e.message || e).replace(/^forum: /, "")} · click to try again`;
    box.onclick = () => { box.onclick = null; void loadImage(box); };
  }
}

// ── who keeps this space ─────────────────────────────────────────────────────────────────
// The guest asks the linked members what they hold of the space, and keeps what each
// answered (forum/copies.js). Here: how safe this node's own posts are, what
// it holds for others, and the space as a map of whose posts each member keeps.

/** How long ago `s`, in seconds since 1970, was. */
function ago(s) {
  const d = Date.now() / 1000 - s;
  if (d < 90) return "just now";
  if (d < 5400) return `${Math.round(d / 60)} min ago`;
  return d < 129600 ? `${Math.round(d / 3600)} h ago` : `${Math.round(d / 86400)} days ago`;
}
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

async function showCopies() {
  open = null;
  const c = await ask({ op: "copies", space });
  await loadProfiles([...c.authors.map((a) => a.id), ...c.holders.map((h) => h.id).filter(Boolean)]);
  pane("copies-pane");
  drawCopies(c);
}

function drawCopies({ me: mine, authors, holders }) {
  const own = authors.find((a) => a.id === mine);
  const keeping = holders.filter((h) => h.trees[mine] === "current" && h.proved !== false);
  const older = holders.filter((h) => h.trees[mine] === "older");
  const [cls, label] = keeping.length >= 2 ? ["safe", "Safe"] : keeping.length === 1 ? ["thin", "One copy"] : ["alone", "Only here"];
  const box = $("copies-mine");
  if (!own?.count) box.replaceChildren(el("p", { className: "muted", textContent: "You have not written here yet." }));
  else {
    const where = keeping.length ? `, and kept whole by ${plural(keeping.length, "other")}` : ", and nowhere else yet";
    box.replaceChildren(
      el("div", { className: "copies-head" }, el("span", { className: `badge ${cls}`, textContent: label }),
        el("span", { textContent: `Your ${plural(own.count, "post")} here: on this device${where}.` })),
      el("ul", { className: "copies-list" }, ...keeping.map((h) => holderRow(h, "newest")), ...older.map((h) => holderRow(h, "an older copy"))));
  }
  const others = authors.filter((a) => a.id !== mine);
  const held = others.reduce((n, a) => n + (a.here ? a.held : 0), 0), kept = others.filter((a) => a.kept).length;
  $("copies-give").textContent = `You hold ${plural(held, "post")} of others here` +
    (kept ? `, and keep ${plural(kept, "member")}'s whole for them.` : ".");
  drawMap(mine, authors, holders);
}

/** One member that keeps this node's posts, and how sure that is. */
function holderRow(h, what) {
  const bits = [what, h.live ? "linked now" : `as of ${ago(h.at)}`];
  if (h.proved) bits.push("checked");
  return el("li", {}, avatar(h.id && profiles[h.id]?.picture), `${h.id ? nameOf(h.id) : short(h.peer)} · ${bits.join(" · ")}`);
}

/** The space as a table: a row for each member's posts, a column for each who keeps some. */
function drawMap(mine, authors, holders) {
  const mark = { current: "●", older: "◐" };
  const head = el("tr", {}, el("th", { textContent: "posts of" }), el("th", { textContent: "you" }),
    ...holders.map((h) => el("th", { className: h.live ? "live" : "", title: h.live ? "linked now" : `as of ${ago(h.at)}` },
      h.id ? nameOf(h.id) : short(h.peer))), el("th"));
  const rows = authors.filter((a) => a.count).sort((a, b) => (a.id === mine ? -1 : b.id === mine ? 1 : b.count - a.count)).map((a) => {
    const elsewhere = holders.filter((h) => h.trees[a.id] && h.id !== a.id).length + (a.id !== mine && a.here === "whole" ? 1 : 0);
    const keep = a.id === mine ? "" : button(a.kept ? "Kept ✓" : "Keep", () => run(async () => {
      drawCopies(await ask({ op: "keepWhole", space, author: a.id, on: !a.kept }));
    }));
    return el("tr", { className: elsewhere === 0 ? "alone" : "", title: elsewhere === 0 ? "kept nowhere but its author's device" : "" },
      el("td", { textContent: `${a.id === mine ? "you" : nameOf(a.id)} · ${a.count}` }),
      el("td", { textContent: a.here === "whole" ? "●" : a.here === "part" ? "◔" : "" }),
      ...holders.map((h) => el("td", { textContent: mark[h.trees[a.id]] ?? "" })), el("td", {}, keep));
  });
  $("copies-map").replaceChildren(head, ...rows);
}

const button = (label, onClick) => {
  const b = el("button", { type: "button", textContent: label });
  b.addEventListener("click", onClick);
  return b;
};

// ── the reply form: under the post it answers or edits, or at the thread's end ──────────

/** Put the reply form under post `p`'s card, or at the end of the thread for none. */
function placeReply(p) {
  const form = $("reply");
  const node = p && [...document.querySelectorAll("#posts .post")].find((n) => n.dataset.link === p.link);
  if (node) node.querySelector(":scope > .card").append(form);
  else $("thread-pane").append(form);
  form.hidden = false;
}
/** Answer `p`, or the thread's start for none. */
function replyTo(p, focus = true) {
  const start = p ?? null;
  editing = null;
  answering = start;
  images.reply = null;
  replyTouched = false;
  $("send").textContent = "Reply";
  $("stop-reply").hidden = !p;
  $("answering").textContent = start ? `answering ${nameOf(start.author)}` : "";
  placeReply(p);
  drawAttached("reply");
  if (focus && p) $("reply-text").focus();
}
/** Edit one of this node's posts in the form, under it. */
function editPost(p, text) {
  editing = p;
  answering = null;
  images.reply = p.image;
  replyTouched = false;
  $("reply-text").value = text ?? "";
  $("send").textContent = "Save";
  $("stop-reply").hidden = false;
  $("answering").textContent = "editing your post";
  placeReply(p);
  drawAttached("reply");
  $("reply-text").focus();
}
/** Back to answering the thread, at its end. */
function stopReply() {
  $("reply-text").value = "";
  replyTo(null, false);
}

// ── images and emoji ─────────────────────────────────────────────────────────────────────

/** Draw what is attached to the new thread, or to the reply. */
function drawAttached(which) {
  const box = $(`${which}-image`);
  box.replaceChildren();
  // A new image, in hex, or the image an edited post shows already, by its reference.
  const image = images[which];
  if (!image) return;
  const remove = el("button", { type: "button", className: "small", textContent: "Remove image" });
  remove.addEventListener("click", () => { images[which] = null; if (which === "reply") replyTouched = true; drawAttached(which); });
  const url = image.hex ? pictureUrl(image.hex) : shownImages.get(image.hash) ?? pictureUrl(image.thumb);
  box.append(url ? el("img", { src: url, alt: "attached image" }) : el("span", { className: "muted", textContent: "the post's image stays" }), remove);
}
let attaching = null;
for (const b of document.querySelectorAll("[data-image]")) {
  b.addEventListener("click", () => { attaching = b.dataset.image; $("image-file").click(); });
}
$("image-file").addEventListener("change", () => run(async () => {
  const file = $("image-file").files?.[0], which = attaching;
  $("image-file").value = "";
  if (!file || !which) return;
  const bytes = await encodeJpeg(file, { side: IMAGE_SIDE, maxBytes: IMAGE_BYTES, minSide: 320 });
  if (!bytes) throw new Error("That image could not be made small enough.");
  const thumb = await encodeJpeg(file, { side: THUMB_SIDE, maxBytes: THUMB_BYTES, minSide: 48 });
  images[which] = { hex: toHex(bytes), thumb: thumb ? toHex(thumb) : "" };
  if (which === "reply") replyTouched = true;
  drawAttached(which);
}));

const picker = $("picker");
let picked = null;
for (const emoji of EMOJI) {
  const b = el("button", { type: "button", textContent: emoji });
  b.addEventListener("click", () => { const done = picked; closePicker(); done?.(emoji); });
  picker.append(b);
}
function openPicker(anchor, onPick) {
  picked = onPick;
  picker.hidden = false;
  const a = anchor.getBoundingClientRect(), p = picker.getBoundingClientRect();
  const left = Math.max(6, Math.min(a.left, window.innerWidth - p.width - 6));
  const top = a.top - p.height - 6 >= 6 ? a.top - p.height - 6 : Math.min(a.bottom + 6, window.innerHeight - p.height - 6);
  picker.style.left = `${left}px`;
  picker.style.top = `${Math.max(6, top)}px`;
}
function closePicker() { picker.hidden = true; picked = null; }
document.addEventListener("pointerdown", (e) => { if (!picker.hidden && !picker.contains(e.target)) closePicker(); }, true);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closePicker(); closeLightbox(); } });
/** Put `s` where the cursor is in `field`. */
function insertAt(field, s) {
  const a = field.selectionStart ?? field.value.length, b = field.selectionEnd ?? a;
  field.value = field.value.slice(0, a) + s + field.value.slice(b);
  field.focus();
  field.selectionStart = field.selectionEnd = a + s.length;
}
for (const b of document.querySelectorAll("[data-emoji]")) {
  b.addEventListener("click", () => openPicker(b, (emoji) => insertAt($(b.dataset.emoji), emoji)));
}

function openLightbox(src) { $("lightbox-img").src = src; $("lightbox").classList.add("open"); }
function closeLightbox() { $("lightbox").classList.remove("open"); $("lightbox-img").removeAttribute("src"); }
$("lightbox").addEventListener("click", closeLightbox);

// ── the rest of what a person does here ──────────────────────────────────────────────────

$("space").addEventListener("change", () => { space = $("space").value; run(showThreads); });
// Focus only on a person's own click: a view may not take focus without one.
$("new").addEventListener("click", (e) => {
  images.start = null;
  drawAttached("start");
  pane("start-pane");
  if (e.isTrusted) $("title").focus();
});
$("cancel").addEventListener("click", () => run(showThreads));
$("copies-btn").addEventListener("click", () => run(showCopies));
$("copies-back").addEventListener("click", () => run(showThreads));
$("back").addEventListener("click", () => run(showThreads));
/** Take more of the space, `op` "older" or "all", and draw its threads again. */
const more = (op) => run(async () => {
  const opened = await ask({ op, space, count: shown() });
  await loadProfiles(opened.threads.map((t) => t.author));
  showOpened(opened);
});
$("older-btn").addEventListener("click", () => more("older"));
$("all").addEventListener("click", () => more("all"));
$("stop-reply").addEventListener("click", () => stopReply());
/** A new image chosen, as the guest takes it: the image and its thumbnail, in hex. */
const attachment = (image) => ({ image: image?.hex ?? "", thumb: image?.thumb ?? "" });
$("start").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("title").value.trim();
  if (!title || !space) return;
  run(async () => {
    const { thread } = await ask({ op: "start", space, title, text: $("text").value, ...attachment(images.start) });
    $("title").value = $("text").value = "";
    images.start = null;
    drawAttached("start");
    await showThread(thread);
  });
});
$("reply").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("reply-text").value.trim();
  if ((!text && !images.reply) || !open) return;
  run(async () => {
    if (editing) {
      await ask({ op: "edit", space, thread: open, link: editing.link, text, ...(replyTouched ? attachment(images.reply) : {}) });
    } else {
      await ask({ op: "reply", space, thread: open, parent: answering?.link ?? null, text, ...attachment(images.reply) });
    }
    $("reply-text").value = "";
    await showThread(open);
  });
});

// A new context may link members whose posts the guest has just taken: the list is drawn again.
app.onContext((c) => {
  ctx = c;
  run(async () => {
    const was = space;
    await loadSpaces();
    if (space && space === was && !open && $("start-pane").hidden && $("copies-pane").hidden) await showThreads();
    else await refreshProfiles();
  });
});

/** A post being written, which a redraw would throw away. */
const composing = () => !!(open && ($("reply-text").value || editing));

/** Ask again for the profiles of the authors drawn, and draw again if one changed: a nick or a
 *  picture set on another node reaches here with no post of theirs, and the open thread
 *  would go on showing the old one. A nick changing changes the context; a picture alone
 *  does not, so this also runs now and then. */
async function refreshProfiles() {
  const ids = Object.keys(profiles);
  if (ids.length === 0 || composing()) return;
  const before = JSON.stringify(ids.map((id) => profiles[id]));
  await loadProfiles(ids);
  drawWho(me, profiles[me]);
  if (JSON.stringify(ids.map((id) => profiles[id])) === before || composing()) return;
  if (open) await showThread(open);
  else if ($("start-pane").hidden && $("copies-pane").hidden && space) await showThreads();
}

// Circles a node joins or leaves change the spaces without changing the context, so they
// are asked for again now and then, and when the view is shown; and so are the profiles.
setInterval(() => { if (ctx) run(async () => { await loadSpaces(); await refreshProfiles(); }); }, 4000);
document.addEventListener("visibilitychange", () => { if (ctx && !document.hidden) run(loadSpaces); });
app.onRender((bytes) => {
  if (bytes[0] !== 2) return;
  const { changed } = JSON.parse(dec.decode(bytes.subarray(1)));
  if (changed !== space) return;
  // A post being written is not thrown away by someone else's push.
  if (open && ($("reply-text").value || editing)) return;
  run(() => (open ? showThread(open) : $("start-pane").hidden && $("copies-pane").hidden ? showThreads() : Promise.resolve()));
});
app.ready();
