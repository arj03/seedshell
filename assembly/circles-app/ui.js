// Circles' view: the circles this node is in, their members, the requests to join waiting on
// each, and what this node's rank lets it do there. It speaks JSON to its guest
// (circles/guest.js), which keeps the circle lanes and decides everything; the view only
// draws what the guest answers.
//
//   call    { op: "create", name } | { op: "knock", code } | { op: "accept", circle, knock }
//           | { op: "kick" | "ban" | "unban", circle, id } | { op: "admin", circle, id, on }
//             (a kick of this node's own id leaves) | { op: "code", circle } (a new code)
//           | { op: "exclude", id, on } | { op: "refresh" }
//           → { ok, error?, state }
//           | { op: "profiles", ids } → { ok, error?, profiles: { [id]: { nick, picture } } }
//   render  { type: "state", ... }, when a peer's news or request changed a circle
const OWNER = 2, ADMIN = 1;

let ctx = null;
let state = null;
/** Persona profiles by id, nick and picture, as last read. */
const profiles = {};

/** What an id is called: its persona's nick, or the start of the id. */
const nameOf = (id) => (id === state?.me ? "you" : called(id, profiles[id]?.nick));
/** An id as a row shows it: its picture, and what it is called. */
const named = (id, cls) => el("span", { className: cls }, avatar(profiles[id]), nameOf(id));

/** Draw a state, and again with the profiles of everyone in it, read each time; without
 *  them, if persona does not answer. */
async function show(next) {
  state = next;
  draw();
  const rows = state.circles.flatMap((c) => [...c.members, ...c.requests]);
  const ids = [...new Set([state.me, ...rows.map((r) => r.id), ...state.excluded])];
  const { profiles: got } = await app.call({ op: "profiles", ids }).catch(() => ({}));
  if (!got) return;
  Object.assign(profiles, got);
  draw();
}

/** Do what the user asks for, and draw the state the guest answers with, after the change or
 *  the error: whether it was done. A member asleep may hold it up for seconds. */
const ask = (request) => run(async () => {
  notice("");
  setNotice("doing", "Working…");
  const answer = await app.call(request).finally(() => setNotice("doing", ""));
  notice(answer.error);
  await show(answer.state);
  return answer.ok;
});
/** Read the state again, and draw it. */
const look = () => runRead(async () => {
  const answer = await app.call({ op: "state" });
  await show(answer.state);
  if (!answer.ok) throw new Error(answer.error);
});

/** Whom one that asked to join waits for. */
const waitingFor = () => (state.linked.length ? "waiting for a member to let you in"
  : "nobody is linked now, so join a room that a member is in");

function draw() {
  wasRead();
  drawWho(state.me, profiles[state.me]);
  $("no-phrase").hidden = state.phrase;
  const list = $("circles");
  list.replaceChildren();
  if (state.circles.length === 0) list.append(el("section", {}, el("div", { className: "empty", textContent: "No circles yet. Create one, or ask to join one with its code." })));
  for (const c of state.circles) list.append(circleCard(c));
  const joining = $("joining");
  joining.replaceChildren();
  for (const id of state.joining) {
    joining.append(el("li", {}, el("span", { className: "muted", textContent: `asked to join ${short(id)}; ${waitingFor()}` })));
  }
  $("excluded").replaceChildren(...state.excluded.map((id) => el("li", {}, named(id, "grow"),
    el("span", { className: "muted", textContent: "excluded: this node serves them nothing" }),
    button("Include", () => ask({ op: "exclude", id, on: false })))));
}

function circleCard(c) {
  const roleBadge = c.rank === OWNER ? el("span", { className: "badge owner", textContent: "yours" })
    : c.rank === ADMIN ? el("span", { className: "badge admin", textContent: "admin" })
    : c.in ? el("span", { className: "badge", textContent: "member" })
    : el("span", { className: "badge", textContent: c.banned ? "banned" : "not in" });
  const card = el("section", {},
    el("h2", {}, el("span", { textContent: c.name || "(unnamed)" }), roleBadge,
      el("span", { className: "muted", textContent: `owner ${c.rank === OWNER ? "you" : short(c.owner)}` })));
  if (c.lacks) {
    card.append(el("div", { className: "muted",
      textContent: "Some of this circle is not here yet, so who is in it may change." }));
  }
  if (!c.in) {
    const why = c.banned ? "You are banned from this circle." : c.waiting ? `You asked to join again; ${waitingFor()}.` : "You are no longer in this circle.";
    card.append(el("div", { className: "muted", textContent: why }));
    if (!c.banned && !c.waiting && c.code) card.append(button("Ask to join again", () => ask({ op: "knock", code: c.code })));
    return card;
  }
  card.append(el("div", { className: "muted" }, "code ",
    el("code", { className: "code", textContent: c.code, title: "Give this to whoever should ask to join" }),
    " ", button("Copy code", () => copyText(c.code)),
    // A new code voids the old, and the requests made with it: for a code that leaked.
    c.rank === OWNER ? armed("New code", c.id, () => ask({ op: "code", circle: c.id })) : ""));

  const members = el("ul", { className: "rows" });
  for (const m of c.members) {
    const row = el("li", {},
      named(m.id, `grow ${m.id === state.me ? "me" : "peer"}`),
      el("span", { className: `badge ${m.role}`, textContent: m.role }),
      m.keys.length ? "" : el("span", { className: "muted", textContent: "key not known yet" }),
      m.retired.length ? el("span", { className: "muted", textContent: `${m.retired.length} retired key(s)` }) : "");
    if (c.rank === OWNER && m.rank < OWNER) {
      row.append(button(m.rank === ADMIN ? "Unmake admin" : "Make admin", () => ask({ op: "admin", circle: c.id, id: m.id, on: m.rank !== ADMIN })));
    }
    if (c.rank > m.rank) {
      row.append(armed("Kick", c.id + m.id, () => ask({ op: "kick", circle: c.id, id: m.id })));
      row.append(armed("Ban", c.id + m.id, () => ask({ op: "ban", circle: c.id, id: m.id })));
    }
    if (m.id !== state.me) {
      row.append(button("Exclude", () => ask({ op: "exclude", id: m.id, on: true })));
    } else if (c.rank === 0) {
      // A plain member leaves by kicking itself; an admin is unmade first, the owner stays.
      row.append(armed("Leave", c.id, () => ask({ op: "kick", circle: c.id, id: m.id })));
    }
    members.append(row);
  }
  card.append(members);

  if (c.requests.length) {
    card.append(el("div", { className: "muted", textContent: "asking to join" }));
    const rows = el("ul", { className: "rows" });
    for (const r of c.requests) {
      const row = el("li", {}, named(r.id, "grow peer"));
      if (r.banned) row.append(el("span", { className: "muted", textContent: "banned" }));
      else row.append(button("Accept", () => ask({ op: "accept", circle: c.id, knock: r.knock })));
      rows.append(row);
    }
    card.append(rows);
  }

  if (c.bans.length) {
    card.append(el("div", { className: "muted", textContent: "banned" }));
    const rows = el("ul", { className: "rows" });
    for (const b of c.bans) {
      const row = el("li", {}, el("span", { className: "grow", textContent: nameOf(b.id) }), el("span", { className: "muted", textContent: `by ${nameOf(b.by)}` }));
      if (c.rank >= ADMIN) row.append(button("Unban", () => ask({ op: "unban", circle: c.id, id: b.id })));
      rows.append(row);
    }
    card.append(rows);
  }
  return card;
}

function button(text, onClick) {
  const b = el("button", { className: "small", textContent: text });
  b.addEventListener("click", onClick);
  return b;
}
/** The buttons clicked once, by their text and what they are about: so they stay so when a
 *  peer's news has it all drawn again, until one is clicked twice. */
const sure = new Set();
/** A button that acts on its second click: the view's sandbox has no confirm(). */
function armed(text, about, onClick) {
  const key = text + about;
  const b = button(sure.has(key) ? `Sure? ${text}` : text, () => {
    if (sure.has(key)) {
      sure.clear();
      onClick();
      return;
    }
    sure.add(key);
    b.textContent = `Sure? ${text}`;
  });
  return b;
}

$("create").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("name").value.trim();
  if (!name) return;
  if (await ask({ op: "create", name })) $("name").value = "";
});
$("join").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = $("code").value.trim().toLowerCase();
  if (!code) return;
  // One mistyped stays, to be put right.
  if (await ask({ op: "knock", code })) $("code").value = "";
});
$("refresh").addEventListener("click", () => ask({ op: "refresh" }));

app.onContext((c) => { ctx = c; look(); });
app.on("state", (s) => runRead(() => show(s)));
// A nick or a picture may have been set in Persona meanwhile.
app.onShown(() => { if (ctx) look(); });
app.ready();
