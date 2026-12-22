// restore: a threadstore whose author can move to another key, or lose what is here, and get
// their posts back (../../docs/PERSONA.md, The cutover).
//
// What peers have of the author's own posts is copied to a store of its own for each peer,
// apart from the one that counts: a copy is never served, shown as counting or signed again. The
// author is asked, tree by tree, which version is theirs and which posts they keep. Then their
// key's tree begins with those, and the copies go.
//
//   const store = Restore.open({ ...Threadstore.open's, names, blobs, describe });
//     names      threadstore's, and { mine(), kept(context, ref), found(questions) }: mine() is
//                what this node answers for, or null: { id, held, why, places }. `places` are
//                the keys it signs with, its own first, each { ref, after }, `after` the refs
//                of the keys whose place it took. `held` is whether it may sign nothing yet, as
//                it may have lost posts, and `why` says so. kept() is what the author answered
//                there for the key `ref`, or null: { ids, trees }, the posts kept and the trees
//                they were shown. found() hears what waits for an answer
//     blobs      where the bodies are
//     describe   (post, body) → what a post says, in a few words; body null if not here
//   store.review(peers, linked)  copy what `peers` have, or while held all those `linked`, as
//                            one may not have let this node read at first; start over wherever
//                            the author has answered, and ask of the rest: the contexts started
//                            over in
//   store.waiting(context)   the posts there that wait for this node's own key, as `posts` has
//                            them, the longest version's: for its author alone to see
// and the rest is threadstore's, but nothing is written where an answer is due.

const Restore = (() => {
  "use strict";

  /** `list` in groups of one context, which `contextOf` gives of each. */
  function grouped(list, contextOf) {
    const out = new Map();
    for (const x of list) {
      const c = toHex(contextOf(x));
      out.set(c, [...(out.get(c) ?? []), x]);
    }
    return [...out.values()];
  }

  function open(options) {
    const { names, blobs, describe } = options, store = Threadstore.open(options);
    const copies = new Map();                    // peer hex -> the store of its copy
    function copyOf(peer) {
      if (!copies.has(peer)) {
        copies.set(peer, Threadstore.open({ ...options, at: `old.${peer}.`, keeps: () => false,
          accepts: async (author) => equal(author, (await names.self()).id),
          names: { ...names, admit: async () => true } }));
      }
      return copies.get(peer);
    }
    let stored = null;
    const load = () => (stored ??= (async () => {
      for (const k of await fs.list("old.")) copyOf(k.slice(4, 68));
    })());
    /** What this node answers for, or null where nothing can wait for an answer. */
    async function asked() {
      const mine = await names.mine();
      return mine && (mine.held || mine.places.some((p) => p.after.length)) ? mine : null;
    }

    /** Copy what `peer` has of the trees that wait for an answer, and their bodies. */
    async function copy(peer, mine) {
      const all = await store.list(peer, null).catch(() => []);
      const rows = all.filter((r) => equal(r.author, mine.id));
      for (const own of grouped(rows, (r) => r.context)) {
        const { context } = own[0], refs = own.map((r) => r.ref);
        const here = (await store.heads(context, mine.id)).map((h) => h.ref);
        const waits = ({ ref, after }) => (mine.held && refs.includes(ref)) ||
          (!here.includes(ref) && after.some((r) => refs.includes(r)));
        if (!mine.places.some(waits)) continue;
        const from = copyOf(toHex(peer));
        const threads = own.filter((r) => r.thread).map((r) => r.thread);
        await from.sync([peer], context, "own", { threads });
        for (const h of await from.heads(context, mine.id)) {
          const posts = (await from.signedPosts(h)).posts.filter((p) => p.blen);
          if (posts.length) await blobs.fetch([peer], context, posts.map((p) => p.bodyHash));
        }
      }
    }

    /** The histories the copies of one tree, `trees`, have, the longest first: { from, h, here,
     *  peers: [{ peer, same }] }, with who has it, `same` where they have all of it. */
    async function versions(trees) {
      const out = [];
      for (const { peer, from, h } of trees.sort((a, b) => b.h.end - a.h.end)) {
        const tops = [];
        for (const v of out) tops.push(await v.from.topAt(v.h, h.end));
        const top = await from.topAt(h, h.end);
        const i = tops.findIndex((t) => t === top || t === null);
        const version = out[i] ?? { from, h, here: false, peers: [] };
        if (i < 0) out.push(version);
        if (peer) version.peers.push({ peer, same: h.end === version.h.end });
        else version.here = true;
      }
      return out;
    }

    /** What waits for an answer, in `within` or with null in any context: { context, place,
     *  trees: [{ tree, versions }] }, the trees whose place the key `place` took and has yet to
     *  start over from; and while held, this key's own, which the author says is all there. */
    async function questions(mine, within = null) {
      await load();
      const all = [], out = [];
      for (const [peer, from] of [[null, store], ...copies]) {
        for (const h of await from.heads(within, mine.id)) all.push({ peer, from, h });
      }
      for (const here of grouped(all, (t) => t.h.context)) {
        for (const { ref: place, after } of mine.places) {
          const started = here.some((t) => t.from === store && t.h.ref === place);
          if (started && !mine.held) continue;
          const refs = [place, ...after].filter((ref) => here.some((t) => t.h.ref === ref));
          const [stand] = await names.standing([[mine.id, refs]]), trees = [];
          for (const tree of stand.filter((ref) => mine.held || ref !== place)) {
            trees.push({ tree, versions: await versions(here.filter((t) => t.h.ref === tree)) });
          }
          if (trees.length) out.push({ context: here[0].h.context, place, trees });
        }
      }
      return out;
    }

    /** Start over from `all`, questions, where the author has answered: with the posts they kept,
     *  and none they were not shown. Answers the contexts, and the questions that still wait. */
    async function settle(mine, all) {
      const started = [], waiting = [];
      for (const q of all) {
        const { context, place, trees } = q;
        const kept = mine.held ? null : await names.kept(toHex(context), place);
        if (!kept || !trees.every((t) => kept.trees.includes(t.tree))) {
          waiting.push(q);
          continue;
        }
        const ids = new Set(kept.ids), posts = [];
        for (const { from, h } of trees.flatMap((t) => t.versions)) {
          for (const p of (await from.signedPosts(h)).posts) if (ids.delete(p.id)) posts.push(p);
        }
        for (const p of posts) await blobs.pin(context, p.bodyHash);
        await store.startOver(context, place, posts);
        started.push(context);
      }
      return { started, waiting };
    }

    /** A version as its author is shown it: each post with when it was signed and what it says. */
    async function shown(context, { from, h, here, peers }) {
      const { posts, whole } = await from.signedPosts(h), out = [];
      for (const p of posts) {
        const body = p.blen ? await blobs.get(context, p.bodyHash) : EMPTY;
        out.push({ id: p.id, time: p.time, text: describe(p, body) });
      }
      return { here, peers, whole, posts: out };
    }

    /** Delete the copies, as nothing waits for an answer. */
    async function done() {
      await load();
      for (const k of copies.size ? await fs.list("old.") : []) await fs.delete(k);
      copies.clear();
    }

    let told = false;                            // whether anything waited, when last said
    async function review(peers = [], linked = peers) {
      const mine = await asked();
      if (!mine) {
        await done();
        return [];
      }
      await load();
      for (const peer of mine.held ? linked : peers) await copy(peer, mine).catch(() => {});
      const { started, waiting } = await settle(mine, await questions(mine)), found = [];
      for (const { context, place, trees } of waiting) {
        for (const { tree, versions: all } of trees) {
          const versions = await Promise.all(all.map((v) => shown(context, v)));
          found.push({ context: toHex(context), place, tree, versions });
        }
      }
      if (told || found.length) await names.found(found);
      told = found.length > 0;
      if (!mine.held && !told) await done();
      return started;
    }

    async function waiting(context) {
      const mine = await asked(), out = [];
      for (const { place, trees } of mine ? await questions(mine, context) : []) {
        for (const { tree, versions: [{ from }] } of place === mine.places[0].ref ? trees : []) {
          if (from === store) continue;
          out.push(...(await from.posts(mine.id, context)).filter((p) => p.ref === tree));
        }
      }
      return out;
    }

    /** Fail where an answer is due before this node's key may sign in `context`, or with null
     *  in a new one. */
    async function ready(context) {
      const mine = await asked();
      if (!mine) return;
      if (mine.held) throw new Error(mine.why);
      const { waiting } = await settle(mine, context ? await questions(mine, context) : []);
      if (waiting.some((q) => q.place === mine.places[0].ref)) throw new Error(mine.why);
    }

    return { ...store, review, waiting,
      async publish(context, items) {
        await ready(context);
        return await store.publish(context, items);
      },
      async create(first, more) {
        await ready(null);
        return await store.create(first, more);
      } };
  }

  return { open };
})();
