// Persona's part in each app that keeps threadstore trees (docs/PERSONA.md, A retired device's
// posts). Persona decides, and this does it, as only the app can sign and delete what is its
// own:
//
//   - the posts of a retired device stay: it says how far they go, by what is held here;
//   - on a device that takes over from one, it shows the user its posts, those here and what each
//     peer has, copied to a store apart from the one that counts. Where they have said from which
//     post on to cut, this node's key signs those before it, and the old tree counts no more;
//   - it deletes the trees that persona says have not counted for long enough.
//
//   const store = Restore.open({ ...Threadstore.open's, names, blobs, describe });
//     names      threadstore's, and { mine(), found(trees), cuts(context), say(ends),
//                expired(trees) }: mine() is who this node signs as, or null: { id, ref, held,
//                why, retired, over }. `held` is whether it may sign nothing yet, as it may have
//                lost posts, and `why` says so. `retired` are the refs of the author's keys that
//                sign no more, and `over` those this one took over from. found() hears what there
//                is of those, and while held of this node's own: { context, tree, versions }
//                each, `tree` the key's ref. cuts() is what the author answered there, by ref:
//                { top, end, count }, a version's top and end, and the count of updates to keep.
//                say() says how far keys go: { ref, context, top } each, top null for one whose
//                tree counts no more. expired() says which trees to delete
//     blobs      where the bodies are, and where those of what it writes are kept, for good
//     describe   (post, body) → what a post says, in a few words; null for one whose body is
//                not here, and undefined for one the author is not to be asked of
//   store.review(peers, linked)  do all that, with what `peers` have, or while held all those
//                            `linked`, as one may not have let this node read at first: the
//                            contexts where posts were signed again
// and the rest is threadstore's, but nothing is written while held.

const Restore = (() => {
  "use strict";

  function open(options) {
    const { names, blobs, describe } = options, store = Threadstore.open(options);
    const copies = new Map();                    // peer hex -> the store of its copy
    function copyOf(peer) {
      if (!copies.has(peer)) {
        copies.set(peer, Threadstore.open({ ...options, at: `old.${peer}.`,
          accepts: async (author) => equal(author, (await names.self()).id),
          names: { ...names, admit: async () => true } }));
      }
      return copies.get(peer);
    }
    let stored = null;
    const load = () => (stored ??= (async () => {
      for (const k of await fs.list("old.")) copyOf(k.slice(4, 68));
    })());

    /** Say how far the author's retired keys go, by what is held here, wherever nobody has: a
     *  node with nothing of theirs takes it then, and nothing they sign later. Of those this one
     *  took over from the author is asked. */
    async function sayEnds(mine) {
      const ends = [];
      for (const { ref, context, top } of await store.heads(null, mine.id)) {
        if (!mine.retired.includes(ref) || mine.over.includes(ref)) continue;
        if (!(await names.admit(mine.id, ref, null, context, top))) {
          ends.push({ ref, context: toHex(context), top: toHex(top) });
        }
      }
      if (ends.length) await names.say(ends);
    }

    /** Whether the author is asked of the trees of their key `ref`. */
    const isAsked = (mine, ref) => (ref === mine.ref ? mine.held : mine.over.includes(ref));

    /** Copy what `peer` has of the trees taken over, and while held of this key's own, and their
     *  bodies. */
    async function copy(peer, mine) {
      for (const { context, author, ref, thread } of await store.list(peer, null)) {
        if (thread || !equal(author, mine.id) || !isAsked(mine, ref)) continue;
        const [stand] = await names.standing([[mine.id, context, [ref]]]);
        if (!stand.length) continue;
        const from = copyOf(toHex(peer));
        await from.sync([peer], context, "own");
        for (const h of await from.heads(context, mine.id)) {
          const posts = (await from.signedPosts(h)).posts.filter((p) => p.blen);
          if (posts.length) await blobs.fetch([peer], context, posts.map((p) => p.bodyHash));
        }
      }
    }

    /** The histories the copies of one tree, `trees`, have, the longest first: { from, h, more,
     *  peers: [{ peer, same }] }, with who has it, `same` where they go as far; and `more`,
     *  the posts of its other copies, as each may hold only the end of a lane. A copy that ends
     *  before the first's log starts may be of another history, so its posts are left out. */
    async function versions(trees) {
      const out = [];
      const longest = (a, b) => b.h.end - a.h.end || a.h.start - b.h.start;
      for (const { peer, from, h } of trees.sort(longest)) {
        const tops = [];
        for (const v of out) tops.push(await v.from.topAt(v.h, h.end));
        const top = await from.topAt(h, h.end);
        const i = tops.findIndex((t) => t === top || t === null);
        const version = out[i] ?? { from, h, more: [], peers: [] };
        if (i < 0) out.push(version);
        else if (tops[i]) version.more.push(...(await from.signedPosts(h)).posts);
        if (peer) version.peers.push({ peer, same: h.end === version.h.end });
      }
      return out;
    }

    /** What there is of the trees taken over, and while held of this key's own: { context, tree,
     *  versions } each. */
    async function trees(mine) {
      const all = new Map(), out = [];
      for (const [peer, from] of [[null, store], ...copies]) {
        for (const h of await from.heads(null, mine.id)) {
          const k = `${toHex(h.context)}.${h.ref}`;
          if (isAsked(mine, h.ref)) all.set(k, [...(all.get(k) ?? []), { peer, from, h }]);
        }
      }
      for (const of of all.values()) {
        const { context, ref: tree } = of[0].h;
        out.push({ context, tree, versions: await versions(of) });
      }
      return out;
    }

    /** Where the author has said from which post on tree `t` is cut, sign the posts before it
     *  with this node's key, and say that the tree counts no more. Answers whether they had. */
    async function cut(mine, { context, tree, versions }) {
      const answer = mine.held ? null : (await names.cuts(toHex(context)))?.[tree];
      for (const { from, h, more } of answer ? versions : []) {
        if ((await from.topAt(h, answer.end)) !== answer.top) continue;
        const own = (await store.posts(mine.id, context)).filter((p) => p.ref === mine.ref);
        const signed = new Set(own.map((p) => toHex(p.id)));
        const posts = (await from.signedPosts(h, more)).posts
          .filter((p) => p.count <= answer.count && !signed.has(p.id));
        for (const p of posts) await blobs.pin(context, p.bodyHash);
        if (posts.length) await store.publish(context, [], posts);
        await names.say([{ ref: tree, context: toHex(context), top: null }]);
        return true;
      }
      return false;
    }

    /** A version as its author is shown it: each post with when it was signed, what it says, and
     *  the updates up to it. */
    async function shown(context, { from, h, more, peers }) {
      const { posts, whole } = await from.signedPosts(h, more), out = [];
      for (const p of posts) {
        const text = describe(p, p.blen ? await blobs.get(context, p.bodyHash) : EMPTY);
        if (text !== undefined) out.push({ id: p.id, time: p.time, text, count: p.count });
      }
      return { end: h.end, top: toHex(h.top), peers, whole, posts: out };
    }

    /** Cut every tree the author has answered for: the contexts of those, and the trees left. */
    async function cutAll(mine) {
      const signed = [], left = [];
      for (const t of await trees(mine)) {
        if (await cut(mine, t)) signed.push(t.context);
        else left.push(t);
      }
      return { signed, left };
    }

    let cutting = Promise.resolve();            // the last `cutAll`
    let copying = 0;                            // how many reviews are copying from peers
    let told = "";                              // what was last found, in short
    async function review(peers = [], linked = peers) {
      const mine = await names.mine();
      if (!mine) return [];
      await load();
      if (!mine.held) await sayEnds(mine).catch(() => {});       // said again with the next peer
      copying++;
      for (const peer of mine.held ? linked : peers) await copy(peer, mine).catch(() => {});
      copying--;
      // One at a time, so that no two sign the same posts.
      cutting = cutting.catch(() => {}).then(() => cutAll(mine));
      const { signed, left } = await cutting;
      const now = JSON.stringify(left.map(({ context, tree, versions }) =>
        [toHex(context), tree, versions.map(({ h, peers }) => [toHex(h.top), h.start, peers])]));
      if (now !== told) {
        const found = [];
        for (const { context, tree, versions } of left) {
          const shows = await Promise.all(versions.map((v) => shown(context, v)));
          found.push({ context: toHex(context), tree, versions: shows });
        }
        await names.found(found);
        told = now;
      }
      // Another review may be copying: it does this once it has looked at what came.
      if (!copying && !left.length && !mine.held && copies.size) {
        for (const k of await fs.list("old.")) await fs.delete(k);
        copies.clear();
      }
      if (peers.length) {
        for (const t of await names.expired(await store.kept())) await store.drop(t);
      }
      return signed;
    }

    /** Fail while this node's key may sign nothing. */
    async function ready() {
      const mine = await names.mine();
      if (mine?.held) throw new Error(mine.why);
    }

    async function keepBodies(context, items) {
      for (const { body } of items) {
        if (body?.length) await blobs.keep(context, await sha256([body]), body, true);
      }
    }

    return { ...store, review,
      async publish(context, items, again) {
        await ready();
        await keepBodies(context, items);
        return await store.publish(context, items, again);
      },
      async create(first, more = []) {
        await ready();
        const made = await store.create(first, more);
        await keepBodies(made.context, [first, ...more]);
        return made;
      } };
  }

  return { open };
})();
