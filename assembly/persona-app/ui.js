// Persona's view: where a persona is made from a phrase, or its devices are changed with one, and
// where this node says which persona it is. The phrase lives here alone, for as long as it is
// shown or typed: the view derives the top key from it (phrase.js, `app.keysOf`), asks the guest
// what that key is to sign (`draft`), and has the shell sign it (`app.sign`). A browser becomes
// a device by restarting with a new random key (`app.boot`) on what it keeps, with a note for the
// guest: the persona's id. The shell hands it the note after every boot.
//
// A browser becomes a device with no phrase too, with the key it has: it shows a code, which the
// user types on a device the persona has.
//
// It is also where the persona's profile is set: a nick, and a small picture, cut here to a
// square JPEG of at most PICTURE_BYTES, which the guest signs with this node's key.
//
//   call    { op: "status" } | { op: "find", id } | { op: "profile", nick, picture } |
//           { op: "confirm" }, the posts shown are the latest | { op: "join", id }, ask to be one
//           of that persona's devices, or with null no more | { op: "rename", name }, this device |
//           { op: "add", code, name } and { op: "retire", ref, cuts }, the devices below this one,
//           with where some logs of a retired one are cut | { op: "draft", ... } and { op: "say", ... }, what the phrase signs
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
 * `top` the top key's; and of a persona found, `found`, which of its devices the user `says` are
 * retired, by its key's ref, and the ref of the one to take the place of, `over`, if named. */
let chosen = null;
/** The refs of the device the user is about to retire, and of the retired one whose posts show.
 * */
let retiring = null, opened = null;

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
  $("kind").textContent = title ?? `Persona ${s.id}`;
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
  show("copies", s.state === "current" && !chosen);
  show("new-key", s.state === "retired" || s.state === "current");
  if (restoring) drawFound();
  drawLatest(s);
  drawProfile(s);
  drawDevices(s);
}

/** What the user keeps of the logs shown, by the log: { count, top }, where that is not as it
 * is. How many posts of each are shown. */
const kept = new Map();
let shows = 20;
const timeText = (ms) => new Date(ms).toLocaleString();
/** The posts of the version `v` of the log `f`, the last signed first, as whoever writes a post
 * sets its time. From each on a retired device's can be cut, with all after it. */
function cutRows(f, v) {
  const keeps = kept.get(f.log)?.count ?? f.count;
  const older = el("button", {}, "Show older");
  older.addEventListener("click", () => run(async () => {
    shows *= 2;
    await refresh();
  }));
  const rows = v.posts.toReversed().map((p) => {
    const says = `${p.text ?? "a post whose text is not here"} · ${timeText(p.time)} `;
    if (f.own || !p.before) return el("li", {}, says);
    const gone = p.count > keeps, title = "This and all it signed after it goes, for everyone";
    const button = el("button", { title }, gone ? "Keep" : "Cut this and later");
    button.addEventListener("click", () => {
      const from = gone ? v.posts.find((q) => q.count > p.count) : p;
      const all = { count: v.end, top: v.top };
      kept.set(f.log, from ? { count: from.count - 1, top: from.before } : all);
      draw();
    });
    return el("li", { className: gone ? "gone" : "" }, says, button);
  });
  return v.older ? [...rows, el("li", {}, older)] : rows;
}

/** The persona's devices, those retired apart, and on one that is above others what changes those. */
function drawDevices(s) {
  const { devices = [], found = [] } = s, mine = devices.find((d) => d.ref === s.ref);
  $("devices").hidden = !!chosen || !s.self || !s.id;
  $("devices-add").hidden = s.held;
  const rows = (d) => {
    const says = [d.name, short(d.key), d.key === me && "this one",
      !d.retired && mine?.over === d.ref && "this browser is in its place"];
    const row = el("li", {}, says.filter(Boolean).join(" · "), " ");
    if (d === mine && !s.held) {
      const rename = el("button", {}, "Rename");
      rename.addEventListener("click", () => {
        $("rename").hidden = false;
        $("new-name").value = d.name;
        $("new-name").focus();
      });
      row.append(rename);
    }
    if (d !== mine && !d.below && !d.retired) {
      const phrase = el("button", {}, "Retire with the phrase");
      phrase.addEventListener("click", () => usePhrase(d.ref));
      row.append(phrase);
    }
    const logs = found.filter((f) => f.ref === d.ref), sure = retiring === d.ref;
    if (!d.below || s.held || (d.retired && !logs.length)) return [row];
    const button = el("button", {},
      d.retired ? "What it posted" : sure ? "Sure? Retire" : "Retire");
    button.addEventListener("click", () => run(async () => {
      if (d.retired) opened = opened === d.ref ? null : d.ref;
      else if (sure) await change({ op: "retire", ref: d.ref });
      retiring = d.retired || sure ? null : d.ref;
      draw();
    }));
    row.append(button);
    if (sure && !d.retired) return [row, el("li", { className: "muted" }, retireText(d))];
    if (opened !== d.ref) return [row];
    const cuts = Object.fromEntries([...kept].filter(([log]) => logs.some((f) => f.log === log)));
    const save = el("button", { className: "primary", id: "cut-save" }, "Save what is kept");
    save.addEventListener("click", () => run(async () => {
      await change({ op: "retire", ref: d.ref, cuts });
      kept.clear();
      draw();
    }));
    return [row, ...foundRows(logs), ...(Object.keys(cuts).length ? [el("li", {}, save)] : [])];
  };
  const retired = devices.filter((d) => d.retired);
  $("retired").hidden = $("devices").hidden || !retired.length;
  $("devices-list").replaceChildren(...devices.filter((d) => !d.retired).flatMap(rows));
  $("retired-list").replaceChildren(...retired.flatMap(rows));
}
/** What retiring the device `d` here keeps, and what is lost by it. */
const retireText = ({ apps }) => "What it posted and this browser does not have goes, for " +
  `everyone. Here are posts of it in: ${apps.map(appName).join(", ") || "no app"}. If it ` +
  "posted elsewhere, install that app here first, and link to a peer that has them.";
$("rename").addEventListener("submit", (e) => {
  e.preventDefault();
  run(async () => {
    await change({ op: "rename", name: $("new-name").value });
    $("rename").hidden = true;
  });
});
/** Change the devices, and draw where that leaves them. */
async function change(request) {
  status = await ask({ shows, ...request });
  draw();
}

const APP_NAMES = { forum: "Forum", circles: "Circles", persona: "Your persona" };
const appName = (app) => APP_NAMES[app] ?? app;
const nameOf = (p) => p.nick ?? short(p.peer);

/** Who has version `v` of the log `f`, when its last post was signed, and how many do not
 * count. */
function versionText(f, v) {
  const who = v.peers.map((p) => `${nameOf(p)} has ${p.same ? "the same" : "an older copy"}`);
  const out = f.own ? 0 : v.posts.filter((p) => p.count > f.count).length;
  const some = [out && `${out} not counted`];
  const when = v.posts.length ? timeText(v.posts.at(-1).time) : "no posts";
  return [when, ...who, ...some.filter(Boolean)].join(" · ");
}
/** The posts of the logs `found`, each under its app. Of one with two versions the user picks
 * one. */
const foundRows = (found) => found.flatMap((f) => f.versions.flatMap((v, i) => {
  const which = i ? ", another version" : "";
  const name = `${appName(f.app)}${which} · ${versionText(f, v)} `;
  const head = el("li", { className: "latest-app" }, name);
  if (!i) return [head, ...cutRows(f, v)];
  const button = el("button", {}, "Take this one instead");
  button.addEventListener("click", () => {
    kept.set(f.log, { count: v.end, top: v.top });
    draw();
  });
  return [el("li", { className: "latest-app" }, name, button), ...cutRows({ ...f, own: true }, v)];
}));

/** This browser's own posts, where it lost some and the user has not said that these are the
 *  latest. */
function drawLatest({ found = [], held }) {
  const own = found.filter((f) => f.own);
  $("latest").hidden = !!chosen || !held;
  $("latest-none").hidden = own.length > 0;
  $("latest-list").replaceChildren(...foundRows(own));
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
      : `Found persona ${long(chosen.id)}. Its devices:`;
  $("found-use").hidden = f.closed;
  const place = $("found-place");
  if (!chosen.placed) {
    // One the phrase itself added is what this browser most likely takes the place of.
    const first = f.devices.findLast((d) => d.first && !d.retired);
    const named = f.devices.find((d) => d.ref === chosen.over) ?? first;
    place.replaceChildren(el("option", { value: "" }, "a new device"), ...f.devices.map((d) =>
      el("option", { value: d.ref }, `in place of ${d.name} ${short(d.key)}`)));
    place.value = named?.ref ?? "";
    chosen.placed = true;
  }
  $("found-name").hidden = place.value !== "";
  // How far the logs of one retired had come is known where its posts are: on another device.
  const here = chosen.id === status?.id && status.state === "current";
  $("found-devices").replaceChildren(...f.devices.map((d) => {
    const box = el("input", { type: "checkbox", checked: d.retired || !!chosen.says[d.ref],
      disabled: d.retired || !here });
    box.addEventListener("change", () => { chosen.says[d.ref] = box.checked; });
    return el("li", {}, el("label", {}, box, ` ${d.name} · ${short(d.key)} · retired`));
  }));
  $("only-say").hidden = !here;
  $("close").hidden = !f.known;
  $("close").textContent = chosen.closing ? `Sure? ${CLOSE}` : CLOSE;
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
  status = await ask({ op: "status", shows });
  draw();
  if (status.state === "current" && !copiesAsked) { copiesAsked = true; await showCopies(); }
}

// ── who keeps this persona ──────────────────────────────────────────────────────────────
let copiesAsked = false;
async function showCopies() {
  const { holders } = await ask({ op: "copies" });
  if (!holders) return;
  const current = holders.filter((h) => h.keys === "current");
  const since = (h) => (h.live ? "linked now" : `as of ${timeText(h.at * 1000)}`);
  $("copies-text").textContent = current.length
    ? `${current.length} peer${current.length === 1 ? " keeps" : "s keep"} your persona as it is.`
    : "No peer has your persona as it is: link to someone, and it is theirs to keep too.";
  $("copies-list").replaceChildren(...holders.map((h) => el("li", {}, `${h.nick ?? short(h.peer)} · ` +
    [{ current: "its devices", older: "an older copy" }[h.keys], h.profile && "your profile",
      since(h)].filter(Boolean).join(" · "))));
}
$("copies-again").addEventListener("click", () => run(showCopies));
$("latest-again").addEventListener("click", () => run(refresh));
$("confirm").addEventListener("click", () => run(() => change({ op: "confirm" })));

/** What the words give, derived once per change of them: the KDF is slow on purpose. */
async function derive(words, created) {
  const normal = await PersonaPhrase.normalise(words);
  if (chosen?.words === normal) return chosen;
  notice("Deriving from the phrase…");
  const root = await PersonaPhrase.root(normal);
  const { seed, top, id } = await PersonaPhrase.topOf(root, app.keysOf);
  chosen = { words: normal, seed, top, created, id: toHex(id), says: {}, over: chosen?.over };
  notice(`This phrase makes persona ${long(chosen.id)}.`);
  return chosen;
}

/** What the phrase signs, for the guest's `say`: `more`, the rest of the guest's `draft`. */
async function signed(more) {
  const { top, seed } = chosen, salt = crypto.getRandomValues(new Uint8Array(4));
  const { ref, posts, bodies, message } = await ask({ op: "draft", top, salt, ...more });
  return { top, ref, posts, bodies, sig: await app.sign(seed, message) };
}

/** Ask the shell to restart as a device the phrase adds, called `name`, or in place of the one
 * whose key is `over`. Where the persona is this browser's already, what it keeps comes along.
 * */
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
/** The screen to type a phrase on, to take the place of the device whose ref is `over`, if named. */
function usePhrase(over = null) {
  chosen = { created: false, over };
  notice("");
  draw();
}
for (const id of ["restore", "move-on"]) $(id).addEventListener("click", () => usePhrase());
$("not-mine").addEventListener("click", () => usePhrase(status.ref));
const cancel = () => { chosen = null; $("words").value = ""; $("phrase").textContent = ""; notice(""); draw(); };
for (const id of ["cancel", "cancel-restore", "cancel-join"]) {
  $(id).addEventListener("click", cancel);
}

/** Ask the shell to restart the browser with a new key, on what it keeps, with `note`. */
const newKey = (note) => app.boot(crypto.getRandomValues(new Uint8Array(32)), note, true);
$("join").addEventListener("click", () => { chosen = { joining: true }; notice(""); draw(); });
$("join-use").addEventListener("click", () => run(async () => {
  status = await ask({ op: "join", id: $("join-id").value.trim().toLowerCase() });
  cancel();
}));
$("new-key").addEventListener("click", () => {
  newKey(fromHex(status.id));
  notice("The shell asks you to confirm, then the browser restarts and shows a code.");
});
$("device-add").addEventListener("click", () => run(async () => {
  const code = $("device-code").value, name = $("device-name").value;
  await change({ op: "add", code, name });
  $("device-code").value = $("device-name").value = "";
  notice("It is one of your devices now.");
}));
// The words typed are looked up among the linked peers, which say which devices the persona has.
$("find").addEventListener("click", () => run(async () => {
  const c = await derive($("words").value, false);
  c.found = await ask({ op: "find", id: c.id });
  c.says = {};
  c.placed = c.closing = false;
  notice("");
  draw();
}));
// Closing takes a second click: the persona then counts for nothing anywhere it reaches.
const CLOSE = "Close it for good";
$("close").addEventListener("click", () => run(async () => {
  if (!chosen.closing) {
    chosen.closing = true;
    return draw();
  }
  status = await ask({ op: "say", ...(await signed({ close: true })) });
  cancel();
  notice("The persona is closed. Create another, and tell those who know you.");
}));
$("only-say").addEventListener("click", () => run(async () => {
  const retire = Object.keys(chosen.says).filter((ref) => chosen.says[ref]).map((ref) => ({ ref }));
  status = await ask({ op: "say", ...(await signed({ retire })) });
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
$("found-place").addEventListener("change", draw);
$("copy").addEventListener("click", () => copyText(status.id));
// A key the persona added stays its device's, so without the persona the browser needs another.
$("forget").addEventListener("click", () => run(async () => {
  if (status.state === "asking") return await change({ op: "join", id: null });
  newKey(new Uint8Array(1));
  notice("The shell asks you to confirm, then the browser restarts with a new key.");
}));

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
