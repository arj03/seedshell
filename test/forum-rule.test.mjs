// Which texts and images a node holds for good: the rule Forum ships, the file itself
// (assembly/forum-app/rule.js), against the rule as FORUM.md has it, written out here a second
// time, word for word and slow. They have to agree on every history of a few posts, in whatever
// order it comes, and on long ones made at random. And what the forum then does by it
// (posts.js, `hold`) is checked on a real blobstore, as posts, texts and cuts come and go.
//
//   node --test test/forum-rule.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { network, node, hex, sha } from "./guest-harness.mjs";

function source(path) {
  const file = fileURLToPath(new URL(`../${path}`, import.meta.url));
  return readFileSync(file, "utf8").replace(/^export /gm, "");
}
const FILES = ["browser/bytes.js", "assembly/guest-lib/base.js", "assembly/forum-app/rule.js",
  "assembly/forum-app/posts.js"].map(source).join("\n");
const enc = (s) => new TextEncoder().encode(s), dec = (b) => new TextDecoder().decode(b);
/** The forum's own files, with the stores they stand on as given. */
function forum({ blobs, store, keepsAuthor } = {}) {
  const given = { HOST: {}, utf8Encode: enc, utf8Decode: dec, blobs, store, keepsAuthor };
  const make = new Function(...Object.keys(given), `${FILES}
    return { toKeep, shown, hold, bodyOf, REPLY, EDIT, DELETE, START };`);
  return make(...Object.values(given));
}
const { toKeep, shown, bodyOf, REPLY, EDIT, DELETE, START } = forum();

let seed = 1;
const random = (n) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = (list) => list[random(list.length)];
function shuffled(list) {
  const drawn = list.map((x) => [random(1 << 20), x]);
  return drawn.sort(([a], [b]) => a - b).map(([, x]) => x);
}

const EMPTY = new Uint8Array(0), NOBODY = new Uint8Array(32);
const AUTHORS = ["ann", "bob", "cat"].map((name) => sha(enc(name)));
const THREADS = ["one", "two"].map((name) => sha(enc(name)));
const linkOf = ({ author, id }) => Uint8Array.from([...author, ...id]);
const IMAGES = [1, 2, 3].map((n) => {
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, n]);
  return { hash: sha(bytes), size: bytes.length, thumb: EMPTY, bytes };
});
// Few enough that posts often have the same bytes.
const BODIES = ["yes", "no"].flatMap((text) => [null, ...IMAGES].map((image) => {
  const bytes = bodyOf(text, image);
  return { bytes, hash: sha(bytes), image: image && { hash: image.hash } };
}));

let made = 0;
/** A post with its text as read, `text` one of BODIES, or none for a deletion; `about` the post
 *  it edits or deletes, if any. */
function postOf(kind, author, thread, about, text = null, time = random(3)) {
  const id = sha(enc(String(++made))), body = text?.bytes ?? EMPTY;
  const parent = { author: about?.author ?? NOBODY, id: about?.id ?? NOBODY };
  return { id, author, link: linkOf({ author, id }), thread, kind, parent, time, body,
    blen: body.length, bodyHash: text?.hash ?? sha(EMPTY), image: text?.image ?? null };
}
function anyPost(posts) {
  const kind = posts.length ? pick([START, REPLY, REPLY, EDIT, EDIT, DELETE]) : START;
  const about = [EDIT, DELETE].includes(kind) ? pick(posts) : null;
  // Mostly what an app writes; also one of somebody else's post, or from another thread.
  const author = about && random(4) ? about.author : pick(AUTHORS);
  const thread = about && random(8) ? about.thread : pick(THREADS);
  return postOf(kind, author, thread, about, kind === DELETE ? null : pick(BODIES));
}

/** Hashes in hex, each once. */
const named = (hashes) => [...new Set(hashes.map(hex))].sort();
/** The rule as FORUM.md has it (What is held for good). */
function asWritten(posts, keeps) {
  const is = (a, b) => hex(a) === hex(b);
  /** The posts of `kind` that change the one `to` links in `thread`: its own author's, there. */
  const changes = (kind, to, thread) => posts.filter((q) => q.kind === kind
    && is(linkOf(q.parent), to) && is(q.author, q.parent.author) && is(q.thread, thread));
  const isDeleted = (to, thread) => changes(DELETE, to, thread).length > 0;
  const isEdit = (p) => p.kind === EDIT && is(p.author, p.parent.author);

  const texts = posts.filter((p) => p.blen
    && !isDeleted(isEdit(p) ? linkOf(p.parent) : p.link, p.thread));

  const isLater = (p, q) => p.time > q.time || (p.time === q.time && hex(p.id) > hex(q.id));
  const shows = posts.filter((p) => ![EDIT, DELETE].includes(p.kind)
    && keeps(hex(p.author)) && !isDeleted(p.link, p.thread));
  const images = shows.map((p) => {
    const edits = changes(EDIT, p.link, p.thread);
    const newest = edits.find((q) => !edits.some((r) => isLater(r, q)));
    return (newest?.body ? newest : p).image;
  });
  return { texts: named(texts.map((p) => p.bodyHash)),
    images: named(images.filter(Boolean).map((image) => image.hash)) };
}
function asShipped(posts, keeps) {
  const { texts, images } = toKeep(posts, keeps);
  return { texts: [...texts.keys()].sort(), images: [...images.keys()].sort() };
}
const keepsOf = (...kept) => (who) => kept.some((author) => hex(author) === who);

test("every small history, in every order: the rule says what the document does", (t) => {
  const [ann, bob] = AUTHORS, [one] = THREADS, keeps = keepsOf(ann);
  let histories = 0;
  function orders(list) {
    if (list.length < 2) return [list];
    return list.flatMap((x, i) => orders(list.toSpliced(i, 1)).map((rest) => [x, ...rest]));
  }
  const show = (posts) =>
    shown(posts).map((p) => [hex(p.id), p.edited, !!p.deleted]).sort();
  /** Every way to go on from `posts` by `steps` more. */
  function go(posts, steps) {
    const want = asWritten(posts, keeps);
    for (const order of orders(posts)) {
      assert.deepEqual(asShipped(order, keeps), want);
      assert.deepEqual(show(order), show(posts), "what shows goes by the posts alone too");
    }
    histories++;
    if (!steps) return;
    for (const author of [ann, bob]) {
      go([...posts, postOf(REPLY, author, one, null, BODIES[1], 1)], steps - 1);
      for (const about of posts) {
        // Two edits of one time are told apart by their ids.
        go([...posts, postOf(EDIT, author, one, about, BODIES[2], 1)], steps - 1);
        go([...posts, postOf(DELETE, author, one, about)], steps - 1);
      }
    }
  }
  go([postOf(START, ann, one, null, BODIES[1], 0)], 3);
  t.diagnostic(`${histories} histories`);
});

test("long histories at random: the same, whoever is kept and whatever is missing", () => {
  for (let round = 0; round < 1500; round++) {
    const posts = [], keeps = keepsOf(...AUTHORS.filter(() => random(2)));
    for (let n = 1 + random(14); n > 0; n--) posts.push(anyPost(posts));
    // A post not held, and texts not here.
    if (random(2)) posts.splice(random(posts.length), 1);
    for (const p of posts) {
      if (p.blen && !random(6)) Object.assign(p, { body: null, image: null });
    }
    assert.deepEqual(asShipped(shuffled(posts), keeps), asWritten(posts, keeps));
  }
});

const CTX = new Uint8Array(33).fill(1);
/** What a node has of a space: a real blobstore, and the posts that `count`, those `cut`, and
 *  those on the side, `aside`, as threadstore and persona-restore.js would give them. */
function space(name) {
  const { blobs } = node(network(), { name });
  const s = { count: [], cut: [], aside: [], kept: new Set(), blobs };
  const copies = (posts) => posts.map((p) => ({ ...p }));
  const store = {
    async posts(author, ctx, threads) {
      const asked = threads?.map(hex);
      return copies(s.count.filter((p) => !asked || asked.includes(hex(p.thread))));
    },
    aside: async () => copies(s.aside),
  };
  const { hold } = forum({ blobs, store,
    keepsAuthor: async (ctx, author) => s.kept.has(hex(author)) });
  s.hold = (threads) => hold(CTX, threads);
  /** What is held for good. */
  s.pinned = async () => {
    const out = new Set();
    for (const { hash } of [...BODIES, ...IMAGES]) {
      if (await blobs.pinned(CTX, hash)) out.add(hex(hash));
    }
    return out;
  };
  /** What the rule keeps for `posts`, of what is here. An image is known by its post's text. */
  s.right = async (posts) => {
    const read = copies(posts), here = new Set();
    for (const p of read) {
      if (p.blen) p.body = await blobs.get(CTX, p.bodyHash);
      if (!p.body) p.image = null;
    }
    const { texts, images } = asWritten(read, (who) => s.kept.has(who));
    for (const h of [...texts, ...images]) {
      if (await blobs.get(CTX, Buffer.from(h, "hex"))) here.add(h);
    }
    return here;
  };
  return s;
}
/** What may happen there. A post answers its thread, which is held to the rule by itself. */
const events = {
  post(s) {
    const p = anyPost(s.count);
    s.count.push(p);
    return [hex(p.thread)];
  },
  async blob(s) {
    const { bytes, hash } = pick([...BODIES, ...IMAGES]);
    await s.blobs.keep(CTX, hash, bytes, !random(2));
  },
  keep(s) {
    const who = hex(pick(AUTHORS));
    if (!s.kept.delete(who)) s.kept.add(who);
  },
  cut(s) {
    const stays = new Set(s.count.filter(() => random(3)));
    s.cut.push(...s.count.filter((p) => !stays.has(p)));
    s.count = [...stays];
  },
  side(s) {
    const author = pick(AUTHORS);
    s.aside.push(...s.count.filter((p) => p.author === author));
    s.count = s.count.filter((p) => p.author !== author);
  },
  back(s) {
    s.count.push(...s.cut.splice(0), ...s.aside.splice(0));
  },
};
const OFTEN = ["post", "post", "post", "blob", "blob", "keep", "cut", "side", "back"];

test("what is held for good is what the rule says, as posts and cuts come and go", async () => {
  const met = { let: 0, aside: 0, back: 0 };
  for (let round = 0; round < 100; round++) {
    const s = space("n" + round);
    for (let step = 0; step < 25; step++) {
      const before = await s.pinned(), what = pick(OFTEN);
      const threads = (await events[what](s)) ?? null;
      const lacking = await s.hold(threads), pinned = await s.pinned();
      const counts = await s.right(s.count), aside = await s.right(s.aside);
      const all = new Set([...counts, ...aside]);

      // Exactly what the posts that count have it keep, and those on the side.
      if (!threads) assert.deepEqual([...pinned].sort(), [...all].sort(), what);
      // In a thread by itself, its texts at once; and nothing is let go that is kept.
      for (const p of threads ? s.count : []) {
        if (!p.blen || hex(p.thread) !== threads[0]) continue;
        const h = hex(p.bodyHash);
        assert.equal(pinned.has(h), all.has(h), "a text of the thread");
      }
      for (const h of all) {
        if (before.has(h)) assert.ok(pinned.has(h), `${what}: let go though kept`);
      }
      for (const p of lacking.texts) {
        assert.equal(await s.blobs.get(CTX, p.bodyHash), null, "said to be missing");
      }

      met.let += [...before].filter((h) => !pinned.has(h)).length;
      met.aside += [...aside].filter((h) => !counts.has(h)).length;
      if (what === "back") met.back += [...pinned].filter((h) => !before.has(h)).length;
    }
  }
  for (const [kind, n] of Object.entries(met)) assert.ok(n > 20, `met: ${kind}, ${n}`);
});
