// Who is in a circle, tried at random: the rule as Circles' guest has it (`judge`, CIRCLES.md, The
// membership rule), with people who change things while they have not heard of each other, and an
// attacker who signs anything at all.
//
//   node --test test/circles-rule.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const guest = readFileSync(fileURLToPath(
  new URL("../assembly/circles-app/guest.js", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
const from = guest.indexOf("function judge("), source = guest.slice(from, guest.indexOf("\n}\n", from) + 3);
const ACCEPT = 1, KICK = 2, BAN = 3, MAKE = 4, UNMAKE = 5;
const OWNER = "owner", ROUNDS = 10000;
const PEOPLE = ["a", "b", "c", "d", "e", "f"];
const judge = new Function(`
  const ACCEPT = 1, KICK = 2, BAN = 3, MAKE = 4, UNMAKE = 5, OWNER = 2, ADMIN = 1, MAX_NAMES = 64;
  ${source} return judge;
`)();

let seed = 1, made = 0;
const random = (n) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = (list) => list[random(list.length)];
const newId = () => "p" + String(++made);
const knockOf = (x) => `${x}/${++made}`;

/** What is so by `posts`, of which the guest reads no making or unmaking but the owner's. */
function read(posts) {
  const s = judge(OWNER, posts.filter((p) => p.kind < MAKE || p.by === OWNER));
  return { ...s, admins: PEOPLE.filter((x) => s.rank(x) === 1) };
}

// What the app of `by` posts, by the `posts` it holds, as the guest's own functions do it.
function change(s, by, kind, about, more = {}) {
  const own = [...s.counts].filter((c) => kind <= BAN && c.by === about);
  return { id: newId(), by, kind, about, names: s.tips(about).map((c) => c.id),
    keep: own.map((c) => c.id), ...more };
}
function takenOver(s, x) {
  const by = [...s.out].filter(([, last]) => last.some((c) => c.by === x)).map(([y]) => y);
  return by.map((y) => change(s, OWNER, { banned: BAN, out: KICK }[s.is(y)] ?? UNMAKE, y));
}
const unmade = (s, x) => [...takenOver(s, x), change(s, OWNER, UNMAKE, x)];
function accept(posts, by, about) {
  const s = read(posts);
  if (s.is(by) !== "in" || ["in", "banned"].includes(s.is(about))) return [];
  return [change(s, by, ACCEPT, about, { knock: knockOf(about) })];
}
function remove(posts, by, about, kind) {
  const s = read(posts), leave = by === about;
  const may = leave ? kind === KICK && s.rank(by) === 0 : s.rank(by) > s.rank(about);
  if (s.is(by) !== "in" || !may || s.is(about) === "banned") return [];
  return [...(s.rank(about) ? takenOver(s, about) : []), change(s, by, kind, about)];
}
const unban = (posts, by, about) => [change(read(posts), by, KICK, about)];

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
    if (what < 3) more = accept(posts, by, about);
    else if (what < 5) more = remove(posts, by, about, what === 3 ? KICK : BAN);
    else if (what === 5) more = s.is(about) === "banned" && s.rank(by) ? unban(posts, by, about) : [];
    else if (what === 7) more = remove(posts, about, about, KICK);
    else if (by === OWNER && s.rank(about)) more = unmade(s, about);
    else if (by === OWNER && s.is(about) === "in") more = [change(s, by, MAKE, about)];
    for (const p of more) held.set(p.id, p);
    for (let k = random(4); k > 0; k--) meet(pick(all), pick(all));
  }
  for (const held of all) meet(all[0], held);
  // In any order: only what is held says who is in.
  const cut = random(4) === 0;
  return [...all[0].values()].filter(() => !cut || random(8)).sort(() => random(3) - 1);
}

test("who is in: a removal moves nobody else, and an attacker nobody at all", () => {
  let removed = 0, attacks = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const posts = history(), s = read(posts), how = (t, but) =>
      PEOPLE.filter((x) => x !== but).map((x) => `${x} ${t.is(x)}`).join();
    const at = `round ${round}`;
    for (const x of PEOPLE) {
      if (s.is(x) === "in") {
        assert.ok([...s.counts].some((c) => c.kind === ACCEPT && c.about === x), `${at}: ${x} asked`);
        const t = read([...posts, ...remove(posts, OWNER, x, KICK)]);
        assert.deepEqual([t.is(x), t.rank(x), how(t, x)], ["out", 0, how(s, x)], `${at}: ${x} kicked`);
        const admin = read([...posts, change(s, OWNER, MAKE, x)]);
        assert.deepEqual([admin.is(x), admin.rank(x)], ["in", 1], `${at}: ${x} made an admin`);
      } else {
        const lifted = [...posts, ...(s.is(x) === "banned" ? unban(posts, OWNER, x) : [])];
        assert.ok(["out", "left"].includes(read(lifted).is(x)), `${at}: ${x} has to ask`);
        assert.equal(read([...lifted, ...accept(lifted, OWNER, x)]).is(x), "in", `${at}: ${x} is let in`);
      }
    }
    for (const by of s.admins.filter((x) => s.is(x) === "in")) {
      for (const x of PEOPLE.filter((x) => s.is(x) === "in" && !s.rank(x))) {
        const t = read([...posts, ...remove(posts, by, x, BAN)]);
        assert.deepEqual([t.is(x), how(t, x)], ["banned", how(s, x)], `${at}: ${x}, by ${by}`);
      }
    }
    for (const x of s.admins) {
      removed++;
      const more = [...posts, ...unmade(s, x)], t = read(more);
      const again = [...more, change(t, OWNER, MAKE, x)];
      assert.deepEqual([t.is(x), t.rank(x), read(again).rank(x)], [s.is(x), 0, 1], `${at}: ${x}`);
      for (const t of [read(more), read(again)]) assert.equal(how(t, x), how(s, x), `${at}: ${x} unmade`);
    }
    for (const x of PEOPLE.filter((x) => s.is(x) === "banned")) {
      const t = read([...posts, ...unban(posts, pick([OWNER, ...s.admins]), x)]);
      assert.ok(["out", "left"].includes(t.is(x)), `${at}: anyone above ${x} lifts the ban`);
    }

    // An admin who says they had not heard that another is one puts them out neither now nor later.
    for (const [who, x] of s.admins.flatMap((a) => s.admins.map((b) => [a, b])).filter(([a, b]) => a !== b)) {
      const all = posts.map((p) => p.id), names = all.filter(() => !random(3));
      const lies = [KICK, BAN].map((kind) => ({ id: newId(), by: who, kind, about: x, names, keep: all }));
      const t = read([...posts, ...lies]), then = read([...posts, ...lies, change(t, OWNER, UNMAKE, x)]);
      assert.deepEqual([t.is(x), t.rank(x), then.is(x)], [s.is(x), 1, s.is(x)], `${at}: ${x}, by ${who}`);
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
  const all = [], say = (...item) => all.push(change(read(all), ...item));
  say(OWNER, ACCEPT, "a", { knock: "a/0" });
  const twice = read(all);
  all.push(change(twice, OWNER, MAKE, "a"), change(twice, OWNER, KICK, "a"));
  assert.equal(read(all).is("a"), "out");
  say(OWNER, ACCEPT, "b", { knock: "b/0" });
  say("b", ACCEPT, "a", { knock: "a/1" });
  assert.deepEqual([read(all).is("a"), read(all).rank("a")], ["in", 0], "a kick unmakes an admin");
  say(OWNER, MAKE, "b");
  // What let C in is cut, and an admin can still ban them once they are in again.
  say("a", ACCEPT, "c", { knock: "c/0" });
  const cut = all.at(-1);
  for (const kind of [MAKE, UNMAKE]) say(OWNER, kind, "c");
  all.splice(all.indexOf(cut), 1);
  assert.equal(read(all).is("c"), "out");
  say("a", ACCEPT, "c", { knock: "c/1" });
  say("b", BAN, "c");
  assert.equal(read(all).is("c"), "banned");
});

test("a ban an admin lifted stays lifted, whatever the owner says next", () => {
  for (const banner of [OWNER, "c"]) {
    const all = [], say = (...item) => all.push(change(read(all), ...item));
    for (const x of ["a", "b", "c"]) say(OWNER, ACCEPT, x, { knock: `${x}/0` });
    for (const x of ["b", "c"]) say(OWNER, MAKE, x);
    say(banner, BAN, "a");
    say("b", KICK, "a");
    assert.equal(read(all).is("a"), "out", "lifted, and not yet let in");
    const at = all.length, isAfter = (...items) => {
      all.length = at;
      for (const item of items) say(...item);
      return [read(all).is("a"), read(all).rank("a")];
    };
    const asks = { knock: "a/1" };
    assert.deepEqual(isAfter([OWNER, ACCEPT, "a", asks]), ["in", 0], "the owner lets them in");
    assert.deepEqual(isAfter(["c", ACCEPT, "a", asks], [OWNER, MAKE, "a"]), ["in", 1]);
    isAfter(["c", ACCEPT, "a", asks]);
    all.push(...unmade(read(all), "b"));
    assert.deepEqual([read(all).is("a"), read(all).rank("b")], ["in", 0], "b is no admin");
    say(OWNER, BAN, "a");
    assert.equal(read(all).is("a"), "banned", "and can be banned again");
  }
});

test("a member who floods a chain costs little to read, and keeps nobody in or out", () => {
  const start = [];
  for (const x of ["a", "b"]) start.push(change(read(start), OWNER, ACCEPT, x, { knock: `${x}/0` }));
  start.push(change(read(start), OWNER, MAKE, "b"), change(read(start), OWNER, ACCEPT, "c", { knock: "c/0" }));
  for (const kind of [KICK, ACCEPT]) {
    // It comes first, as a post's time is only its writer's word.
    const flood = [], from = Date.now(), by = kind === KICK ? "a" : "c";
    for (let i = 0; i < 20000; i++) {
      flood.push({ id: newId(), by, kind, about: "a", names: i % 2 ? [flood.at(-1).id] : [], keep: [],
        knock: kind === ACCEPT ? "a/0" : undefined });
    }
    flood.push(...start);
    flood.push(change(read(flood), "b", KICK, "a"));
    assert.equal(read(flood).is("a"), "out");
    flood.push(change(read(flood), "c", ACCEPT, "a", { knock: "a/1" }));
    assert.equal(read(flood).is("a"), kind === KICK ? "left" : "in", "but for who will not stay");
    assert.ok(flood.at(-1).names.length <= 64 && Date.now() - from < 5000, `${Date.now() - from} ms`);
  }
});
