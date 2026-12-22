// Persona's view: where a persona is made from a phrase, or restored from one, and where this
// node says which persona it is. The phrase lives here alone, for as long as it is shown or
// typed: the view derives the epoch's seed and what the guest needs from it (phrase.js),
// asks the shell for the public keys only its crypto derives (`app.keysOf`), has it sign the
// epoch's record with the recovery key (`app.sign`), and asks it to restart the browser as the
// node that seed gives (`app.boot`), keeping a note for the guest: [persona id][epoch][how it
// came by the key][the record as the recovery key signed it]. The shell hands the note to the
// guest after every boot, and the guest signs the record too if it names this node's key. With
// the phrase, the view can also close a persona.
//
// A browser becomes one of a persona's devices with no phrase: it restarts with a key of its
// own, from a random seed, and shows a code, which the user types on the main device.
//
// It is also where the persona's profile is set: a nick, and a small picture, cut here to a
// square JPEG of at most PICTURE_BYTES, which the guest signs with the persona's key.
//
//   call    { op: "status" } | { op: "find", id } | { op: "profile", nick, picture } |
//           { op: "confirm", kept }, the posts shown are the latest, and of each question the ids
//           of those kept and the trees shown | { op: "add", code, name, place } and
//           { op: "retire", ref }, the main device's list of the others | { op: "close",
//           record }, the record that closes a persona
//   render  { type: "status" }, after a boot; { type: "changed" }, a log or a profile taken
//           from a peer
/** A persona id as this view shows it: its first 16 digits. */
const long = (h) => (h ? short(h, 16) + "…" : "?");

/** Where this node stands, as a headline and what it means. */
const STATES = {
  own: ["This browser's own persona",
    "It has no recovery phrase: it lasts as long as this browser keeps its key, and nothing " +
    "restores it anywhere else. Create one from 12 words you write down for a persona you can " +
    "restore on another device, with a linked peer or keeper that holds its history."],
  current: [null,
    "It comes from your recovery phrase: this persona, with its nick and picture, can be " +
    "restored on this browser or another when a linked peer or keeper holds its history and " +
    "profile."],
  waiting: [null, "Waiting for the persona's history from a peer before this browser can take it over: join a room with someone who has met you."],
  rotated: [null, "The persona has moved on to a newer key, on another device: this browser's key no longer counts for it."],  frozen: [null, "The persona's history forked, which proves the phrase was stolen: it is frozen, and counts for nothing now."],
  closed: [null, "The persona was closed with its phrase, and counts for nothing now. Stop " +
    "using it here, and create another."],
  refused: [null, "The persona app refused to sign this browser's record."],
};
/** The same for a browser that is to be one of a persona's devices. */
const DEVICE_STATES = {
  ...STATES,
  asking: [null, "Not one of its devices yet. Open Persona on your main device, while the " +
    "two are linked, and type this code under Your devices:"],
  current: [null, "This browser is one of its devices, and writes as you with a key of its " +
    "own. Your main device keeps the list of them."],
  rotated: [null, "This browser's key no longer counts: your main device retired it, or put " +
    "another in its place."],
};
/** The epoch that says, in the note kept with a seed, that it is a device's: the guest's. */
const ASKS = 0xffffffff;
const PROFILE_NOTE = "What peers and every app call you. Your persona's key signs it and your peers keep it, so it comes back after a reload or, on a new device, from a peer that kept it. It is your own word, not proof of who you are.";

let status = null;
/** The phrase being shown or typed, once derived: `{ words, root, created }`. */
let chosen = null;

/** A profile picture's side in pixels, and its most bytes (the guest's MAX_PICTURE). */
const PICTURE_SIDE = 96, PICTURE_BYTES = 16 * 1024;
/** The profile as edited and not saved yet: `{ nick?, picture? }`, picture bytes or null. */
let draft = {};

/** Call the guest; an error answered is thrown. */
async function ask(request) {
  const answer = await app.call(request);
  if (!answer.ok) throw new Error(answer.error);
  return answer;
}

function draw() {
  const show = (id, on) => { $(id).hidden = !on; };
  const s = status ?? { state: "own" };
  $("who").textContent = s.id ? `persona ${long(s.id)}` : "no persona";
  const [title, detail] = (s.device ? DEVICE_STATES : STATES)[s.state] ?? [null, s.state];
  const key = s.epoch ? ` · key ${s.epoch + 1}, after ${s.epoch} move${s.epoch === 1 ? "" : "s"}` : "";
  $("kind").textContent = title ?? `Persona ${long(s.id)}${key}`;
  $("standing").textContent = detail + (s.why ? ` (${s.why})` : "");
  $("code").textContent = s.state === "asking" ? s.code.replace(/.{4}(?=.)/g, "$& ") : "";
  // Creating or restoring a persona, or joining one, is a screen of its own.
  const restoring = !!chosen && !chosen.created && !chosen.joining;
  show("me", !chosen);
  show("active", !!s.id && !chosen);
  show("start", !s.id && !chosen);
  show("create-pane", !!chosen?.created);
  show("restore-pane", restoring);
  show("join-pane", !!chosen?.joining);
  // The persona's key moves on with the phrase, which makes any other browser the main one.
  $("move-on").textContent = s.device || s.state === "rotated"
    ? "Make this the main device" : "Move to its next key";
  $("new-key").textContent = s.device ? "Give this device a new key"
    : "Use it here as a device";
  show("new-key", s.state === "rotated" || (!!s.device && s.state === "current"));
  if (restoring) drawFound();
  drawLatest(chosen ? null : s.latest);
  drawProfile(s);
  drawDevices(s);
}

/** A button that asks `request` of the guest on a second click. */
function armed(label, title, request) {
  const b = el("button", { className: "small", title }, label);
  b.addEventListener("click", () => {
    if (b.textContent === label) {
      b.textContent = `Sure? ${label}`;
      return;
    }
    run(() => change(request));
  });
  return b;
}
/** Change the list of devices, and draw where that leaves it. */
async function change(request) {
  status = await ask(request);
  draw();
}

/** The persona's devices, on any of them, and on the main one what changes them. */
function drawDevices(s) {
  const main = s.state === "current" && !s.device, { devices = [] } = s;
  $("devices").hidden = !!chosen || !s.self || !s.id || (!main && !devices.length);
  $("devices-add").hidden = !main || s.held;
  $("devices-list").replaceChildren(...devices.map(({ name, key, ref, retired }) => {
    const says = [name, short(key), key === me ? "this one" : "", retired ? "retired" : ""];
    const row = el("li", {}, says.filter(Boolean).join(" · "), " ");
    if (main && !s.held && !retired) {
      const why = "It can write no more. You are then asked which of its posts are yours, and " +
        "this browser signs those.";
      row.append(armed("Retire", why, { op: "retire", ref }));
    }
    return row;
  }));
  const place = $("device-place"), was = place.value;
  const inPlace = ({ name, key, ref }) =>
    el("option", { value: ref }, `in place of ${name} ${short(key)}`);
  place.replaceChildren(el("option", { value: "" }, "a new device"), ...devices.map(inPlace));
  place.value = devices.some((d) => d.ref === was) ? was : "";
  $("device-name").hidden = place.value !== "";
}

const APP_NAMES = { forum: "Forum", circles: "Circles", persona: "Your profile" };
const timeText = (ms) => new Date(ms).toLocaleString();
const nameOf = (p) => p.nick ?? short(p.peer);
/** The posts unticked, by id, how many of each list are shown, and where a question has more
 *  than one version, the last post of the one picked, by its key and tree. */
const leftOut = new Set(), picked = new Map();
let postsShown = 10;
const lastId = (version) => version.posts.at(-1)?.id;
const versionOf = ({ key, tree, versions }) =>
  versions.find((v) => lastId(v) === picked.get(key + tree)) ?? versions[0];
/** Whether a question is of the key this browser has: its posts are signed by it already. */
const isOwn = ({ key, tree }) => key.endsWith(tree);

/** A post, by what it says and when, with a tick while it is kept, unless it is signed by this
 *  browser's key already (`own`). */
function postRow({ id, time, text }, own) {
  const says = ` ${text ?? "a post whose text is not here"} · ${timeText(time)}`;
  if (own) return el("li", {}, says);
  const box = el("input", { type: "checkbox", checked: !leftOut.has(id) });
  box.addEventListener("change", () => {
    if (box.checked) leftOut.delete(id);
    else leftOut.add(id);
  });
  return el("li", {}, el("label", {}, box, says));
}

/** Who has version `v` of some posts, and when its last was signed. */
function versionText(v) {
  const who = v.peers.map((p) => `${nameOf(p)} has ${p.same ? "the same" : "an older copy"}`);
  const some = v.whole ? [] : ["some of your posts are not here yet"];
  const when = v.posts.length ? timeText(v.posts.at(-1).time) : "no posts";
  return [when, ...who, ...some].join(" · ");
}
/** A version of a question's posts to pick, where it has more than one. */
function versionRow(question, v) {
  const box = el("input", { type: "radio", checked: v === versionOf(question) });
  box.addEventListener("change", () => {
    picked.set(question.key + question.tree, lastId(v));
    draw();
  });
  return el("li", {}, el("label", {}, box, ` ${versionText(v)}`));
}

/** Until the user answers: what was found in each app (`latest`, the guest's `latestFound`),
 *  the versions there are and who has them, with the posts they may leave out, the last signed
 *  first; or null. */
function drawLatest(latest) {
  $("latest").hidden = !latest;
  if (!latest) return;
  const two = latest.filter((q) => q.versions.length > 1);
  $("latest-none").hidden = latest.length > 0;
  $("latest-pick").hidden = latest.every(isOwn);
  $("latest-two").hidden = !two.some((q) => !isOwn(q));
  $("latest-same-key").hidden = !two.some(isOwn);
  $("latest-older").hidden = !latest.some((q) => versionOf(q).posts.length > postsShown);
  $("latest-held").hidden = !status.held;
  $("latest-list").replaceChildren(...latest.flatMap((q) => {
    const v = versionOf(q), own = isOwn(q);
    const name = [APP_NAMES[q.app] ?? q.app, ...(q.device ? [`from ${q.device}`] : [])].join(" ");
    const choose = q.versions.length > 1 && !own ? q.versions.map((x) => versionRow(q, x)) : [];
    const head = choose.length ? `${name} · two versions` : `${name} · ${versionText(v)}`;
    return [el("li", { className: "latest-app" }, head), ...choose,
      ...v.posts.slice(-postsShown).reverse().map((p) => postRow(p, own))];
  }));
}

/** On restoring one: what the linked peers know of the persona the words make. */
function drawFound() {
  const f = chosen.found;
  $("found").hidden = !f;
  if (!f) return;
  $("found-text").textContent = f.closed
    ? `Persona ${long(chosen.id)} counts for nothing now: it was closed, or its words leaked.`
    : f.epoch === null
      ? `Nobody linked knows persona ${long(chosen.id)} yet. If it was never used anywhere, use it here. If it was, join a room with someone who has met you on the Network tab, then continue again.`
      : `Found persona ${long(chosen.id)}${f.epoch ? `, on its key ${f.epoch + 1}` : ""}.`;
  $("found-use").hidden = f.closed;
  $("move").hidden = $("close").hidden = f.epoch === null;
  $("close").textContent = CLOSE;
  // The persona this browser is already on only moves.
  $("again").hidden = f.epoch !== null && chosen.id === status?.id;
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
  const { records, holders } = await ask({ op: "copies" });
  $("copies").hidden = !records;
  if (!records) return;
  const current = holders.filter((h) => h.log === "current");
  const since = (h) => (h.live ? "linked now" : `as of ${new Date(h.at * 1000).toLocaleString()}`);
  $("copies-text").textContent = current.length
    ? `${current.length} peer${current.length === 1 ? " keeps" : "s keep"} your persona's history to its newest step.`
    : "No peer has your persona's newest step yet: link to someone, and it is theirs to keep too.";
  $("copies-list").replaceChildren(...holders.map((h) => el("li", {}, `${h.nick ?? short(h.peer)} · ` +
    [h.log === "current" ? "its history" : h.log === "older" ? "an older step of it" : null, h.profile ? "your profile" : null,
      since(h)].filter(Boolean).join(" · "))));
}
$("copies-again").addEventListener("click", () => run(showCopies));
$("latest-again").addEventListener("click", () => run(refresh));
$("latest-older").addEventListener("click", () => { postsShown += 50; draw(); });
$("confirm").addEventListener("click", () => run(async () => {
  const kept = {};
  for (const q of status.latest) {
    kept[q.key] ??= { ids: [], trees: [] };
    kept[q.key].trees.push(q.tree);
    const ids = versionOf(q).posts.map((p) => p.id);
    kept[q.key].ids.push(...ids.filter((id) => !leftOut.has(id)));
  }
  status = await ask({ op: "confirm", kept });
  draw();
}));

/** What the words give, derived once per change of them: the KDF is slow on purpose. */
async function derive(words, created) {
  const normal = await PersonaPhrase.normalise(words);
  if (chosen && chosen.words === normal && chosen.root) return chosen;
  notice("Deriving from the phrase…");
  const root = await PersonaPhrase.root(normal);
  const plan0 = await PersonaPhrase.plan(root, 0, app.keysOf);
  chosen = { words: normal, root, created, id: toHex(plan0.id) };
  notice(`This phrase makes persona ${long(chosen.id)}.`);
  return chosen;
}

/** Ask the shell to restart as the persona's node at `epoch`, a key it came by `how` (phrase.js),
 *  with its record as the recovery key signs it. Where the persona is this browser's already,
 *  what the browser keeps comes along. */
async function start(epoch, how) {
  const plan = await PersonaPhrase.plan(chosen.root, epoch, app.keysOf, app.sign);
  app.boot(plan.seed, PersonaPhrase.note(plan, how), chosen.id === status?.id);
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
    chosen = { created: false, root: null };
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
  const note = PersonaPhrase.note({ id: fromHex(id), epoch: ASKS });
  app.boot(crypto.getRandomValues(new Uint8Array(32)), note, id === status?.id);
  notice("The shell asks you to confirm, then the browser restarts and shows a code.");
}
$("join").addEventListener("click", () => { chosen = { joining: true }; notice(""); draw(); });
$("join-use").addEventListener("click", () =>
  run(async () => startDevice($("join-id").value.trim().toLowerCase())));
$("new-key").addEventListener("click", () => run(async () => startDevice(status.id)));
$("device-place").addEventListener("change", draw);
$("device-add").addEventListener("click", () => run(async () => {
  const code = $("device-code").value, name = $("device-name").value;
  await change({ op: "add", code, name, place: $("device-place").value || null });
  $("device-code").value = $("device-name").value = "";
  notice("It is one of your devices now.");
}));
// The words typed are looked up among the linked peers, which say where the persona is.
$("find").addEventListener("click", () => run(async () => {
  const c = await derive($("words").value, false);
  const { epoch, closed } = await ask({ op: "find", id: c.id });
  c.found = { epoch, closed };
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
  const { root, found } = chosen;
  const plan = await PersonaPhrase.plan(root, found.epoch + 1, app.keysOf, app.sign, true);
  status = await ask({ op: "close", record: plan.record });
  chosen = null;
  notice("The persona is closed. Create another, and tell those who know you.");
  draw();
}));
$("words").addEventListener("input", () => { if (chosen && !chosen.created && chosen.found) { chosen.found = null; draw(); } });
const { NEW, AGAIN, NEXT } = PersonaPhrase;
$("use").addEventListener("click", () => run(() => start(0, NEW)));
$("again").addEventListener("click", () => run(() => start(chosen.found.epoch ?? 0, AGAIN)));
$("move").addEventListener("click", () => run(() => start(chosen.found.epoch + 1, NEXT)));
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
