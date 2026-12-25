// Who is in a circle, and what each may change there (CIRCLES.md, The membership rule). It
// goes only by what it is given, the changes read from the posts held: it asks nobody, waits
// for nothing and looks at no clock. So all who hold the same posts work out the same, and
// test/circles-rule.test.mjs tries it by itself. app.json puts it in front of guest.js, which
// reads the posts and writes them.

/** The kinds of post in a circle's thread. All but a list are changes, each about one
 *  person. */
const LIST = 0, ACCEPT = 1, KICK = 2, BAN = 3, MAKE = 4, UNMAKE = 5;
const OWNER = 2, ADMIN = 1;
/** The most changes that one names as those it comes after. */
const MAX_NAMES = 64;

/** Who is in, by the owner `o` and the `changes`, each { id, by, kind, about, names, knock or
 *  keep } with ids in hex, `names` those of the changes it comes after (CIRCLES.md, The
 *  membership rule):
 *    rank(x)    x's rank
 *    out        for each x there is a change about, the last kicks and bans of them that count
 *    is(x)      "in", "left", "banned" or "out"
 *    counts     the accepts that count
 *    used(x)    the knocks that let x in no more
 *    tips(x)    what the next change about x names
 *    said(x)    the owner's last word on x: for an admin, what made them one */
function judge(o, changes) {
  const byId = new Map(changes.map((c) => [c.id, c])), of = Map.groupBy(changes, (c) => c.about);
  /** All that comes before one in `list`. */
  const past = (list) => {
    const out = new Set(), todo = [...list];
    for (const c of todo) {
      for (const b of c.names.map((id) => byId.get(id))) {
        if (b?.about !== c.about || out.has(b)) continue;
        out.add(b);
        todo.push(b);
      }
    }
    return out;
  };
  const last = (list) => {
    const old = past(list);
    return list.filter((c) => !old.has(c));
  };

  // The owner's last word on someone says whether they are an admin.
  const word = new Map([...of].map(([x, all]) => [x, last(all.filter((c) => c.by === o))]));
  const said = (x) => word.get(x) ?? [];
  const rank = (x) => {
    if (x === o) return OWNER;
    return said(x).length && said(x).every((c) => c.kind === MAKE) ? ADMIN : 0;
  };

  // A kick or ban counts if it is the owner's; or an admin's who had heard the owner's last
  // word on whom it is about, and signs it by what makes them an admin now. One from before
  // they were unmade names what made them one then.
  const removes = (c) => {
    if ((c.kind !== KICK && c.kind !== BAN) || c.by === c.about) return false;
    if (c.by === o || rank(c.by) <= rank(c.about)) return c.by === o;
    const heard = past([c]);
    return said(c.by).some((w) => c.names.includes(w.id)) && said(c.about).every((w) => heard.has(w));
  };
  const out = new Map([...of].map(([x, all]) => [x, last(all.filter(removes))]));
  const leaves = (x) => of.get(x).filter((c) => c.kind === KICK && c.by === x);

  // Whoever was put out, or left, is in again by an accept after that, with a knock not used
  // before.
  const counts = new Set();
  const knocks = (list) => new Set([...past(list)].map((c) => c.knock));
  const letIn = (x, after) => {
    const used = knocks(after), by = of.get(x).filter((c) => counts.has(c) && !used.has(c.knock));
    const answered = past(by);
    return by.length > 0 && after.every((c) => answered.has(c));
  };
  const is = (x) => {
    if (x === o) return "in";
    if (!of.has(x)) return "out";
    // The owner's stands until their next word, which they only have once it is lifted.
    const stands = (c) => c.kind === BAN && (c.by !== o || said(x).includes(c));
    if (out.get(x).some(stands)) return "banned";
    if (!letIn(x, out.get(x))) return "out";
    return letIn(x, [...out.get(x), ...leaves(x)]) ? "in" : "left";
  };

  // An accept counts by the owner, by whoever is in or has left, or if the last kick or ban of
  // its writer kept it.
  const met = new Set([o]), kept = (c) => out.get(c.by)?.some((r) => r.keep.includes(c.id));
  const count = (which) => {
    const accepts = changes.filter((c) => c.kind === ACCEPT && which(c));
    for (const c of accepts) counts.add(c);
    for (const x of new Set(accepts.map((c) => c.about))) {
      if (["in", "left"].includes(is(x))) met.add(x);
    }
  };
  count(kept);
  for (const x of met) count((c) => c.by === x);

  const used = (x) => knocks(of.has(x) ? [...out.get(x), ...leaves(x)] : []);
  const tips = (x) => {
    if (!of.has(x)) return [];
    const rest = last([...of.get(x).filter((c) => counts.has(c)), ...leaves(x)]);
    return [...new Set([...said(x), ...out.get(x), ...rest])].slice(0, MAX_NAMES);
  };
  return { rank, out, is, counts, used, tips, said };
}

/** What `by` signs to do `what` to `x`, where `s` is what `judge` says: the changes to post,
 *  in that order, each { kind, about, names, keep }, or none where it is so already. Throws
 *  where `by` may not. A removal is only from a rank above the target's own, or a plain member
 *  leaving. */
function changesOf(s, by, what, x) {
  const need = (ok, why) => { if (!ok) throw new Error("circles: " + why); };
  const rank = s.is(by) === "in" ? s.rank(by) : -1, is = s.is(x), admin = s.rank(x) === ADMIN;
  if (what === "accept") {
    need(rank >= 0, "only a member accepts");
    need(is !== "banned", "that id is banned; lift the ban first");
    return is === "in" ? [] : [change(s, by, ACCEPT, x)];
  }
  if (what === "make" || what === "unmake") {
    need(rank === OWNER, "only the owner makes an admin");
    need(is === "in" && x !== by, "only a member is made an admin");
    if (admin === (what === "make")) return [];
    return admin ? [...takenOver(s, by, x), change(s, by, UNMAKE, x)] : [change(s, by, MAKE, x)];
  }
  if (x === by) need(what === "kick" && rank === 0, "only a plain member leaves");
  else need(rank > s.rank(x), "only an admin removes a member, and only the owner an admin");
  const banned = is === "banned";
  need(banned === (what === "unban"), `that id is ${banned ? "banned already" : "not banned"}`);
  // A ban is lifted by a kick after it. A removal unmakes an admin too.
  return [...(admin ? takenOver(s, by, x) : []), change(s, by, what === "ban" ? BAN : KICK, x)];
}
/** One change by `by` about `x`, after all there is about them. An admin's names what made
 *  them one too, and a removal keeps whom `x` let in. */
function change(s, by, kind, x) {
  const theirs = [...s.counts].filter((c) => kind <= BAN && c.by === x);
  const right = s.rank(by) === ADMIN ? s.said(by) : [];
  return { kind, about: x, names: [...right, ...s.tips(x)].map((c) => c.id), keep: theirs.map((c) => c.id) };
}
/** What `admin` last said of each they kicked or banned, or lifted a ban of, said by the
 *  `owner`, who is about to unmake them, so that all stay as they are. */
function takenOver(s, owner, admin) {
  const by = [...s.out].filter(([, last]) => last.some((c) => c.by === admin));
  const as = { banned: BAN, out: KICK };
  return by.map(([x]) => change(s, owner, as[s.is(x)] ?? UNMAKE, x));
}
