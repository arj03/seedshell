// Persona's part in each app that keeps threadstore trees (docs/PERSONA.md). Persona says which
// keys are retired and how far their logs had come, and this goes by it, as only the app has the
// logs. Threadstore knows nothing of it:
//
//   - of a retired key's log, `posts` gives those up to where it counts, and none of one that the
//     retire does not name;
//   - a log that was here and does not count goes to a store on the side for KEEP, and comes back
//     if it counts again, as the retire may have been a thief's. One taken since is let go;
//   - it tells persona how far the logs of the user's devices go here, which is what a retire
//     says, and what a retired one posted, for the user to cut that or to count more of it. So it
//     does of this node's own where the browser lost what it kept.
//
//   const store = Restore.open({ ...Threadstore.open's, names, blobs, describe });
//     names      threadstore's but `standing`, and { ends(groups), mine(), logs(all), found(all),
//                page(top, posts, last) }.
//                ends() says, for each [author, context, refs], by ref where the key's logs end:
//                null for one in use, else [{ log, count, top }]; and nothing for one that is not
//                the author's. mine() is who this node signs as, or null: { id, ref, held, why,
//                asked }. `held` is whether it may sign nothing yet, as it may have lost posts, and
//                `why` says so; `asked` are the refs whose posts the author is shown. logs() hears
//                how far the author's logs go here, { ref, log, count, top } each, and found() the
//                versions there are of those asked of, { ref, log, top, end, peers } each. It answers
//                how many posts it has of each, the last ones, or -1 for all, as page() does, which
//                gives it those before
//     blobs      where the bodies are, and where those of what it writes are kept, for good
//     describe   (post, body) → what a post says, in a few words; null for one whose body is
//                not here, and undefined for one the author is not to be shown
//   store.review(peers, linked)  do all that, with what `peers` have, or while held all those
//                            `linked`, as one may not have let this node read at first: the
//                            contexts where another version of a log counts now
//   store.aside(context)     the posts here of logs that do not count, and may again: those on
//                            the side, and those about to go there or not yet known to count
// and the rest is threadstore's, but nothing is written while held.

const Restore = (() => {
  "use strict";

  /** How long a log is kept on the side, in ms; how many of its posts persona is told at once; and
   *  for how long at a time, as a guest has only so long to answer. */
  const KEEP = 30 * 24 * 3600 * 1000, PAGE = 100, TELLS = 1000;

  /** How many updates of a log count, whose key's logs end where `ends` says: Infinity for all
   *  there will be, or null where its key is retired and the retire does not name it. `log` is
   *  { start, end, topAt(n) }. One held from past its first update is known by its top where
   *  it counts to, and where that is not held either nobody can tell yet: undefined. */
  async function countOf(ends, { start, end, topAt }) {
    if (!ends) return Infinity;
    if (start > 1) {
      for (const { count, top } of ends) {
        if (count >= start && count <= end && (await topAt(count)) === top) return count;
      }
      return undefined;
    }
    const log = await topAt(1), at = ends.find((l) => l.log === log);
    if (!at) return null;
    if (end < at.count) return Infinity;
    return (await topAt(at.count)) === at.top ? at.count : null;
  }

  function open(options) {
    const { names, blobs, describe, mayRead = () => true } = options;
    const ends = new Map();                      // author and ref -> where its logs end
    const refused = new Map();                   // the top of one that does not count -> its ends
    const tried = new Set();                     // the tags of logs of others taken to look at
    const has = new Map();                       // context and ref -> peer hex -> how far it has it
    const looked = new Set();                    // what of those was taken, by how far they went

    async function standing(groups) {
      const all = await names.ends(groups);
      return groups.map(([author, , refs], i) => refs.filter((ref) => {
        ends.set(toHex(author) + ref, all[i][ref]);
        return all[i][ref] !== undefined;
      }));
    }
    const endsOf = (h) => ends.get(toHex(h.author) + h.ref);
    const nameOf = ({ author, ref, context }) => [author, context].map(toHex).join() + ref;
    const treeIn = async (from, { context, author, ref }) =>
      (await from.heads(context, author)).find((h) => h.ref === ref);

    /** Whether to take a root: any of a key in use. Of a retired one, a log that is not here,
     * which `settle` looks at then, or that is behind where it counts to; and all there is of
     * this author's own, who may count more of it. */
    async function admit(author, ref, peer, context, top) {
      const live = await names.admit(author, ref, peer), of = { context, author, ref };
      if (live !== false || refused.get(toHex(top)) === JSON.stringify(endsOf(of))) return live;
      const h = await treeIn(store, of);
      if (equal(author, (await names.mine())?.id ?? EMPTY)) return true;
      if (!h) tried.add(nameOf(of));
      return !h || (h.start < 2 && (await countIn(store, h)) === Infinity);
    }

    // Each store here is a peer of the other, and may read all of it.
    const storeAt = (at, admits, more = {}) => Threadstore.open({ ...options, ...more, at,
      names: { ...names, standing, admit: admits,
        fetch: async (ids, peer) => (peer.onFrame ? null : await names.fetch?.(ids, peer)) },
      mayRead: (peer, context) => peer === null || mayRead(peer, context),
      send: async (to, frame, reply) => (to.onFrame
        ? concat([u8(1), await to.onFrame(null, frame)]) : await options.send(to, frame, reply)) });
    const store = storeAt("", admit);
    const wants = new Set();                     // author and ref of the trees the side takes
    const side = storeAt("side.", async (author, ref) => wants.has(toHex(author) + ref),
      { accepts: (author) => [...wants].some((k) => k.startsWith(toHex(author))) });
    /** Take the log `h` of `from` to the side. Answers whether `from` answered. */
    async function toSide(from, h) {
      const k = toHex(h.author) + h.ref;
      await fs.put(`since.${h.tag}`, toJson(Date.now()));
      wants.add(k);
      const { answered } = await side.sync([from], h.context, "all");
      wants.delete(k);
      return answered.length > 0;
    }

    /** What a retire names the log `h` of `from` by: the hash of its first update, which says
     * which log it is only to who has it. */
    const logOf = (from, h) => from.topAt(h, 1);

    /** How many updates of the log `h` of `from` count (`countOf`). */
    const countIn = (from, h) =>
      countOf(endsOf(h), { start: h.start, end: h.end, topAt: (n) => from.topAt(h, n) });

    const alone = oneByOne();                    // as each may move what another reads
    const siding = oneByOne();                   // and what peers have goes to the side in turn

    // One of which nobody can tell yet is left out, as it may be a thief's.
    const posts = (author, context = EMPTY, threads = null) => alone(async () => {
      const all = await store.posts(author, context, threads), counted = new Map();
      for (const h of await store.heads(context, author)) {
        const n = await countIn(store, h);
        if (n >= h.end) continue;
        const of = n ? (await store.signedPosts(h)).posts.filter((p) => p.count <= n) : [];
        counted.set(toHex(h.author) + h.ref, new Set(of.map((p) => p.id)));
      }
      return all.filter((p) => counted.get(toHex(p.author) + p.ref)?.has(toHex(p.id)) ?? true);
    });

    /** Put on the side the logs here in `context`, or with null in any, that do not count, and
     * one that is behind where a peer's did not fit on it, as the `faults` of a sync say. Take
     * back those that count again. Answers the contexts of those. */
    async function settle(context = null, faults = []) {
      const changed = [], moved = new Set();
      for (const h of await store.heads(context)) {
        const n = await countIn(store, h), behind = endsOf(h) && n === Infinity;
        const odd = behind && faults.some((f) => f.author && equal(f.author, h.author));
        const look = tried.delete(nameOf(h));
        if (n !== null && !odd) continue;
        if (n === null) refused.set(toHex(h.top), JSON.stringify(endsOf(h)));
        if (!look) await toSide(store, h);
        if (look || (await treeIn(side, h))) await store.drop(h);
        moved.add(h.tag);
        changed.push(h.context);
      }
      for (const h of await side.heads(context)) {
        if (moved.has(h.tag)) continue;
        const here = await treeIn(store, h), since = `since.${h.tag}`;
        if (endsOf(h) && (here || (await countIn(side, h)) === null)) {
          if (Date.now() - fromJson(await fs.get(since)) < KEEP) continue;
        } else {
          if (here) await store.drop(here);
          await store.sync([side], h.context, "all");
          changed.push(h.context);
        }
        await side.drop(h);
        await fs.delete(since);
      }
      return changed;
    }

    /** Take what `peer` has of the log `here` to the side, if it is another version than that.
     * Answers whether the peer answered. */
    async function compare(peer, here) {
      if (!(await toSide(peer, here))) return false;
      const h = await treeIn(side, here), same = h && h.end <= here.end;
      if (same && (await store.topAt(here, h.end)) === toHex(h.top)) await side.drop(h);
      return true;
    }

    /** Page back from `peer` the logs here of retired keys, in `context` or with null in any,
     * as only a log held from its start tells of every post whether it counts. Answers whether
     * any came. */
    async function toStart(peer, context) {
      let came = 0;
      for (const h of await store.heads(context)) {
        while (endsOf(h) && h.start) {
          const n = await store.older(peer, h.context, [h], 4096);
          if (!n) break;
          came += n;
        }
      }
      return came > 0;
    }

    /** Take what `peer` has of this author's logs, in any context, with the bodies, and of a
     * retired device's to the side where it is another version than the one here. */
    async function take(peer, me) {
      for (const { context, author, ref, thread, end } of await store.list(peer, null)) {
        const k = `${toHex(context)}.${ref}`, asked = me.asked.includes(ref);
        const look = [k, toHex(peer), end, asked].join(".");
        if (thread || !equal(author, me.id) || looked.has(look)) continue;
        has.set(k, (has.get(k) ?? new Map()).set(toHex(peer), end));
        const { answered } = await store.sync([peer], context, "own");
        if (!answered.length) continue;
        const here = await treeIn(store, { context, author, ref });
        if (!here) continue;
        const of = (await store.signedPosts(here)).posts.filter((p) => p.blen);
        await blobs.fetch([peer], context, of.map((p) => p.bodyHash));
        if (endsOf(here) && asked && !(await siding(() => compare(peer, here)))) continue;
        looked.add(look);
      }
      await toStart(peer, null);
    }

    /** The post `p` of the log `h` of `from` as its author is shown it: when it was signed, what it
     *  says, the updates up to it, and the log's top before those of its own. */
    async function shown(from, h, p) {
      const text = describe(p, p.blen ? await blobs.get(h.context, p.bodyHash) : EMPTY);
      return { time: p.time, text, count: p.count,
        before: p.exact ? await from.topAt(h, p.count - 1) : null };
    }

    /** Tell persona how far the author's logs go here, and what those asked of posted: the last
     *  first, a page at a time, and the next time on from there. */
    async function tell() {
      const me = await names.mine();
      if (!me) return;
      const logs = [], found = [];
      for (const from of [store, side]) {
        for (const h of await from.heads(null, me.id)) {
          if (!h.end || h.start > 1) continue;
          const { ref, end } = h, log = await logOf(from, h), top = toHex(h.top);
          if (from === store) logs.push({ ref, log, count: end, top });
          if (!me.asked.includes(ref)) continue;
          const had = from === store ? [...(has.get(`${toHex(h.context)}.${ref}`) ?? [])] : [];
          const peers = had.map(([peer, to]) => ({ peer, same: to >= end }));
          found.push([from, h, { ref, log, top, end, peers }]);
        }
      }
      await names.logs(logs);
      const told = await names.found(found.map(([, , f]) => f)), until = Date.now() + TELLS;
      for (const [i, [from, h, { top }]] of found.entries()) {
        if (told[i] < 0) continue;
        const { posts: all } = await from.signedPosts(h);
        for (let n = told[i]; n >= 0 && Date.now() < until;) {
          const start = Math.max(0, all.length - n - PAGE), page = all.slice(start, all.length - n);
          n = await names.page(top, await Promise.all(page.map((p) => shown(from, h, p))), !start);
        }
      }
    }

    async function review(peers = [], linked = peers) {
      const me = await names.mine(), from = me?.held ? linked : peers;
      if (me) await eachPeer(from, (peer) => take(peer, me).catch(() => {}));
      const changed = await alone(() => settle());
      for (const context of changed) await store.sync(peers, context, "all");
      await alone(tell);
      return changed;
    }
    /** Threadstore's, but of a log in the place of which there is another, and persona hears
     * where that took something of this author's. */
    async function sync(peers, context = EMPTY, ...rest) {
      const got = await store.sync(peers, context, ...rest);
      for (const peer of peers) {
        // With its start here, a log may go on to where it counts to.
        if (!(await toStart(peer, context))) continue;
        got.changed.push(...(await store.sync([peer], context, ...rest)).changed);
      }
      const look = got.faults.length || tried.size;
      if (look && (await alone(() => settle(context, got.faults))).length) {
        got.changed.push(...(await store.sync(peers, context, "all")).changed);
      }
      const me = got.changed.length && (await names.mine());
      if (me && got.changed.some((c) => equal(c.author, me.id))) await alone(tell);
      return got;
    }

    /** Fail while this node's key may sign nothing. */
    async function ready() {
      const me = await names.mine();
      if (me?.held) throw new Error(me.why);
    }

    async function keepBodies(context, items) {
      for (const { body } of items) {
        if (body?.length) await blobs.keep(context, await sha256([body]), body, true);
      }
    }

    const aside = (context) => alone(async () => {
      const out = await side.posts(null, context), of = new Set();
      for (const h of await store.heads(context)) {
        if ((await countIn(store, h)) == null) of.add(toHex(h.author) + h.ref);
      }
      const here = of.size ? await store.posts(null, context) : [];
      return [...out, ...here.filter((p) => of.has(toHex(p.author) + p.ref))];
    });

    return { ...store, posts, aside, review, sync,
      async publish(context, items) {
        await ready();
        await keepBodies(context, items);
        return await store.publish(context, items);
      },
      async create(first, more = []) {
        await ready();
        const made = await store.create(first, more);
        await keepBodies(made.context, [first, ...more]);
        return made;
      } };
  }

  return { open, countOf };
})();
