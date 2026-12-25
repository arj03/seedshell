// Who is in a circle, and what each may change: the rule Circles ships
// (assembly/circles-app/rule.js), the file itself, against the rule as CIRCLES.md has it,
// written out here a second time, word for word and slow. They have to agree on every history
// a few people can make in a few steps, who hear of each other or not; and on long ones made
// at random, also with an attacker who signs anything at all. And what a change may do to
// others is checked on each.
//
//   node --test test/circles-rule.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const rule = readFileSync(fileURLToPath(
  new URL("../assembly/circles-app/rule.js", import.meta.url)), "utf8");
const { judge, changesOf, ACCEPT, KICK, BAN, MAKE, UNMAKE } = new Function(`${rule}
  return { judge, changesOf, ACCEPT, KICK, BAN, MAKE, UNMAKE };`)();
const OWNER = "owner", ROUNDS = 10000, STEPS = +(process.env.STEPS ?? 4);
const PEOPLE = ["a", "b", "c", "d", "e", "f"], WHATS = ["accept", "make", "unmake", "kick", "ban", "unban"];

let seed = 1, made = 0;
const random = (n) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = (list) => list[random(list.length)];
const newId = () => "p" + String(++made);
const knockOf = (x) => `${x}/${++made}`;

/** What is so by `posts`, of which the guest reads no making or unmaking but the owner's. */
const readable = (posts) => posts.filter((p) => p.kind < MAKE || p.by === OWNER);
function read(posts) {
  const s = judge(OWNER, readable(posts));
  return { ...s, admins: PEOPLE.filter((x) => s.rank(x) === 1) };
}
/** What `by`, who holds `posts` and so sees `s`, posts to do `what` to `x`; nothing where they
 *  may not. */
function act(posts, by, what, x, s = read(posts)) {
  let changes = [];
  try { changes = changesOf(s, by, what, x); } catch {}
  return changes.map((c) => ({ id: newId(), by, ...c, ...(c.kind === ACCEPT ? { knock: knockOf(x) } : {}) }));
}

/** The rule as CIRCLES.md has it (The membership rule): what each of `people` is, and whether
 *  the owner's last word made them an admin. */
function asWritten(changes, people) {
  const byId = new Map(changes.map((c) => [c.id, c])), before = new Map();
  /** All that `c` comes after, along the chain of whom it is about. */
  const pastOf = (c) => {
    if (!before.has(c)) {
      const named = c.names.map((id) => byId.get(id)).filter((b) => b && b.about === c.about);
      before.set(c, new Set([...named, ...named.flatMap((b) => [...pastOf(b)])]));
    }
    return before.get(c);
  };
  const isAfter = (c, d) => pastOf(c).has(d);
  const last = (list) => list.filter((c) => !list.some((d) => isAfter(d, c)));
  const about = (x, which) => changes.filter((c) => c.about === x && which(c));
  const word = (x) => last(about(x, (c) => c.by === OWNER));
  const isAdmin = (x) => word(x).length > 0 && word(x).every((c) => c.kind === MAKE);
  // A kick or ban counts of the owner's; of an admin's, of a member, when it comes after the
  // owner's last word about them, and names the owner's last word about the admin.
  const removal = (c) => (c.kind === KICK || c.kind === BAN) && c.by !== c.about && (c.by === OWNER
    || (isAdmin(c.by) && !isAdmin(c.about) && c.about !== OWNER && word(c.about).every((w) => isAfter(c, w))
      && word(c.by).some((w) => c.names.includes(w.id))));
  const removals = (x) => last(about(x, removal)), leaves = (x) => about(x, (c) => c.kind === KICK && c.by === x);
  // An accept counts when its writer is in, or has left, or the last kick or ban of them names
  // it.
  const is = (x, counts) => {
    if (x === OWNER) return "in";
    const bans = removals(x).filter((c) => c.kind === BAN);
    if (bans.some((c) => !about(x, (d) => d.by === OWNER).some((w) => isAfter(w, c)))) return "banned";
    // One after each, by a knock that no accept before those has.
    const letIn = (after) => {
      const had = new Set(after.flatMap((c) => [...pastOf(c)]).filter((c) => c.kind === ACCEPT).map((c) => c.knock));
      const good = counts.filter((c) => c.about === x && !had.has(c.knock));
      return good.length > 0 && after.every((c) => good.some((g) => isAfter(g, c)));
    };
    if (!letIn(removals(x))) return "out";
    return letIn([...removals(x), ...leaves(x)]) ? "in" : "left";
  };
  // From the owner outward, until nothing changes.
  let counts = [];
  for (let more = true; more;) {
    const now = changes.filter((c) => c.kind === ACCEPT && (["in", "left"].includes(is(c.by, counts))
      || removals(c.by).some((r) => r.keep.includes(c.id))));
    more = now.length > counts.length;
    counts = now;
  }
  return people.map((x) => `${x} ${is(x, counts)}${isAdmin(x) ? ", an admin" : ""}`).join("; ");
}
/** That the shipped rule says of `posts` what the written one does. */
function agree(posts, people, at) {
  const s = judge(OWNER, readable(posts));
  const says = people.map((x) => `${x} ${s.is(x)}${s.rank(x) === 1 ? ", an admin" : ""}`).join("; ");
  const want = asWritten(readable(posts), people);
  if (says !== want) assert.fail(`${at}: the rule says ${says}; as written: ${want}\n${JSON.stringify(posts)}`);
}

/** What the owner holds in the end of what they and six people did, who hear of each other now and
 *  then: the owner has two devices, and at times some posts are gone, as a takeover cut them. */
function history() {
  const has = new Map([OWNER, "phone", ...PEOPLE].map((x) => [x, new Map()])), all = [...has.values()];
  const meet = (x, y) => {
    for (const [a, b] of [[x, y], [y, x]]) for (const [id, p] of a) b.set(id, p);
  };
  for (let i = 6 + random(30); i > 0; i--) {
    const by = random(3) ? OWNER : pick(PEOPLE), about = pick(PEOPLE), what = random(10);
    const held = has.get(what === 7 ? about : by === OWNER && random(3) === 0 ? "phone" : by), posts = [...held.values()], s = read(posts);
    let more = [];
    if (what < 3) more = act(posts, by, "accept", about, s);
    else if (what < 5) more = act(posts, by, what === 3 ? "kick" : "ban", about, s);
    else if (what === 5) more = act(posts, by, "unban", about, s);
    else if (what === 7) more = act(posts, about, "kick", about, s);
    else more = act(posts, by, s.rank(about) ? "unmake" : "make", about, s);
    for (const p of more) held.set(p.id, p);
    for (let k = random(4); k > 0; k--) meet(pick(all), pick(all));
  }
  for (const held of all) meet(all[0], held);
  // In any order: only what is held says who is in.
  const cut = random(4) === 0;
  return [...all[0].values()].filter(() => !cut || random(8)).sort(() => random(3) - 1);
}

/** Whether `by` may do `what` to `x` as CIRCLES.md has it (Ranks; Removing), where `s` is
 *  so. */
function mayAsWritten(s, by, what, x) {
  const rank = s.rank(by), is = s.is(x);
  if (s.is(by) !== "in") return false;
  if (what === "accept") return is !== "in" && is !== "banned";                  // any member
  if (what === "make" || what === "unmake") return by === OWNER && is === "in" && s.rank(x) === +(what === "unmake");
  if (by === x) return what === "kick" && rank === 0;                            // leaves
  return rank > s.rank(x) && (is === "banned") === (what === "unban");
}
/** That where `by`, who holds `posts`, did `what` to `x`, it is so then, and nobody else was
 *  moved, but by an accept, those `x` had let in. */
function done(s, t, by, what, x, people, posts, at) {
  const [is, admin] = [t.is(x), t.rank(x) === 1];
  const so = { accept: is === "in", make: is === "in" && admin, unmake: is === s.is(x) && !admin, ban: is === "banned",
    kick: ["out", ...(by === x ? ["left"] : [])].includes(is) && !admin, unban: is === "out" || is === "left" };
  assert.ok(so[what], `${at}: ${by} did ${what} to ${x}, who is ${is}`);
  const lets = (y) => what === "accept" && posts.some((c) => c.kind === ACCEPT && c.by === x && c.about === y);
  for (const y of people.filter((y) => y !== x && !lets(y))) {
    assert.deepEqual([t.is(y), t.rank(y)], [s.is(y), s.rank(y)], `${at}: ${y}, as ${by} did ${what} to ${x}`);
  }
}

/** Every history of `steps` that the owner, on two devices, and `people` can make, once the
 *  owner did `start`, [what, whom] each, which all have heard of: at each step someone changes
 *  something, or two hear all of each other. `seen` gets each set of posts that somebody
 *  holds, or all have together, once. Answers how many histories there are, those that come to
 *  the same being one. */
function everyHistory(people, start, steps, seen) {
  const ids = new Map(), posts = [], sets = new Set(), met = new Set(), adds = new Map();
  const both = (a, b) => [...new Set([...a, ...b])].sort((x, y) => x - y);
  const states = new Map(), seenBy = (set) => {
    if (!states.has(set)) states.set(set, read(set.map((i) => posts[i])));
    return states.get(set);
  };
  /** What `by`, who holds `set`, holds after doing `what` to `x`. A post is known by what it
   *  says, so one history is not met twice; and a knock is sent to all, so two who let someone
   *  in at once do so by the same one. */
  const doing = (by, set, what, x) => {
    const holds = set.map((i) => posts[i]), s = seenBy(set);
    const knock = `${x}/${holds.filter((p) => p.kind === ACCEPT && p.about === x).length}`;
    return both(set, act(holds, by, what, x, s).map((made) => {
      const p = { ...made, ...(made.knock ? { knock } : {}) };
      const says = JSON.stringify([p.by, p.kind, x === p.about, p.about, p.names.toSorted(), p.keep.toSorted(), p.knock]);
      if (!ids.has(says)) {
        ids.set(says, posts.length);
        posts.push({ ...p, id: `#${posts.length}` });
      }
      return ids.get(says);
    }));
  };
  const after = (by, set) => {
    const at = `${by}|${set}`;
    if (!adds.has(at)) {
      const all = [], s = seenBy(set);
      for (const x of people) for (const what of WHATS) {
        const more = doing(by, set, what, x), did = more.length > set.length;
        assert.equal(did, mayAsWritten(s, by, what, x), `${by} may do ${what} to ${x}, who is ${s.is(x)}`);
        if (!did) continue;
        done(s, seenBy(more), by, what, x, people, set.map((i) => posts[i]), `after ${set.length} posts`);
        all.push(more);
      }
      adds.set(at, all);
    }
    return adds.get(at);
  };
  const look = (set) => {
    if (sets.has(set.join())) return;
    sets.add(set.join());
    seen(set.map((i) => posts[i]));
  };
  const who = [OWNER, OWNER, ...people];
  const first = start.reduce((set, [what, x]) => doing(OWNER, set, what, x), []);
  let now = [who.map(() => first)];
  for (let i = 0; i <= steps; i++) {
    const next = [];
    for (const held of now) {
      if (met.has(held.join("|"))) continue;
      met.add(held.join("|"));
      for (const set of [...held, held.reduce(both)]) look(set);
      for (let n = 0; n < who.length && i < steps; n++) {
        for (const more of after(who[n], held[n])) next.push(held.with(n, more));
        for (let m = n + 1; m < who.length; m++) {
          const all = both(held[n], held[m]);
          if (held[n].join() !== held[m].join()) next.push(held.with(n, all).with(m, all));
        }
      }
    }
    now = next;
  }
  return { histories: met.size, sets: sets.size };
}

test("every small history: the rule says of each what the document does", (t) => {
  const starts = [["a", "b"], [["accept", "a"], ["accept", "b"]], STEPS + 1, "two members"],
    more = [["a", "b"], [["accept", "a"], ["make", "a"], ["accept", "b"]], STEPS + 1, "an admin and a member"],
    three = [["a", "b", "c"], [["accept", "a"], ["make", "a"], ["accept", "b"], ["make", "b"], ["accept", "c"]],
      STEPS, "two admins and a member"];
  for (const [people, start, steps, name] of [starts, more, three]) {
    const { histories, sets } = everyHistory(people, start, steps, (posts) => agree(posts, people, name));
    t.diagnostic(`${name}: ${histories} histories of ${steps} steps, ${sets} sets of posts`);
    assert.ok(histories > 1000 && sets > 100);
  }
});

test("who is in: a removal moves nobody else, and an attacker nobody at all", () => {
  let removed = 0, attacks = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const posts = history(), s = read(posts), how = (t, but) =>
      PEOPLE.filter((x) => x !== but).map((x) => `${x} ${t.is(x)}`).join();
    const at = `round ${round}`;
    agree(posts, PEOPLE, at);
    for (const x of PEOPLE) {
      if (s.is(x) === "in") {
        assert.ok([...s.counts].some((c) => c.kind === ACCEPT && c.about === x), `${at}: ${x} asked`);
        const t = read([...posts, ...act(posts, OWNER, "kick", x, s)]);
        assert.deepEqual([t.is(x), t.rank(x), how(t, x)], ["out", 0, how(s, x)], `${at}: ${x} kicked`);
        const admin = read([...posts, ...act(posts, OWNER, "make", x, s)]);
        assert.deepEqual([admin.is(x), admin.rank(x)], ["in", 1], `${at}: ${x} made an admin`);
      } else {
        const lifted = [...posts, ...act(posts, OWNER, "unban", x, s)];
        assert.ok(["out", "left"].includes(read(lifted).is(x)), `${at}: ${x} has to ask`);
        assert.equal(read([...lifted, ...act(lifted, OWNER, "accept", x)]).is(x), "in", `${at}: ${x} is let in`);
      }
    }
    for (const by of s.admins.filter((x) => s.is(x) === "in")) {
      for (const x of PEOPLE.filter((x) => s.is(x) === "in" && !s.rank(x))) {
        const t = read([...posts, ...act(posts, by, "ban", x, s)]);
        assert.deepEqual([t.is(x), how(t, x)], ["banned", how(s, x)], `${at}: ${x}, by ${by}`);
      }
    }
    for (const x of s.admins.filter((x) => s.is(x) === "in")) {
      removed++;
      const more = [...posts, ...act(posts, OWNER, "unmake", x, s)], t = read(more);
      const again = [...more, ...act(more, OWNER, "make", x)];
      assert.deepEqual([t.is(x), t.rank(x), read(again).rank(x)], [s.is(x), 0, 1], `${at}: ${x}`);
      for (const t of [read(more), read(again)]) assert.equal(how(t, x), how(s, x), `${at}: ${x} unmade`);
    }
    for (const x of PEOPLE.filter((x) => s.is(x) === "banned")) {
      const t = read([...posts, ...act(posts, pick([OWNER, ...s.admins.filter((a) => s.is(a) === "in")]), "unban", x)]);
      assert.ok(["out", "left"].includes(t.is(x)), `${at}: anyone above ${x} lifts the ban`);
    }

    // An admin who says they had not heard that another is one puts them out neither now nor later.
    for (const [who, x] of s.admins.flatMap((a) => s.admins.map((b) => [a, b])).filter(([a, b]) => a !== b)) {
      const all = posts.map((p) => p.id), names = all.filter(() => !random(3));
      const lies = [KICK, BAN].map((kind) => ({ id: newId(), by: who, kind, about: x, names, keep: all }));
      const told = [...posts, ...lies], t = read(told);
      const then = read([...told, ...act(told, OWNER, "unmake", x)]);
      assert.deepEqual([t.is(x), t.rank(x), then.is(x)], [s.is(x), 1, s.is(x)], `${at}: ${x}, by ${who}`);
    }

    // An admin may also say of members what they like, and keep whomever they like let in.
    for (const by of round % 4 ? [] : s.admins) {
      const all = posts.map((p) => p.id), lies = PEOPLE.map((about) => ({ id: newId(), by, about,
        kind: pick([KICK, BAN, ACCEPT]), names: all.filter(() => random(4)), keep: all, knock: knockOf(about) }));
      agree([...posts, ...lies], PEOPLE, `${at}, ${by} lies of members`);
    }

    // The attacker is no admin, and has every knock accepted so far, and a friend's. Whoever is out
    // has none that is not `spent` where nothing was cut, no two changed them at once and every
    // accept counts.
    const knocks = posts.filter((p) => p.knock);
    const spent = PEOPLE.filter((x) => {
      const all = posts.filter((p) => p.about === x), ids = new Set(all.map((p) => p.id));
      if (all.some((p) => p.names.some((id) => !ids.has(id)))) return false;
      const names = new Set(all.map((p) => String(p.names)));
      return s.is(x) !== "in" && names.size === all.length &&
        all.every((p) => p.kind !== ACCEPT || s.counts.has(p));
    });
    for (const who of [...PEOPLE.filter((x) => !s.rank(x)), "stranger"]) {
      const lies = [];
      for (let i = 1 + random(5); i > 0; i--) {
        const kind = pick([ACCEPT, KICK, BAN, MAKE]), old = random(3) && knocks.length ? pick(knocks) : null;
        const about = kind === ACCEPT ? old?.about ?? "friend" : pick([...PEOPLE, who, "friend"]);
        const all = [...posts, ...lies].map((p) => p.id);
        lies.push({ id: newId(), by: who, kind, about, names: all.filter(() => !random(4)), keep: all,
          knock: kind === ACCEPT ? old?.knock ?? knockOf("friend") : undefined });
      }
      attacks++;
      if (round % 4 === 0) agree([...posts, ...lies], [...PEOPLE, "stranger", "friend"], `${at}, ${who} attacks`);
      const t = read([...posts, ...lies]), out = !["in", "left"].includes(s.is(who));
      for (const x of [...PEOPLE, "friend"]) {
        const [was, is] = [s.is(x), t.is(x)], what = `${at}: ${x}, by ${who}, ${s.is(who)}`;
        if (x !== who && was === "in") assert.equal(is, "in", what);
        if (x !== who && was === "banned") assert.equal(is, "banned", what);
        if ((out || spent.includes(x)) && was !== "in") assert.notEqual(is, "in", what);
      }
    }
  }
  assert.ok(removed > ROUNDS / 3 && attacks > ROUNDS, `${removed} admins, ${attacks} attacks`);
});

test("what the owner says at once on two devices, and what a cut leaves of a chain", () => {
  const all = [], say = (...item) => all.push(...act(all, ...item));
  say(OWNER, "accept", "a");
  const twice = [...all];
  all.push(...act(twice, OWNER, "make", "a"), ...act(twice, OWNER, "kick", "a"));
  assert.equal(read(all).is("a"), "out");
  say(OWNER, "accept", "b");
  say("b", "accept", "a");
  assert.deepEqual([read(all).is("a"), read(all).rank("a")], ["in", 0], "a kick unmakes an admin");
  say(OWNER, "make", "b");
  // What let C in is cut, and an admin can still ban them once they are in again.
  say("a", "accept", "c");
  const cut = all.at(-1);
  for (const what of ["make", "unmake"]) say(OWNER, what, "c");
  all.splice(all.indexOf(cut), 1);
  assert.equal(read(all).is("c"), "out");
  say("a", "accept", "c");
  say("b", "ban", "c");
  assert.equal(read(all).is("c"), "banned");
});

test("a removal keeps whom the one removed let in, and nobody that someone else did", () => {
  const all = [], say = (...item) => all.push(...act(all, ...item));
  for (const x of ["a", "b", "c"]) say(OWNER, "accept", x);
  say(OWNER, "make", "b");
  // C lets D in, not having heard that the owner just kicked C.
  const late = act(all, "c", "accept", "d");
  say(OWNER, "kick", "c");
  all.push(...late);
  agree(all, PEOPLE, "d, let in by c");
  assert.equal(read(all).is("d"), "out");
  const [kick] = act(all, "b", "kick", "a");
  all.push({ ...kick, keep: late.map((p) => p.id) });
  agree(all, PEOPLE, "d, whom a kick of a says it keeps");
  assert.equal(read(all).is("d"), "out");
});

test("a kick the owner had not seen as they unmade the admin stays dead once they make them one again", () => {
  const all = [], say = (...item) => all.push(...act(all, ...item));
  for (const x of ["a", "b"]) say(OWNER, "accept", x);
  say(OWNER, "make", "b");
  const unseen = act(all, "b", "kick", "a");
  say(OWNER, "unmake", "b");
  all.push(...unseen);
  assert.equal(read(all).is("a"), "in", "b is no admin");
  say(OWNER, "make", "b");
  assert.deepEqual([read(all).is("a"), read(all).rank("b")], ["in", 1], "nor was it as this one");
  say("b", "kick", "a");
  assert.equal(read(all).is("a"), "out", "and now it is");
  agree(all, PEOPLE, "all of it");
});

test("a ban an admin lifted stays lifted, whatever the owner says next", () => {
  for (const banner of [OWNER, "c"]) {
    const all = [], say = (...item) => all.push(...act(all, ...item));
    for (const x of ["a", "b", "c"]) say(OWNER, "accept", x);
    for (const x of ["b", "c"]) say(OWNER, "make", x);
    say(banner, "ban", "a");
    say("b", "unban", "a");
    assert.equal(read(all).is("a"), "out", "lifted, and not yet let in");
    const at = all.length, isAfter = (...items) => {
      all.length = at;
      for (const item of items) say(...item);
      return [read(all).is("a"), read(all).rank("a")];
    };
    assert.deepEqual(isAfter([OWNER, "accept", "a"]), ["in", 0], "the owner lets them in");
    assert.deepEqual(isAfter(["c", "accept", "a"], [OWNER, "make", "a"]), ["in", 1]);
    isAfter(["c", "accept", "a"], [OWNER, "unmake", "b"]);
    assert.deepEqual([read(all).is("a"), read(all).rank("b")], ["in", 0], "b is no admin");
    say(OWNER, "ban", "a");
    assert.equal(read(all).is("a"), "banned", "and can be banned again");
  }
});

test("a member who floods a chain costs little to read, and keeps nobody in or out", () => {
  const start = [];
  for (const x of ["a", "b", "c"]) start.push(...act(start, OWNER, "accept", x));
  start.push(...act(start, OWNER, "make", "b"));
  for (const kind of [KICK, ACCEPT]) {
    // It comes first, as a post's time is only its writer's word.
    const flood = [], from = Date.now(), by = kind === KICK ? "a" : "c";
    for (let i = 0; i < 20000; i++) {
      flood.push({ id: newId(), by, kind, about: "a", names: i % 2 ? [flood.at(-1).id] : [], keep: [],
        knock: kind === ACCEPT ? start[0].knock : undefined });
    }
    flood.push(...start);
    flood.push(...act(flood, "b", "kick", "a"));
    assert.equal(read(flood).is("a"), "out");
    flood.push(...act(flood, "c", "accept", "a"));
    assert.equal(read(flood).is("a"), kind === KICK ? "left" : "in", "but for who will not stay");
    assert.ok(flood.at(-1).names.length <= 64 && Date.now() - from < 5000, `${Date.now() - from} ms`);
  }
});
