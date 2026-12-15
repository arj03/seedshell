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
//           | { op: "profiles", ids } → { ok, profiles: { [id]: { nick, picture } }, state }
//   render  [2][state JSON], when a peer's push or request changed a circle
const OWNER = 2, ADMIN = 1;

let ctx = null;
let state = null;
/** Persona profiles by id, nick and picture, asked of the guest once per id drawn. */
const profiles = {};

/** What an id is called: its persona's nick, or the nick its current key goes by, or the
 *  start of the id. */
function nameOf(id, key) {
  if (state && id === state.me) return "you";
  const nick = profiles[id]?.nick || (key && ctx?.nicks?.[key]);
  return nick ? `${nick} (${short(id)})` : short(id);
}
/** An id as a row shows it: its picture, and what it is called. */
const named = (id, key, cls) => el("span", { className: cls }, avatar(profiles[id]?.picture), nameOf(id, key));

/** Ask for the profiles of ids drawn that none was asked for yet, or of all of them once they
 *  are `stale`, and draw again if any came or changed. */
let asking = false, stale = false;
async function askProfiles() {
  if (!state || asking) return;
  const drawn = state.circles.flatMap((c) => [...c.members, ...c.requests].map((m) => m.id));
  const ids = [...new Set([state.me, ...drawn, ...state.excluded])]
    .filter((id) => stale || !(id in profiles));
  if (ids.length === 0) return;
  asking = true;
  stale = false;
  try {
    const before = JSON.stringify(ids.map((id) => profiles[id] ?? "unasked"));
    const answer = await call({ op: "profiles", ids });
    for (const id of ids) profiles[id] = answer.profiles?.[id] ?? null;
    if (JSON.stringify(ids.map((id) => profiles[id])) !== before) draw();
  } finally { asking = false; }
}
// A picture set on another node changes no context, so the profiles are asked for again now
// and then.
setInterval(() => { stale = true; void askProfiles().catch(() => {}); }, 5000);

/** Call the guest, and draw the state it answers with, after the change or the error. */
async function ask(request) {
  notice("");
  try {
    const answer = await call(request);
    if (!answer.ok) notice(answer.error);
    draw(answer.state);
  } catch (e) {
    notice(String(e.message || e));
  }
}

function draw(next) {
  if (next) state = next;
  if (!state) return;
  drawWho(state.me, profiles[state.me]);
  const list = $("circles");
  list.replaceChildren();
  if (state.circles.length === 0) list.append(el("section", {}, el("div", { className: "empty", textContent: "No circles yet. Create one, or ask to join one with its code." })));
  for (const c of state.circles) list.append(circleCard(c));
  const joining = $("joining");
  joining.replaceChildren();
  for (const id of state.joining) {
    joining.append(el("li", {}, el("span", { className: "grow muted", textContent: `asked to join ${short(id)}; waiting for a member to let you in` })));
  }
  $("excluded").replaceChildren(...state.excluded.map((id) => el("li", {}, named(id, null, "grow"),
    el("span", { className: "muted", textContent: "excluded: this node serves them nothing" }),
    button("Include", () => ask({ op: "exclude", id, on: false })))));
  void askProfiles().catch(() => {});
}

function circleCard(c) {
  const roleBadge = c.rank === OWNER ? el("span", { className: "badge owner", textContent: "yours" })
    : c.rank === ADMIN ? el("span", { className: "badge admin", textContent: "admin" })
    : c.in ? el("span", { className: "badge", textContent: "member" })
    : el("span", { className: "badge", textContent: c.banned ? "banned" : "not in" });
  const card = el("section", {},
    el("h2", {}, el("span", { textContent: c.name || "(unnamed)" }), roleBadge,
      el("span", { className: "muted", textContent: `owner ${c.rank === OWNER ? "you" : short(c.owner)}` })));
  if (!c.in) {
    const why = c.banned ? "You are banned from this circle." : c.waiting ? "You asked to join again; waiting for a member." : "You are no longer in this circle.";
    card.append(el("div", { className: "muted", textContent: why }));
    if (!c.banned && !c.waiting && c.code) card.append(button("Ask to join again", () => ask({ op: "knock", code: c.code })));
    return card;
  }
  card.append(el("div", { className: "muted" }, "code ",
    el("code", { className: "code", textContent: c.code, title: "Give this to whoever should ask to join" }),
    " ", button("Copy code", () => copyText(c.code)),
    // A new code voids the old, and the requests made with it: for a code that leaked.
    c.rank === OWNER ? armed("New code", () => ask({ op: "code", circle: c.id })) : ""));

  const members = el("ul", { className: "rows" });
  for (const m of c.members) {
    const row = el("li", {},
      named(m.id, m.key, `grow ${m.id === state.me ? "me" : "peer"}`),
      el("span", { className: `badge ${m.role}`, textContent: m.role }),
      m.key ? "" : el("span", { className: "muted", textContent: "key not known yet" }),
      m.retired.length ? el("span", { className: "muted", textContent: `${m.retired.length} retired key(s)` }) : "");
    if (c.rank === OWNER && m.rank < OWNER) {
      row.append(button(m.rank === ADMIN ? "Unmake admin" : "Make admin", () => ask({ op: "admin", circle: c.id, id: m.id, on: m.rank !== ADMIN })));
    }
    if (c.rank > m.rank) {
      row.append(armed("Kick", () => ask({ op: "kick", circle: c.id, id: m.id })));
      row.append(armed("Ban", () => ask({ op: "ban", circle: c.id, id: m.id })));
    }
    if (m.id !== state.me) {
      row.append(button("Exclude", () => ask({ op: "exclude", id: m.id, on: true })));
    } else if (c.rank === 0) {
      // A plain member leaves by kicking itself; an admin is unmade first, the owner stays.
      row.append(armed("Leave", () => ask({ op: "kick", circle: c.id, id: m.id })));
    }
    members.append(row);
  }
  card.append(members);

  if (c.requests.length) {
    card.append(el("div", { className: "muted", textContent: "asking to join" }));
    const rows = el("ul", { className: "rows" });
    for (const r of c.requests) {
      const row = el("li", {}, named(r.id, r.key, "grow peer"));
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
      // A ban is lifted by its author or by the owner.
      if (b.by === state.me || c.rank === OWNER) row.append(button("Unban", () => ask({ op: "unban", circle: c.id, id: b.id })));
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
/** A button that acts on its second click: the view's sandbox has no confirm(). */
function armed(text, onClick) {
  const b = button(text, () => {
    if (b.textContent === text) b.textContent = `Sure? ${text}`;
    else onClick();
  });
  return b;
}

$("create").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("name").value.trim();
  if (!name) return;
  $("name").value = "";
  ask({ op: "create", name });
});
$("join").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = $("code").value.trim().toLowerCase();
  if (!code) return;
  $("code").value = "";
  ask({ op: "knock", code });
});
$("refresh").addEventListener("click", () => ask({ op: "refresh" }));

// A nick or a picture may have changed with the context: profiles are asked for again.
app.onContext((c) => {
  ctx = c;
  stale = true;
  ask({ op: "state" });
});
app.onRender((bytes) => {
  if (bytes[0] === 2) draw(JSON.parse(dec.decode(bytes.subarray(1))));
});
app.ready();
