// Who tells whom that there is something new (docs/SOCIAL.md, Passing news on): whoever takes
// something new tells the linked members who were not told yet, and says who was.
//
//   const news = News.open({ send, members })
//     send(peer, { context, threads, told })   `threads` have news, or with none the context has,
//                                 and `told` are the starts of the keys of those who were told
//     members(context, also)      the keys of the linked members there, and of `also`

const News = (() => {
  const startOf = (key) => key.slice(0, 8);
  const about = ({ context, threads }) => [context, ...threads].map(toHex).join();
  const TURN_MS = 250;                  // longer than a message takes

  function open({ send, members }) {
    const from = new Map();             // what came from each peer, while that is linked
    const isGone = (n) => !context.linked.includes(toHex(n.peer));
    let waiting = false;

    /** Tell the linked members who were not told, and say who was. */
    async function tell(context, threads, told = [], also = []) {
      const knows = new Set(told.map(toHex));
      const peers = (await members(context, also)).filter((p) => !knows.has(toHex(startOf(p))));
      const all = [...told, ...[fromHex(HOST.identity), ...peers].map(startOf)];
      await Promise.all(peers.map((p) => send(p, { context, threads, told: all }).catch(() => {})));
    }
    /** Something new came from `peer`, by the news it sent if that is given. */
    function took(peer, context, { threads = [], told = [] } = {}) {
      const n = { peer, context, threads, told: [...told, startOf(peer)] };
      from.set(toHex(peer) + about(n), n);
    }
    /** There is no more to do with `peer`, so what came from it is here with its texts: pass it
     *  on. Whom a peer that is gone told may not have read it, so it is told again, after a random
     *  wait, as others have it too and one is enough. */
    async function pass(peer) {
      for (const n of from.values()) {
        if (n.passed || isGone(n) || !equal(n.peer, peer)) continue;
        n.passed = true;
        await tell(n.context, n.threads, n.told);
      }
      if (waiting || ![...from.values()].some(isGone)) return;
      waiting = true;
      await host.call("timer/arm", u32(Math.random() * context.linked.length * TURN_MS));
    }
    /** `peer` told the same as another did: whom it told are not told again from here. */
    function heard(peer, news) {
      for (const n of from.values()) {
        if (!equal(n.peer, peer) && about(n) === about(news)) n.spared = news.told;
      }
    }
    /** The wait is over. */
    async function wake() {
      waiting = false;
      for (const [key, n] of from) {
        if (!isGone(n)) continue;
        from.delete(key);
        await tell(n.context, n.threads, n.spared);
      }
    }
    return { tell, took, pass, heard, wake };
  }
  return { open };
})();
