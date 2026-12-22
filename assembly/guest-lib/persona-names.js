// Who signs, for the apps here that keep threadstore lanes (circles, forum): the persona app
// on this node, asked through its service in JSON, keys and ids in hex (docs/PERSONA.md, The
// service other apps use). Threadstore asks it who signs (docs/THREADSTORE.md, Keys and trees),
// naming a key by `ref`, 16 hex digits. `admit` says whether to take something new that a key
// signed, for refusing what a retired one signs once it is.
// The apps ask the rest too. app.json lists it after base.js, and requires the service, so
// it is there whenever the app is.

function personaNames(service = "persona") {
  const app = APP.protocols[0];
  const ask = async (request) => fromJson(await host.call(service, toJson(request)));
  /** Ask `op` of the key `ref` of `id`'s. One not known here, null, is asked of the peer
   *  `from` first. */
  async function known(op, id, ref, from, more = {}) {
    const of = { id: toHex(id), ref, ...more }, k = await ask({ op, ...of });
    if (k !== null || !from) return k;
    await ask({ op: "fetch", id: of.id, peer: toHex(from) });
    return await ask({ op, ...of });
  }
  const names = {
    async self() {
      const me = await ask({ op: "self" });
      if (!me) throw new Error("names: this node's key is no persona's current key");
      return me;
    },
    /** The key `ref` names of `id`'s (null: one in use), { ref, key }, or null. */
    keyOf: (id, ref = null, from = null) => known("keyOf", id, ref, from),
    /** Whether to take something new the key `ref` of `id`'s signed, a tree's root in `context`
     *  where its log's `top` is given: true, false, or null where the key is not known. */
    admit: (id, ref, from = null, context = null, top = null) =>
      known("admit", id, ref, from, { context, top }),
    /** Of each `[id, refs]`, the refs that are the id's still and whose place no other of them
     *  took. */
    async standing(groups) {
      const all = groups.map(([id, refs]) => [toHex(id), refs]);
      return all.length ? await ask({ op: "standing", groups: all }) : [];
    },
    /** What this node answers for in this app, what its user answered, what waits for that, and
     *  how far retired keys of theirs go (threadstore/restore.js). */
    mine: () => ask({ op: "mine" }),
    kept: (context) => ask({ op: "kept", key: `${app}.${context}` }),
    found: (questions) => ask({ op: "found", app, questions }),
    ends: (list) => ask({ op: "ends", list }),
    async idOf(peer, fetch = true) {
      let id = await ask({ op: "idOf", peer: toHex(peer) });
      if (!id && fetch) {
        await ask({ op: "fetch", peer: toHex(peer) });
        id = await ask({ op: "idOf", peer: toHex(peer) });
      }
      return id ? fromHex(id) : null;
    },
    /** Every key `id` has had, { ref, key, current }. */
    async keys(id) { return await ask({ op: "keys", id: toHex(id) }); },
    async version() { return await ask({ op: "version" }); },
    /** The profiles of the personas `ids` (hex), for a view to draw them by. */
    async profiles(ids) { return await ask({ op: "profiles", ids }); },
  };
  return names;
}
