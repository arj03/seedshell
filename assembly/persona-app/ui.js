// Persona's view: where a persona is made from a phrase, or its devices are changed with one, and
// where this node says which persona it is. The phrase lives here alone, for as long as it is
// shown or typed: the view derives the top key from it (phrase.js, `app.keysOf`), asks the guest
// what that key is to sign (`draft`), and has the shell sign it (`app.sign`). A browser becomes
// a device by restarting with a new random key (`app.boot`) on what it keeps, with a note for the
// guest: the persona's id. The shell hands it the note after every boot.
//
// A browser becomes a device with no phrase too: it restarts the same way and shows a code, which
// the user types on a device the persona has.
//
// It is also where the persona's profile is set: a nick, and a small picture, cut here to a
// square JPEG of at most PICTURE_BYTES, which the guest signs with this node's key.
//
//   call    { op: "status" } | { op: "find", id } | { op: "profile", nick, picture } |
//           { op: "confirm", cuts }, the posts shown are the latest, and where retired devices'
//           are cut | { op: "add", code, name, over } and { op: "retire", ref, count }, the
//           devices below this one | { op: "draft", ... } and { op: "say", ... }, what the phrase signs
//   render  { type: "status" }, after a boot; { type: "changed" }, something taken from a peer
/** A persona id as this view shows it: its first 16 digits. */
const long = (h) => (h ? short(h, 16) + "…" : "?");

/** Where this node stands, as a headline and what it means. */
const STATES = {
  own: ["This browser's own persona",
    "It has no recovery phrase: it lasts as long as this browser keeps its key, and nothing " +
    "restores it anywhere else. Create one from 12 words you write down for a persona you can " +
    "restore on another device, with a linked peer or keeper that holds it."],
  current: [null, "This browser is one of its devices, and writes as you with a key of its " +
    "own."],
  asking: [null, "Not one of its devices yet. Open Persona on one that is, while the two are " +
    "linked, and type this code under Your devices:"],
  retired: [null, "This browser's key no longer counts: it was retired."],
  closed: [null, "The persona was closed with its phrase, and counts for nothing now. Stop " +
    "using it here, and create another."],
};
const PROFILE_NOTE = "What peers and every app call you. Your persona's key signs it and your peers keep it, so it comes back after a reload or, on a new device, from a peer that kept it. It is your own word, not proof of who you are.";

let status = null;
/** The phrase being shown or typed, once derived: { words, seed, top, id, created }, `seed` and
 *  `top` the top key's; and of a persona found, `found`, and what the user `says` of each of its
 *  devices, by its key's ref: "use" or "retired". */
let chosen = null;
/** The ref of the device the user is about to retire. */
let retiring = null;

/** A profile picture's side in pixels, and its most bytes (the guest's MAX_PICTURE). */
const PICTURE_SIDE = 96, PICTURE_BYTES = 16 * 1024;
/** The profile as edited and not saved yet: `{ nick?, picture? }`, picture bytes or null. */
let draft = {};

const { ask } = app;

function draw() {
  const show = (id, on) => { $(id).hidden = !on; };
  const s = status ?? { state: "own" };
  $("who").textContent = s.id ? `persona ${long(s.id)}` : "no persona";
  const [title, detail] = STATES[s.state] ?? [null, s.state];
  $("kind").textContent = title ?? `Persona ${long(s.id)}`;
  $("standing").textContent = detail;
  $("code").textContent = s.state === "asking" ? s.code.replace(/.{4}(?=.)/g, "$& ") : "";
  // Creating or restoring a persona, or joining one, is a screen of its own.
  const restoring = !!chosen && !chosen.created && !chosen.joining;
  show("me", !chosen);
  show("active", !!s.id && !chosen);
  show("start", !s.id && !chosen);
  show("create-pane", !!chosen?.created);
  show("restore-pane", restoring);
  show("join-pane", !!chosen?.joining);
  show("new-key", s.state === "retired" || s.state === "current");
  if (restoring) drawFound();
  drawLatest(s);
  drawProfile(s);
  drawDevices(s);
}

/** Where the user cuts a device's posts, or what it did to the persona: by the list's name, how
 *  many updates are kept. How many of each list are shown. */
const cuts = new Map();
let shows = 10;
const timeText = (ms) => new Date(ms).toLocaleString();
/** The rows of `list`, each { count, time, text }, the last signed first, as whoever writes a
 *  post sets its time. From each on it can be cut, with all after it. `kept` is how many updates
 *  are now, where that is not all. */
function cutRows(name, list, kept = Infinity) {
  const keeps = cuts.get(name) ?? kept;
  return list.slice(-shows).reverse().map(({ count, time, text }) => {
    const gone = count > keeps, title = "This and all it signed after it goes, for everyone";
    const button = el("button", { className: "small", title }, gone ? "Keep" : "Cut from here");
    button.addEventListener("click", () => {
      cuts.set(name, gone ? count : count - 1);
      draw();
    });
    const says = `${text ?? "a post whose text is not here"} · ${timeText(time)} `;
    return el("li", { className: gone ? "gone" : "" }, says, count ? button : "");
  });
}
const actsOf = (d) => cutRows(d.ref, d.acts, d.counts);
/** The devices of `all` a new one may take over from, as `pick`'s choices: the one picked before
 *  stays so, or else `first` is. */
function drawPlace(pick, all, first = "") {
  const was = all.some((d) => d.ref === pick.value) ? pick.value : first;
  pick.replaceChildren(el("option", { value: "" }, "a new device"), ...all.map((d) =>
    el("option", { value: d.ref }, `taking over from ${d.name} ${short(d.key)}`)));
  pick.value = was;
}
/** What the user says of device `d` as it is retired: how many updates of what it did are kept,
 *  or null where that is as it was. */
const countOf = (d) => cuts.get(d.ref) ?? (d.retired ? null : d.counts);

/** The persona's devices, and on one that is above others what changes those. */
function drawDevices(s) {
  const { devices = [] } = s;
  $("devices").hidden = !!chosen || !s.self || !s.id;
  $("devices-add").hidden = s.held;
  $("devices-list").replaceChildren(...devices.flatMap((d) => {
    const says = [d.name, short(d.key), d.key === me && "this one", d.retired && "retired"];
    const row = el("li", {}, says.filter(Boolean).join(" · "), " ");
    if (!d.below || s.held || (d.retired && !d.acts.length)) return [row];
    const sure = retiring === d.ref, what = d.retired ? "Cut what it did" : "Retire";
    const title = d.retired ? "" : "It can post no more, and what it posted stays";
    const button = el("button", { className: "small", title }, sure ? `Sure? ${what}` : what);
    button.addEventListener("click", () => run(async () => {
      if (sure) await change({ op: "retire", ref: d.ref, count: countOf(d) });
      retiring = sure ? null : d.ref;
      draw();
    }));
    row.append(button);
    if (!sure || !d.acts.length) return [row];
    const asks = "What it did here. If someone else had it, cut from the first that is not yours:";
    return [row, el("li", { className: "muted" }, asks), ...actsOf(d)];
  }));
  drawPlace($("device-place"), devices.filter((d) => d.below));
  $("device-name").hidden = $("device-place").value !== "";
}
/** Change the devices, and draw where that leaves them. */
async function change(request) {
  status = await ask(request);
  draw();
}

const APP_NAMES = { forum: "Forum", circles: "Circles", persona: "Your profile" };
const nameOf = (p) => p.nick ?? short(p.peer);
/** The version picked of a tree of which there are two, by its key and tree: its top. */
const picked = new Map();
const versionOf = ({ key, tree, versions }) =>
  versions.find((v) => v.top === picked.get(key + tree)) ?? versions[0];

/** Who has version `v` of some posts, and when its last was signed. */
function versionText(v) {
  const who = v.peers.map((p) => `${nameOf(p)} has ${p.same ? "the same" : "an older copy"}`);
  const some = v.whole ? [] : ["some of your posts are not here yet"];
  const when = v.posts.length ? timeText(v.posts.at(-1).time) : "no posts";
  return [when, ...who, ...some].join(" · ");
}
/** A version of a tree's posts to pick, where it has more than one. */
function versionRow(q, v) {
  const box = el("input", { type: "radio", checked: v === versionOf(q) });
  box.addEventListener("change", () => {
    picked.set(q.key + q.tree, v.top);
    draw();
  });
  return el("li", {}, el("label", {}, box, ` ${versionText(v)}`));
}
/** The posts of the trees `found`, each under its app and device. This browser's own are only
 *  shown. */
const foundRows = (found) => found.flatMap((q) => {
  const v = versionOf(q), device = q.device ? ` from ${q.device}` : "";
  const name = `${APP_NAMES[q.app] ?? q.app}${device}`, two = q.versions.length > 1 && !q.own;
  const posts = q.own ? v.posts.map((p) => ({ ...p, count: 0 })) : v.posts;
  return [el("li", { className: "latest-app" }, two ? name : `${name} · ${versionText(v)}`),
    ...(two ? q.versions.map((x) => versionRow(q, x)) : []), ...cutRows(v.top, posts)];
});

/** The posts the user is asked of: of the device this one took over from, and this browser's own
 *  where it lost some. */
function drawLatest({ latest = [], held }) {
  const two = latest.filter((q) => q.versions.length > 1);
  $("latest").hidden = !!chosen || !(held || latest.length);
  $("latest-none").hidden = latest.length > 0;
  $("latest-pick").hidden = latest.every((q) => q.own);
  $("latest-two").hidden = !two.some((q) => !q.own);
  $("latest-same-key").hidden = !two.some((q) => q.own);
  $("latest-older").hidden = !latest.some((q) => versionOf(q).posts.length > shows);
  $("latest-held").hidden = !held;
  $("latest-list").replaceChildren(...foundRows(latest));
}

/** On typing a phrase: what the linked peers know of its persona, and what the user says of its
 *  devices. */
function drawFound() {
  const f = chosen.found;
  $("found").hidden = !f;
  if (!f) return;
  $("found-text").textContent = f.closed
    ? `Persona ${long(chosen.id)} counts for nothing now: it was closed.`
    : !f.known
      ? `Nobody linked knows persona ${long(chosen.id)} yet. If it was never used anywhere, ` +
        "use it here. If it was, join a room with someone who has met you on the Network tab, " +
        "then continue again."
      : `Found persona ${long(chosen.id)}. Say of each device whether you still use it:`;
  $("found-use").hidden = f.closed;
  // One the phrase itself added is what this browser most likely takes over from.
  const place = $("found-place"), first = f.devices.findLast((d) => d.first)?.ref;
  drawPlace(place, f.devices, chosen.placed ? "" : first);
  chosen.placed = true;
  $("found-name").hidden = place.value !== "";
  const asIs = (d) => (d.retired ? "retired" : "use");
  $("found-devices").replaceChildren(...f.devices.flatMap((d) => {
    const options = ["use", "retired"].map((value) =>
      el("option", { value }, value === "use" ? "in use" : "retired"));
    const over = d.ref === place.value;
    const pick = el("select", { disabled: d.retired || over }, ...options);
    pick.value = over ? "retired" : (chosen.says[d.ref] ??= asIs(d));
    pick.addEventListener("change", () => {
      chosen.says[d.ref] = pick.value;
      draw();
    });
    const row = el("li", {}, `${d.name} · ${short(d.key)} `, pick);
    return [row, ...(pick.value === "retired" ? actsOf(d) : [])];
  }));
  $("only-say").hidden = chosen.id !== status?.id || status.state !== "current";
  $("close").hidden = !f.known;
  $("close").textContent = CLOSE;
}

/** The profile section, for a node that holds the current key of its persona (`self`): one
 *  from a phrase, or the browser's own. */
function drawProfile(s) {
  const mine = !!s.self && !chosen;
  $("profile").hidden = !mine;
  if (!mine) return;
  $("profile-note").textContent = PROFILE_NOTE;
  const held = s.profile ?? { nick: "", picture: null };
  if (draft.nick === undefined && document.activeElement !== $("nick")) $("nick").value = held.nick;
  const picture = draft.picture !== undefined ? draft.picture : held.picture;
  $("picture").hidden = !picture;
  $("no-picture").hidden = !!picture;
  if (picture) $("picture").src = draft.url ?? pictureUrl(held.hash, picture);
  $("unpick").hidden = !picture;
}

async function refresh() {
  status = await ask({ op: "status" });
  draw();
  if (status.self && !copiesAsked) { copiesAsked = true; await showCopies(); }
}

// ── who keeps this persona ──────────────────────────────────────────────────────────────
let copiesAsked = false;
async function showCopies() {
  const { holders } = await ask({ op: "copies" });
  $("copies").hidden = !holders;
  if (!holders) return;
  const current = holders.filter((h) => h.keys === "current");
  const since = (h) => (h.live ? "linked now" : `as of ${new Date(h.at * 1000).toLocaleString()}`);
  $("copies-text").textContent = current.length
    ? `${current.length} peer${current.length === 1 ? " keeps" : "s keep"} your persona as it is.`
    : "No peer has your persona as it is: link to someone, and it is theirs to keep too.";
  $("copies-list").replaceChildren(...holders.map((h) => el("li", {}, `${h.nick ?? short(h.peer)} · ` +
    [{ current: "its devices", older: "an older copy" }[h.keys], h.profile && "your profile",
      since(h)].filter(Boolean).join(" · "))));
}
$("copies-again").addEventListener("click", () => run(showCopies));
$("latest-again").addEventListener("click", () => run(refresh));
$("latest-older").addEventListener("click", () => {
  shows += 50;
  draw();
});
$("confirm").addEventListener("click", () => run(async () => {
  const answer = {};
  for (const q of status.latest) {
    const { top, end } = versionOf(q);
    if (!q.own) (answer[q.key] ??= {})[q.tree] = { top, end, count: cuts.get(top) ?? end };
  }
  status = await ask({ op: "confirm", cuts: answer });
  draw();
}));

/** What the words give, derived once per change of them: the KDF is slow on purpose. */
async function derive(words, created) {
  const normal = await PersonaPhrase.normalise(words);
  if (chosen?.words === normal) return chosen;
  notice("Deriving from the phrase…");
  const root = await PersonaPhrase.root(normal);
  const { seed, top, id } = await PersonaPhrase.topOf(root, app.keysOf);
  chosen = { words: normal, seed, top, created, id: toHex(id), says: {} };
  notice(`This phrase makes persona ${long(chosen.id)}.`);
  return chosen;
}

/** What the phrase signs, for the guest's `say`: that the devices the user says so of are
 *  retired, and `more`, the rest of the guest's `draft`. */
async function signed(more) {
  const { top, seed, says, found } = chosen, salt = crypto.getRandomValues(new Uint8Array(4));
  const retire = (found?.devices ?? [])
    .filter((d) => says[d.ref] === "retired" || d.ref === more.over)
    .map((d) => ({ ref: d.ref, count: countOf(d) })).filter((d) => d.count !== null);
  const { ref, posts, bodies, message } = await ask({ op: "draft", top, salt, retire, ...more });
  return { top, ref, posts, bodies, sig: await app.sign(seed, message) };
}

/** Ask the shell to restart as a device the phrase adds, called `name`, or that takes over
 *  from the one whose key is `over`. Where the persona is this browser's already, what it
 *  keeps comes along. */
async function start(name, over = null) {
  const id = fromHex(chosen.id);
  if (!chosen.next) {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const request = await PersonaPhrase.request(id, seed, app.keysOf, app.sign);
    await ask({ op: "say", ...(await signed({ request, name, over })) });
    chosen.next = seed;                    // a restart that is refused is asked for again
  }
  app.boot(chosen.next, id, true);
  notice("The shell asks you to confirm, then the browser restarts as this persona.");
}

$("create").addEventListener("click", () => run(async () => {
  const words = await PersonaPhrase.newPhrase(crypto.getRandomValues(new Uint8Array(16)));
  $("phrase").textContent = words;
  chosen = null;
  await derive(words, true);
  draw();
}));
for (const id of ["restore", "move-on"]) {
  $(id).addEventListener("click", () => {
    chosen = { created: false };
    notice("");
    draw();
  });
}
const cancel = () => { chosen = null; $("words").value = ""; $("phrase").textContent = ""; notice(""); draw(); };
for (const id of ["cancel", "cancel-restore", "cancel-join"]) {
  $(id).addEventListener("click", cancel);
}

/** Ask the shell to restart the browser with a new key, as a device of persona `id`. */
function startDevice(id) {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("A persona id is 64 hex digits.");
  app.boot(crypto.getRandomValues(new Uint8Array(32)), fromHex(id), true);
  notice("The shell asks you to confirm, then the browser restarts and shows a code.");
}
$("join").addEventListener("click", () => { chosen = { joining: true }; notice(""); draw(); });
$("join-use").addEventListener("click", () =>
  run(async () => startDevice($("join-id").value.trim().toLowerCase())));
$("new-key").addEventListener("click", () => run(async () => startDevice(status.id)));
$("device-add").addEventListener("click", () => run(async () => {
  const code = $("device-code").value, name = $("device-name").value;
  await change({ op: "add", code, name, over: $("device-place").value || null });
  $("device-code").value = $("device-name").value = "";
  notice("It is one of your devices now.");
}));
// The words typed are looked up among the linked peers, which say which devices the persona has.
$("find").addEventListener("click", () => run(async () => {
  const c = await derive($("words").value, false);
  c.found = await ask({ op: "find", id: c.id });
  c.says = {};
  c.placed = false;
  notice("");
  draw();
}));
// Closing takes a second click: the persona then counts for nothing anywhere it reaches.
const CLOSE = "Close it for good";
$("close").addEventListener("click", () => run(async () => {
  if ($("close").textContent === CLOSE) {
    $("close").textContent = `Sure? ${CLOSE}`;
    return;
  }
  const { says } = chosen;
  for (const ref of Object.keys(says)) says[ref] = "retired";
  status = await ask({ op: "say", ...(await signed({ close: true })) });
  cancel();
  notice("The persona is closed. Create another, and tell those who know you.");
}));
$("only-say").addEventListener("click", () => run(async () => {
  status = await ask({ op: "say", ...(await signed({})) });
  cancel();
  notice("Your devices are as you said.");
}));
$("words").addEventListener("input", () => {
  if (!chosen?.found) return;
  chosen.found = null;
  draw();
});
$("use").addEventListener("click", () => run(() => start($("use-name").value)));
$("found-start").addEventListener("click", () =>
  run(() => start($("found-name").value, $("found-place").value || null)));
for (const id of ["found-place", "device-place"]) $(id).addEventListener("change", draw);
$("copy").addEventListener("click", () => copyText(status.id));
$("forget").addEventListener("click", () => {
  app.boot(null);
  notice("The shell asks you to restart the browser as its own key.");
});

$("nick").addEventListener("input", () => { draft.nick = $("nick").value; });
$("nick").addEventListener("keydown", (e) => { if (e.key === "Enter") $("save").click(); });
$("pick").addEventListener("click", () => $("picture-file").click());
$("picture-file").addEventListener("change", () => run(async () => {
  const file = $("picture-file").files?.[0];
  $("picture-file").value = "";
  if (!file) return;
  const bytes = await encodeJpeg(file, { side: PICTURE_SIDE, maxBytes: PICTURE_BYTES, square: true });
  if (!bytes) throw new Error("That picture could not be made small enough.");
  draft.picture = bytes;
  draft.url = jpegUrl(bytes);
  notice("Save to sign the new picture.");
  draw();
}));
$("unpick").addEventListener("click", () => { draft.picture = null; draft.url = undefined; notice("Save to sign the profile without a picture."); draw(); });
$("save").addEventListener("click", () => run(async () => {
  const held = status?.profile ?? { nick: "", picture: null };
  const picture = draft.picture !== undefined ? draft.picture : held.picture;
  status = await ask({ op: "profile", nick: $("nick").value, picture });
  draft = {};
  notice(status.profile?.nick ? `You are now known as ${status.profile.nick}.` : "You no longer have a nick.");
  draw();
}));

// The shell says when it does not restart the browser as asked, and why.
window.addEventListener("message", (e) => {
  if (e.source === window.parent && e.data?.type === "boot-refused") notice(`The browser was not restarted: ${e.data.why}.`);
});

/** This node's key, in hex. */
let me = null;
app.onContext((ctx) => { me = ctx.me; run(refresh); });
app.onShown(() => run(refresh));
app.on("changed", () => run(refresh));
app.on("status", (s) => { status = s; draw(); });
app.ready();
