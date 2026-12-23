// restore: a threadstore whose author can move to another key, or lose what is here, and get
// their posts back (../../docs/PERSONA.md, The cutover).
//
// What peers have of the author's own posts is copied to a store of its own for each peer,
// apart from the one that counts: a copy is never served, shown as counting or signed again. The
// author is asked, tree by tree, which version is theirs and which posts they keep. Then their
// key's tree begins with those, and the copies go.
//
//   const store = Restore.open({ ...Threadstore.open's, names, blobs, describe });
//     names      threadstore's, and { mine(), kept(context), found(questions), ends(list) }:
//                mine() is what this node answers for, or null: { id, ref, after, held, why,
//                retired }. It signs with the key `ref`, and `after` are the refs of the keys
//                whose place that took. `held` is whether it may sign nothing yet, as it may
//                have lost posts, and `why` says so. `retired` are the author's other keys that
//                sign no more. kept() is what the author answered there, or null: { ids, trees },
//                the posts kept and the trees they were shown. found() hears what waits for an
//                answer, and ends() how far retired keys go, { ref, context, top } each
//     blobs      where the bodies are, and where those of what it writes are kept, for good
//     describe   (post, body) → what a post says, in a few words; null for one whose body is
//                not here, and undefined for one the author is not to be asked of
//   store.review(peers, linked)  copy what `peers` have, or while held all those `linked`, as
//                            one may not have let this node read at first; start over wherever
//                            the author has answered, and ask of the rest: the contexts started
//                            over in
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
    /** What this node answers for, or null where nothing can wait for an answer. */
    async function asked() {
      const mine = await names.mine();
      return mine && (mine.held || mine.after.length) ? mine : null;
    }

    /** Say how far the author's retired keys go, by what is held here, wherever nobody has: a
     *  node with nothing of theirs takes it then, and nothing they sign later. */
    async function sayEnds() {
      const mine = await names.mine(), ends = [];
      if (!mine?.retired.length || mine.held) return;
      for (const h of await store.heads(null, mine.id)) {
        if (!mine.retired.includes(h.ref)) continue;
        const { ref, context } = h, top = await store.topAt(h, h.end);
        if (top && !(await names.admit(mine.id, ref, null, context, fromHex(top)))) {
          ends.push({ ref, context: toHex(context), top });
        }
      }
      if (ends.length) await names.ends(ends);
    }

    /** Copy what `peer` has of the trees that wait for an answer, and their bodies. */
    async function copy(peer, mine) {
      const all = await store.list(peer, null).catch(() => []);
      const rows = all.filter((r) => equal(r.author, mine.id));
      for (const own of grouped(rows, (r) => r.context)) {
        const { context } = own[0], refs = own.map((r) => r.ref);
        const here = (await store.heads(context, mine.id)).map((h) => h.ref);
        const took = !here.includes(mine.ref) && mine.after.some((r) => refs.includes(r));
        if (!took && !(mine.held && refs.includes(mine.ref))) continue;
        const from = copyOf(toHex(peer));
        const threads = own.filter((r) => r.thread).map((r) => r.thread);
        await from.sync([peer], context, "own", { threads });
        for (const h of await from.heads(context, mine.id)) {
          const posts = (await from.signedPosts(h)).posts.filter((p) => p.blen);
          if (posts.length) await blobs.fetch([peer], context, posts.map((p) => p.bodyHash));
        }
      }
    }

    /** The histories the copies of one tree, `trees`, have, the longest first: { from, h, more,
     *  here, peers: [{ peer, same }] }, with who has it, `same` where they go as far; and `more`,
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
        const version = out[i] ?? { from, h, more: [], here: false, peers: [] };
        if (i < 0) out.push(version);
        else if (tops[i]) version.more.push(...(await from.signedPosts(h)).posts);
        if (peer) version.peers.push({ peer, same: h.end === version.h.end });
        else version.here = true;
      }
      return out;
    }

    /** What waits for an answer, in `within` or with null in any context: { context, trees:
     *  [{ tree, versions }] }, the trees whose place this node's key took and has yet to start
     *  over from; and while held, this key's own, which the author says is all there. */
    async function questions(mine, within = null) {
      await load();
      const all = [], out = [];
      for (const [peer, from] of [[null, store], ...copies]) {
        for (const h of await from.heads(within, mine.id)) all.push({ peer, from, h });
      }
      for (const here of grouped(all, (t) => t.h.context)) {
        const started = here.some((t) => t.from === store && t.h.ref === mine.ref);
        if (started && !mine.held) continue;
        const refs = [mine.ref, ...mine.after].filter((r) => here.some((t) => t.h.ref === r));
        const [stand] = await names.standing([[mine.id, refs]]), trees = [];
        for (const tree of stand.filter((ref) => mine.held || ref !== mine.ref)) {
          trees.push({ tree, versions: await versions(here.filter((t) => t.h.ref === tree)) });
        }
        if (trees.length) out.push({ context: here[0].h.context, trees });
      }
      return out;
    }

    /** Start over from `all`, questions, where the author has answered: with the posts they kept,
     *  and none they were not shown. Answers the contexts, and the questions that still wait. */
    async function settle(mine, all) {
      const started = [], waiting = [];
      for (const q of all) {
        const { context, trees } = q;
        const kept = mine.held ? null : await names.kept(toHex(context));
        if (!kept || !trees.every((t) => kept.trees.includes(t.tree))) {
          waiting.push(q);
          continue;
        }
        const ids = new Set(kept.ids), posts = [];
        for (const { from, h, more } of trees.flatMap((t) => t.versions)) {
          const signed = await from.signedPosts(h, more);
          for (const p of signed.posts) if (ids.delete(p.id)) posts.push(p);
        }
        for (const p of posts) await blobs.pin(context, p.bodyHash);
        await store.startOver(context, mine, posts);
        started.push(context);
      }
      return { started, waiting };
    }

    /** A version as its author is shown it: each post with when it was signed and what it says. */
    async function shown(context, { from, h, more, here, peers }) {
      const { posts, whole } = await from.signedPosts(h, more), out = [];
      for (const p of posts) {
        const body = p.blen ? await blobs.get(context, p.bodyHash) : EMPTY;
        const text = describe(p, body);
        if (text !== undefined) out.push({ id: p.id, time: p.time, text });
      }
      return { here, peers, whole, posts: out };
    }

    let copying = 0;                            // how many reviews are copying from peers
    /** Delete the copies, as nothing waits for an answer. Where another review is copying, it
     *  does that once it has looked at what came. */
    async function done() {
      await load();
      if (copying) return;
      for (const k of copies.size ? await fs.list("old.") : []) await fs.delete(k);
      copies.clear();
    }

    let told = false;                            // whether anything waited, when last said
    async function review(peers = [], linked = peers) {
      const mine = await asked();
      await sayEnds().catch(() => {});            // said again with the next peer
      if (!mine) {
        await done();
        return [];
      }
      await load();
      copying++;
      for (const peer of mine.held ? linked : peers) await copy(peer, mine).catch(() => {});
      copying--;
      const { started, waiting } = await settle(mine, await questions(mine)), found = [];
      for (const { context, trees } of waiting) {
        for (const { tree, versions: all } of trees) {
          const versions = await Promise.all(all.map((v) => shown(context, v)));
          found.push({ context: toHex(context), tree, versions });
        }
      }
      if (told || found.length) await names.found(found);
      told = found.length > 0;
      if (!mine.held && !told) await done();
      return started;
    }

    /** Fail where an answer is due before this node's key may sign in `context`, or with null
     *  in a new one. */
    async function ready(context) {
      const mine = await asked();
      if (!mine) return;
      if (mine.held) throw new Error(mine.why);
      const { waiting } = await settle(mine, context ? await questions(mine, context) : []);
      if (waiting.length) throw new Error(mine.why);
    }

    async function keepBodies(context, items) {
      for (const { body } of items) {
        if (body?.length) await blobs.keep(context, await sha256([body]), body, true);
      }
    }

    return { ...store, review,
      async publish(context, items, again) {
        await ready(context);
        await keepBodies(context, items);
        return await store.publish(context, items, again);
      },
      async create(first, more = []) {
        await ready(null);
        const made = await store.create(first, more);
        await keepBodies(made.context, [first, ...more]);
        return made;
      } };
  }

  return { open };
})();
