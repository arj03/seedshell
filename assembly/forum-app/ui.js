// Forum's view: the threads of a space, one thread's posts as a tree of replies, and what
// this node writes in it: threads and replies, each with an image if it likes, and edits and
// deletions of its own posts. A space lists its newest threads held, a page more at each
// "Older threads", taken from members once those held run out, until "Show all" takes the
// whole space. Authors are named by their persona's profile, nick and picture, which the
// guest asks of the persona service.
// It speaks JSON to its guest (forum/guest.js), which keeps the posts and syncs them; a
// render `{ type: "changed", space }` says a member's push changed a space, which is redrawn.
// The emoji picker is view-lib/emoji.js, and images are cut down as chat's are (view.js).
const when = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** An image's longer side, and its most bytes (the guest takes up to 256 KB); and its
 *  thumbnail's, which goes in the post itself (the guest takes up to 8 KB). */
const IMAGE_SIDE = 1280, IMAGE_BYTES = 200 * 1024, THUMB_SIDE = 160, THUMB_BYTES = 6 * 1024;
/** How deep replies are drawn indented; deeper ones line up under the last indent. */
const MAX_INDENT = 6;
let ctx = null, me = null;
let space = null, open = null;        // the space shown, and the thread open in it
let chosenSpace = null;               // the space the user chose, if any: else it is the first
const profiles = {};                  // author id -> { nick, picture } from persona, or null
/** The new thread's image, chosen and not posted yet, `{ bytes, thumb }`. */
const starting = { image: null };
/** What is being written in a thread: its text, and the title where it edits a start, as they were
 *  when last taken from the form (`keepWords`); the post it answers, or the one of this node's it
 *  edits; and its image. An edit starts from the image its post shows, by reference, `{ hash, size,
 *  thumb }`, and sends it only if it was `touched`. `kept` is the reply an edit came in the way
 *  of, to go on with after it. */
const noDraft = () => ({ text: "", title: "", answering: null, editing: null, image: null,
  touched: false, kept: null });
/** The draft of each thread opened, and that of the one open. */
const drafts = new Map();
let draft = noDraft();
/** Of the posts of the threads opened since the overview, by link: those that were new, and those
 *  whose Delete was clicked once, as it acts on the second click. */
const fresh = new Set(), sure = new Set();

const { ask } = app;

/** Do `post`, which writes a post, but not while one is on its way: a member asleep may hold
 *  it up for seconds, and a second click would write it twice. It hears whether one is still
 *  where one was (`stay`). */
let posting = false;
const send = (post) => run(async () => {
  if (posting) return;
  posting = true;
  notice("Sending…");
  try { await post(stay()); } finally { posting = false; }
});

/** Read the profiles of these authors, and this node's own: whether one changed. Posts show
 *  without them, so one that persona does not answer is left as it was. */
async function loadProfiles(ids) {
  const want = [...new Set([me, ...ids])];
  const { profiles: got } = await ask({ op: "profiles", ids: want }).catch(() => ({}));
  if (!got) return false;
  const changed = want.some((id) => got[id]?.hash !== profiles[id]?.hash);
  for (const id of want) profiles[id] = got[id] ?? null;
  drawWho(me, profiles[me]);
  return changed;
}

const nameOf = (id) => (id === me ? "you" : called(id, profiles[id]?.nick));
/** An author as shown on a post: their picture and name. */
const who = (id) => el("span", { className: `who ${id === me ? "me" : "peer"}` }, avatar(profiles[id]), nameOf(id));

/** Show one of the panes: the overview, a new thread, one thread, or who keeps the space. What
 *  went wrong before is no word on what it shows. */
function pane(name) {
  notice("");
  for (const p of ["threads-pane", "start-pane", "thread-pane", "copies-pane"]) $(p).hidden = p !== name;
}
/** Whether the overview is in front, and no thread is on its way to replace it. */
const atOverview = () => !open && !$("threads-pane").hidden;

/** How many threads the list took, of which space, as its guest said: listed again as many,
 *  at least. Those whose start is not held take a place without showing. */
let listing = { space: null, count: 0 };
const shown = () => (listing.space === space ? listing.count : 0);

/** Each time one gets to the overview, a thread or the copies is a visit. What was asked for in
 *  an earlier one, and comes late, is not drawn over it: `stay` says whether one is still
 *  where one was. */
let visit = 0;
const stay = () => { const at = visit; return () => at === visit; };

/** Get to the overview: the space's threads. All it shows is read again each time, the spaces
 *  and the profiles too, so a circle joined in Circles or a nick set in Persona is here with
 *  nobody telling this view. With `asking` false no peer is asked for more. */
async function showThreads(asking = true) {
  open = null;
  visit++;
  fresh.clear();
  sure.clear();
  const here = stay();
  pane("threads-pane");
  const { spaces, me: mine } = await ask({ op: "spaces" });
  if (!here()) return;
  me = mine;
  drawWho(me, profiles[me]);
  space = (spaces.find((s) => s.context === chosenSpace) ?? spaces[0])?.context ?? null;
  const pick = $("space");
  pick.replaceChildren(...spaces.map((s) => el("option", { value: s.context, textContent: `${s.kind === "room" ? "#" : "◯ "}${s.name}` })));
  if (!space) {
    pick.append(el("option", { textContent: "join a room, or a circle", disabled: true }));
    $("threads").replaceChildren(el("li", { className: "empty", textContent: "No space yet: join a room on the Network tab, or install Circles and join a circle." }));
    await loadProfiles([]);
    return;
  }
  pick.value = space;
  await listThreads(here);
  if (asking) await ask({ op: "catchUp", space });
}

/** List the space's threads, or with `op` more of them, and again if a profile changed. */
async function listThreads(here, op = "open") {
  const opened = await ask({ op, space, count: shown() });
  if (!here()) return;
  showOpened(opened);
  if ((await loadProfiles(opened.threads.map((t) => t.author))) && here()) showOpened(opened);
}

/** Draw a space's threads, a card each, and how much of the space is not read yet. */
function showOpened({ space: listed, count, threads, unread, older, linked }) {
  listing = { space: listed, count };
  $("older").hidden = !older;
  $("older-text").textContent = !older ? ""
    : unread ? `Showing the newest threads; ${unread} post${unread === 1 ? " in an older one is" : "s in older ones are"} not read.`
    : "Showing the newest threads; members may hold older ones.";
  const list = $("threads");
  list.replaceChildren();
  if (threads.length === 0) {
    const why = !linked ? "No threads here. No member is linked now, so there may be some you do not see."
      : older ? "None of its threads are here yet." : "No threads yet. Start one.";
    list.append(el("li", { className: "empty", textContent: why }));
  }
  for (const t of threads) {
    const replies = t.posts - 1;
    const meta = [nameOf(t.author), `${replies} repl${replies === 1 ? "y" : "ies"}`];
    if (t.authors > 1) meta.push(`${t.authors} people`);
    meta.push(when(t.time));
    if (t.image && !t.thumb.length) meta.push("🖼");
    const news = !t.news ? "" : el("span", { className: "badge news",
      textContent: t.opened ? `${t.news} new` : "new" });
    const row = el("li", { className: "thread" },
      t.thumb.length ? el("img", { className: "thread-thumb", src: pictureUrl(t.thread + t.image, t.thumb), alt: "" }) : "",
      // Its click is the row's: it is a button for the keyboard to get to.
      el("button", { type: "button", className: "title", textContent: t.title }),
      t.snippet ? el("span", { className: "snippet", textContent: t.snippet }) : "",
      el("span", { className: "meta" }, news, avatar(profiles[t.author]), meta.join(" · ")));
    row.addEventListener("click", () => run(() => showThread(t.thread)));
    list.append(row);
  }
}

/** A thread's posts as a tree: the start, and under each post the replies that answer it, in
 *  time order. A reply to a post not shown is under the start, and says so (`astray`). */
function treeOf(posts, thread) {
  const byLink = new Map(posts.map((p) => [p.link, p]));
  const start = posts.find((p) => p.id === thread) ?? null;
  const kids = new Map(), top = [];
  for (const p of posts) {
    if (p === start) continue;
    p.astray = !!p.parent && !byLink.has(p.parent);
    const parent = p.parent && !p.astray && p.parent !== p.link ? p.parent : start?.link;
    if (!parent) { top.push(p); continue; }
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(p);
  }
  return { start, kids, top };
}

/** Open a thread, at the first new post, or go on with the one open. */
async function showThread(thread) {
  arriving ||= open !== thread;
  open = thread;
  visit++;
  openDraft(thread);
  const here = stay();
  await readThread(here);
  await ask({ op: "catchUp", space, thread });
}

/** How many of a thread's newest posts are shown, and of which thread: read again as many. */
let reading = { thread: null, count: 0 };
/** Whether the thread open was not drawn yet since it was opened. */
let arriving = false;

/** Whether the user sees this view: the shell may have hidden it, or the browser its tab. */
const inFront = () => !document.hidden && window.innerWidth > 0;

/** Draw the open thread as held, or with `op` a page more of it, and again if a profile
 *  changed. */
async function readThread(here, op = "thread") {
  const count = reading.thread === open ? reading.count : 0;
  const got = await ask({ op, space, thread: open, count, seen: inFront() });
  const draw = () => { if (here()) drawThread(got); };
  draw();
  if (await loadProfiles(got.posts.map((p) => p.author))) draw();
}

function drawThread({ thread, count, posts, older, missing }) {
  reading = { thread, count };
  pane("thread-pane");
  $("older-posts").hidden = !older;
  $("older-posts-text").textContent = !missing ? "Showing the newest posts."
    : `Showing the newest posts; ${missing} older one${missing === 1 ? " is" : "s are"} not read.`;
  for (const p of posts) if (p.isNew) fresh.add(p.link);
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
  const putBack = holdPlace(), form = $("reply"), main = $("main");
  if ($("posts").contains(form)) $("thread-pane").append(form);
  $("posts").replaceChildren(...(start ? [draw(start, 0)] : []), ...top.map((p) => draw(p, 1)));
  drawReply();
  if (!arriving) return putBack();
  arriving = false;
  const first = cards().find((c) => fresh.has(c.parentElement.dataset.link));
  main.scrollTop = first ? main.scrollTop + topOf(first) - topOf(main) : 0;
}

/** The posts as drawn, each without those under it, from the top down. */
const cards = () => [...document.querySelectorAll("#posts .post > .card")];
const cardOf = (link) => cards().find((c) => c.parentElement.dataset.link === link);
const topOf = (node) => node.getBoundingClientRect().top;
/** Before the thread is drawn again: what one is at is to stay where it is, which is the form
 *  while one writes in it, and else the first post in view. Answers how to put it back there. */
function holdPlace() {
  const main = $("main"), form = $("reply");
  const field = form.contains(document.activeElement) && document.activeElement;
  const inView = (c) => c.getBoundingClientRect().bottom > topOf(main);
  const link = cards().find(inView)?.parentElement.dataset.link;
  const at = () => (field ? form : cardOf(link)), was = at() && topOf(at());
  return () => {
    if (field && document.activeElement !== field) field.focus({ preventScroll: true });
    if (at()) main.scrollTop += topOf(at()) - was;
  };
}

/** One post: who wrote it and when, its text and image, and what may be done with it. */
function postEl(p, text, isStart) {
  const node = el("div", { className: `post${p.author === me ? " mine" : ""}${isStart ? " start" : ""}` });
  node.dataset.link = p.link;
  const meta = el("div", { className: "meta" }, who(p.author));
  if (fresh.has(p.link)) meta.append(el("span", { className: "badge news", textContent: "new" }));
  if (p.device) meta.append(el("span", {}, `(${p.device})`));
  meta.append(el("span", { textContent: when(p.time) }));
  if (p.edited) meta.append(el("span", { className: "edited", textContent: "edited" }));
  if (p.astray) {
    meta.append(el("span", { className: "edited", textContent: "answers an older post" }));
  }
  const body = p.deleted ? el("div", { className: "body gone", textContent: "(deleted)" })
    : p.text === null ? el("div", { className: "body gone", textContent: "(not held)" })
    : el("div", { className: `body${onlyEmoji(text.trim()) ? " big" : ""}`, textContent: text });
  const card = el("div", { className: "card" }, meta, body);
  if (p.image && !p.deleted) card.append(lazyImage(p));
  const actions = el("div", { className: "actions" }, button("Reply", () => replyTo(p)));
  if (p.author === me && !p.deleted) {
    actions.append(button("Edit", () => editPost(p, text)), deleteButton(p.link));
  }
  card.append(actions);
  node.append(card);
  return node;
}
/** Delete a post for everyone, on the second click: the view's sandbox has no confirm(). */
function deleteButton(link) {
  const b = button(sure.has(link) ? "Sure? Delete" : "Delete", () => {
    if (!sure.has(link)) {
      sure.add(link);
      b.textContent = "Sure? Delete";
      return;
    }
    sure.delete(link);
    send(async (here) => {
      const thread = open;
      await ask({ op: "delete", space, thread, link });
      if (here()) await showThread(thread);
    });
  });
  return b;
}

// ── images, fetched only when shown ──────────────────────────────────────────────────────
// A post names its image by hash and size, and the guest fetches the image from the members
// only when asked: here, when its place in the thread scrolls into view.

/** Images fetched, by hash: an object URL each. */
const shownImages = new Map();
const imageWatch = new IntersectionObserver((seen) => {
  for (const e of seen) if (e.isIntersecting) { imageWatch.unobserve(e.target); void loadImage(e.target); }
}, { rootMargin: "300px" });

/** Post `p`'s image: drawn if fetched already, else a place for it, fetched once it is seen,
 *  which shows the post's thumbnail meanwhile, and if nobody linked has the image. */
function lazyImage(p) {
  const ref = p.image;
  const box = el("button", { type: "button", className: "post-image pending" });
  if (ref.thumb.length) box.append(el("img", { className: "thumb", src: pictureUrl(p.link + ref.hash, ref.thumb), alt: "" }));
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
    const url = jpegUrl(image);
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
  visit++;
  const here = stay();
  pane("copies-pane");
  const c = await ask({ op: "copies", space });
  if (!here()) return;
  drawCopies(c);
  const ids = [...c.authors, ...c.holders].map((x) => x.id).filter(Boolean);
  if ((await loadProfiles(ids)) && here()) drawCopies(c);
}

/** A name with its device's, where that has one. */
const onDevice = (name, device) => (device ? `${name} (${device})` : name);
/** What a member that keeps posts is called. */
const holderName = (h) => onDevice(h.id ? nameOf(h.id) : short(h.peer), h.device);

function drawCopies({ me: mine, device, authors, holders }) {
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
  drawMap(mine, device, authors, holders);
}

/** One member that keeps this node's posts, and how sure that is. */
function holderRow(h, what) {
  const bits = [what, h.live ? "linked now" : `as of ${ago(h.at)}`];
  if (h.proved) bits.push("checked");
  return el("li", {}, avatar(h.id && profiles[h.id]), `${holderName(h)} · ${bits.join(" · ")}`);
}

/** The space as a table: a row for each member's posts, a column for each who keeps some. */
function drawMap(mine, device, authors, holders) {
  const mark = { current: "●", older: "◐" };
  const head = el("tr", {}, el("th", { textContent: "posts of" }), el("th", {}, onDevice("you", device)),
    ...holders.map((h) => el("th", { className: h.live ? "live" : "", title: h.live ? "linked now" : `as of ${ago(h.at)}` },
      holderName(h))), el("th"));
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

/** Draw the form as the draft has it. It is moved only if it has to be, as that takes the
 *  focus from it. */
function drawReply() {
  const { answering, editing } = draft, form = $("reply"), p = editing ?? answering;
  $("send").textContent = editing ? "Save" : "Reply";
  $("stop-reply").hidden = !p;
  $("answering").textContent = editing ? "editing your post"
    : answering ? `answering ${nameOf(answering.author)}` : "";
  $("reply-title").hidden = !editsStart(draft);
  const place = (p && cardOf(p.link)) ?? $("thread-pane");
  if (form.parentElement !== place) place.append(form);
  form.hidden = false;
  drawAttached("reply");
}
/** Whether a draft edits the start of the thread open, which has its title. */
const editsStart = (d) => !!d.editing && d.editing.id === open;
/** Take the draft's words from the form, or put them in it. */
function keepWords() {
  draft.text = $("reply-text").value;
  draft.title = $("reply-title").value;
}
function putWords() {
  $("reply-text").value = draft.text;
  $("reply-title").value = draft.title;
}
/** Have the form go on with what was being written in `thread`. */
function openDraft(thread) {
  keepWords();
  if (!drafts.has(thread)) drafts.set(thread, noDraft());
  draft = drafts.get(thread);
  putWords();
}
/** Answer `p`, with what is written already, unless that is an edit. */
function replyTo(p) {
  if (draft.editing) endDraft(draft);
  draft.answering = p;
  drawReply();
  $("reply-text").focus();
}
/** Edit one of this node's posts in the form, under it: its `text`, and a start's title. */
function editPost(p, text) {
  keepWords();
  const kept = draft.editing ? draft.kept : { ...draft };
  Object.assign(draft, noDraft(), { editing: p, image: p.image, text: text ?? "", kept });
  if (editsStart(draft)) [draft.title] = (p.text ?? "").split("\n");
  putWords();
  drawReply();
  $("reply-text").focus();
}
/** Be done with draft `d`, sent or given up: back to the reply an edit came in the way of, or to
 *  answering the thread, at its end. */
function endDraft(d) {
  Object.assign(d, noDraft(), d.kept);
  if (d !== draft) return;
  putWords();
  drawReply();
}

// ── images and emoji ─────────────────────────────────────────────────────────────────────

const attachedTo = (which) => (which === "start" ? starting : draft);
/** Draw what is attached to the new thread, or to the reply. */
function drawAttached(which) {
  const box = $(`${which}-image`);
  box.replaceChildren();
  // A new image, or the image an edited post shows already, by its reference.
  const of = attachedTo(which), { image } = of;
  if (!image) return;
  const remove = el("button", { type: "button", className: "small", textContent: "Remove image" });
  remove.addEventListener("click", () => { Object.assign(of, { image: null, touched: true }); drawAttached(which); });
  const url = image.url ?? shownImages.get(image.hash) ?? pictureUrl(draft.editing.link + image.hash, image.thumb);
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
  const of = attachedTo(which);
  const bytes = await encodeJpeg(file, { side: IMAGE_SIDE, maxBytes: IMAGE_BYTES, minSide: 320 });
  if (!bytes) throw new Error("That image could not be made small enough.");
  const thumb = await encodeJpeg(file, { side: THUMB_SIDE, maxBytes: THUMB_BYTES, minSide: 48 });
  of.image = { bytes, thumb: thumb ?? undefined, url: jpegUrl(bytes) };
  of.touched = true;
  drawAttached(which);
}));

for (const b of document.querySelectorAll("[data-emoji]")) emojiButton(b, $(b.dataset.emoji));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeLightbox();
});

function openLightbox(src) { $("lightbox-img").src = src; $("lightbox").classList.add("open"); }
function closeLightbox() { $("lightbox").classList.remove("open"); $("lightbox-img").removeAttribute("src"); }
$("lightbox").addEventListener("click", closeLightbox);

// ── the rest of what a person does here ──────────────────────────────────────────────────

$("space").addEventListener("change", () => { space = chosenSpace = $("space").value; run(showThreads); });
// Focus only on a person's own click: a view may not take focus without one.
$("new").addEventListener("click", (e) => {
  starting.image = null;
  drawAttached("start");
  visit++;
  pane("start-pane");
  if (e.isTrusted) $("title").focus();
});
$("cancel").addEventListener("click", () => run(showThreads));
$("copies-btn").addEventListener("click", () => run(showCopies));
$("copies-back").addEventListener("click", () => run(showThreads));
$("back").addEventListener("click", () => run(showThreads));
/** Take more of the space, `op` "older" or "all", and draw its threads again. */
const more = (op) => run(() => listThreads(stay(), op));
$("older-btn").addEventListener("click", () => more("older"));
$("all").addEventListener("click", () => more("all"));
$("older-posts-btn").addEventListener("click", () => run(() => readThread(stay(), "olderPosts")));
$("stop-reply").addEventListener("click", () => endDraft(draft));
/** A new image chosen, as the guest takes it: the image and its thumbnail. */
const attachment = (image) => ({ image: image?.bytes ?? null, thumb: image?.thumb });
$("start").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("title").value.trim();
  if (!title || !space) return;
  send(async (here) => {
    const { thread } = await ask({ op: "start", space, title, text: $("text").value, ...attachment(starting.image) });
    $("title").value = $("text").value = "";
    starting.image = null;
    drawAttached("start");
    if (here()) await showThread(thread);
  });
});
$("reply").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("reply-text").value.trim(), thread = open, sent = draft;
  const { answering, editing, image, touched } = sent;
  const title = editsStart(sent) ? $("reply-title").value.trim() : undefined;
  if (title === "") return notice("A thread needs a title.");
  if ((!text && !image && !title) || !thread) return;
  send(async (here) => {
    if (editing) {
      await ask({ op: "edit", space, thread, link: editing.link, title, text, ...(touched ? attachment(image) : {}) });
    } else {
      await ask({ op: "reply", space, thread, parent: answering?.link ?? null, text, ...attachment(image) });
    }
    endDraft(sent);
    if (here()) await showThread(thread);
  });
});

// The overview is got to again with each new context, whose peers the guest catches up with by
// itself, and whenever the view is shown, and the members are asked for news. An open thread
// is drawn again, as what came while it was hidden is seen only now.
const refresh = (asking) => {
  if (ctx && atOverview()) run(() => showThreads(asking));
  else if (ctx && open) run(() => readThread(stay()));
};
app.onContext((c) => {
  ctx = c;
  refresh(false);
});
app.onShown(() => refresh(true));
document.addEventListener("visibilitychange", () => { if (inFront()) refresh(true); });
/** Draw what is in front again, as the guest has read something more: once more after that if
 *  it read on meanwhile. */
let stale = false, redrawing = false;
async function redraw() {
  stale = true;
  if (redrawing) return;
  redrawing = true;
  try {
    while (stale) {
      stale = false;
      if (!$("copies-pane").hidden) await showCopies();
      else if (open) await readThread(stay());
      else if (atOverview()) await listThreads(stay());
    }
  } finally { redrawing = false; }
}
app.on("changed", (m) => { if (m.space === space) run(redraw); });
app.ready();
