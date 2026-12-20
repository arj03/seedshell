// Persona's view: where a persona is made from a phrase, or restored from one, and where this
// node says which persona it is. The phrase lives here alone, for as long as it is shown or
// typed: the view derives the epoch's seed and what the guest needs from it (phrase.js),
// asks the shell for the public keys only its crypto derives (`app.keysOf`), and asks the
// shell to restart the browser as the node that seed gives (`app.boot`), keeping a note for the
// guest: [persona id][epoch][next key's hash][restored][whose version of its posts was chosen,
// if any]. The shell hands the note to the guest after every boot, and the guest signs this
// node's record if it is its to sign.
//
// It is also where the persona's profile is set: a nick, and a small picture, cut here to a
// square JPEG of at most PICTURE_BYTES, which the guest signs with the persona's key.
//
//   call    { op: "status" } | { op: "find", id } | { op: "profile", nick, picture } |
//           { op: "confirm", leftOut }, a restored persona's posts here are its latest, but for
//           those, by id | { op: "use", peer }, the note to restart with for that peer's
//           version of them, or with null the one here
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
  rotated: [null, "The persona has moved on to a newer key, on another device: this browser's key no longer counts for it."],
  conflict: [null, "Another device holds the persona at this same step: the phrase was used twice. Restore it here and move it to the next one."],
  frozen: [null, "The persona's history forked, which proves the phrase was stolen: it is frozen, and counts for nothing now."],
  refused: [null, "The persona app refused to sign this browser's record."],
};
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
  const [title, detail] = STATES[s.state] ?? [null, s.state];
  const key = s.epoch ? ` · key ${s.epoch + 1}, after ${s.epoch} move${s.epoch === 1 ? "" : "s"}` : "";
  $("kind").textContent = title ?? `Persona ${long(s.id)}${key}`;
  $("standing").textContent = detail + (s.why ? ` (${s.why})` : "");
  // Creating or restoring a persona is a screen of its own.
  const creating = !!chosen?.created, restoring = !!chosen && !chosen.created;
  show("me", !chosen);
  show("active", !!s.id && !chosen);
  show("start", !s.id && !chosen);
  show("create-pane", creating);
  show("restore-pane", restoring);
  if (restoring) drawFound();
  drawLatest(chosen ? null : s.latest);
  drawProfile(s);
}

const APP_NAMES = { forum: "Forum", circles: "Circles", persona: "Your profile" };
const timeText = (ms) => new Date(ms).toLocaleString();
const nameOf = (p) => p.nick ?? short(p.peer);
/** The posts unticked, by id, and how many of each list are shown. */
const leftOut = new Set();
let postsShown = 10;

/** A post of `app`'s that may be left out, with a tick while it is not. */
function postRow(app, { id, time }) {
  const box = el("input", { type: "checkbox", checked: !leftOut.has(id) });
  box.addEventListener("change", () => {
    if (box.checked) leftOut.delete(id);
    else leftOut.add(id);
  });
  return el("li", {}, el("label", {}, box, ` ${app} · ${timeText(time)}`));
}

/** After a restore, until the user confirms: the newest posts each app found, and who has the
 *  same (`latest`, the guest's `latestFound`), with the posts they may leave out, the last
 *  signed first; or null. */
function drawLatest(latest) {
  $("latest").hidden = !latest;
  if (!latest) return;
  $("latest-none").hidden = latest.length > 0;
  $("latest-pick").hidden = !latest.some((l) => l.posts.length);
  $("latest-older").hidden = !latest.some((l) => l.posts.length > postsShown);
  drawVersions(latest, status.waiting);
  $("latest-list").replaceChildren(...latest.flatMap((found) => {
    const { app: of, at, mine, peers, posts, whole } = found;
    const has = ({ theirs: n, other }) => (other ? "has another version" : n === mine
      ? "has the same" : n < mine ? "has an older copy" : "has more");
    const who = peers.map((p) => `${nameOf(p)} ${has(p)}`);
    const when = at ? timeText(at) : "not here yet", name = APP_NAMES[of] ?? of;
    const some = whole ? [] : ["some of your posts are not here yet"];
    return [el("li", {}, [name, when, ...who, ...some].join(" · ")),
      ...posts.slice(-postsShown).reverse().map((p) => postRow(name, p))];
  }));
}

/** A button to restart with each other version of the posts that peers have, and while the one
 *  chosen is `waiting` to come, with the one here. */
function drawVersions(latest, waiting) {
  const others = latest.flatMap((l) => l.peers)
    .filter((p) => p.other && p.peer !== waiting?.peer);
  const uses = new Map(others.map((p) => [p.peer, `Use ${nameOf(p)}'s version`]));
  if (waiting) uses.set(null, "Keep the version here");
  $("latest-two").hidden = !uses.size;
  $("latest-waiting").hidden = !waiting;
  $("latest-waiting-for").textContent = waiting ? nameOf(waiting) : "";
  $("confirm").disabled = !!waiting;
  $("latest-use").replaceChildren(...[...uses].map(([peer, label]) => {
    const button = el("button", { className: "small" }, label);
    button.addEventListener("click", () => run(async () => {
      app.boot(undefined, (await ask({ op: "use", peer })).note);
    }));
    return button;
  }));
}

/** On restoring one: what the linked peers know of the persona the words make. */
function drawFound() {
  const f = chosen.found;
  $("found").hidden = !f;
  if (!f) return;
  $("found-text").textContent = f.epoch === null
    ? `Nobody linked knows persona ${long(chosen.id)} yet. If it was never used anywhere, use it here. If it was, join a room with someone who has met you on the Network tab, then continue again.`
    : `Found persona ${long(chosen.id)}${f.epoch ? `, on its key ${f.epoch + 1}` : ""}.`;
  $("move").hidden = f.epoch === null;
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
  status = await ask({ op: "confirm", leftOut: [...leftOut] });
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

/** Ask the shell to restart as the persona's node at `epoch`: where it is this one's, with
 *  the version of its posts chosen here. */
async function start(epoch) {
  const plan = await PersonaPhrase.plan(chosen.root, epoch, app.keysOf);
  const note = PersonaPhrase.note(plan, !chosen.created);
  app.boot(plan.seed, chosen.id === status?.id ? concat([note, status.chose]) : note);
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
$("cancel").addEventListener("click", cancel);
$("cancel-restore").addEventListener("click", cancel);
// The words typed are looked up among the linked peers, which say where the persona is.
$("find").addEventListener("click", () => run(async () => {
  const c = await derive($("words").value, false);
  const found = await ask({ op: "find", id: c.id });
  c.found = { epoch: found.epoch };
  notice("");
  draw();
}));
$("words").addEventListener("input", () => { if (chosen && !chosen.created && chosen.found) { chosen.found = null; draw(); } });
$("use").addEventListener("click", () => run(() => start(0)));
$("again").addEventListener("click", () => run(() => start(chosen.found.epoch ?? 0)));
$("move").addEventListener("click", () => run(() => start(chosen.found.epoch + 1)));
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

app.onContext(() => run(refresh));
app.onShown(() => run(refresh));
app.on("changed", () => run(refresh));
app.on("status", (s) => { status = s; draw(); });
app.ready();
