// Who tells whom that there is something new (docs/SOCIAL.md, Passing news on): whoever takes
// something new tells the linked members who were not told yet, and says who was.
//
//   const news = News.open({ send, members })
//     send(peer, { context, threads, told })   `threads` have news, or with none the context has,
//                                 and `told` are the starts of the keys of those who were told
//     members(context, also)      the keys of the linked members there, and of `also`

const News = (() => {
  const startOf = (key) => key.slice(0, 8);

  function open({ send, members }) {
    const from = new Map();             // what came from each peer, while that is linked

    /** Tell the linked members who were not told, and say who was. */
    async function tell(context, threads, told = [], also = []) {
      const knows = new Set(told.map(toHex));
      const peers = (await members(context, also)).filter((p) => !knows.has(toHex(startOf(p))));
      const all = [...told, ...[fromHex(HOST.identity), ...peers].map(startOf)];
      await Promise.all(peers.map((p) => send(p, { context, threads, told: all }).catch(() => {})));
    }
    /** Something new came from `peer`, by the news it sent if that is given. */
    function took(peer, context, { threads = [], told = [] } = {}) {
      const key = [peer, context, ...threads].map(toHex).join();
      from.set(key, { peer, context, threads, told: [...told, startOf(peer)] });
    }
    /** There is no more to do with `peer`, so what came from it is here with its texts: pass it
     *  on. And whom a peer that is gone told may not have read it from that: tell all. */
    async function pass(peer) {
      const gone = new Map();             // by context, what came from those gone
      for (const [key, n] of [...from]) {
        if (!context.linked.includes(toHex(n.peer))) {
          from.delete(key);
          const h = toHex(n.context);
          gone.set(h, [...(gone.get(h) ?? []), n]);
        } else if (!n.passed && equal(n.peer, peer)) {
          n.passed = true;
          await tell(n.context, n.threads, n.told);
        }
      }
      for (const of of gone.values()) {
        const named = new Map(of.flatMap((n) => n.threads).map((t) => [toHex(t), t]));
        // Where one names none, it is the context that has news.
        const threads = of.every((n) => n.threads.length) ? [...named.values()] : [];
        await tell(of[0].context, threads);
      }
    }
    return { tell, took, pass };
  }
  return { open };
})();
