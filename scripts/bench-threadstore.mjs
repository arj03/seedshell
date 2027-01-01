// Threadstore's costs, measured: how the work of publishing, serving and taking grows with a
// lane's length and with the number of authors a holder keeps or a thread has. Run it by hand
// before and after a change to assembly/threadstore/threadstore.js, and compare:
//
//   node scripts/bench-threadstore.mjs          lanes of 1,024 to 16,384 posts, 10 to 160 authors
//   node scripts/bench-threadstore.mjs --long   and a lane of 65,536 posts, 11 MiB stored
//
// The first takes about 4 s, the second 7 s.
//
// The unit is the host call: each hash is one (crypto/sha256), and so is each fs read or
// write. The counts are the same on every run and every machine; the times are this one's.
// `holder` is the node that publishes or serves, `reader` the one that takes. A lane is built
// to a power of two less two, so that its next posts end where a log's subtrees do. A new reader
// takes a lane too long for an answer of 1 MiB from its end, a page at a time. The goal posts in
// assembly/threadstore/test/threadstore.test.mjs hold a few of these at one size; this shows
// how they grow. The nodes are test/guest-harness.mjs's: the drivers over seedkernel's own fs
// and identity handlers, in one process.
import { network, node } from "../test/guest-harness.mjs";

const long = process.argv.includes("--long");
const CTX = new Uint8Array(0);
const said = (i) => new TextEncoder().encode("post " + i);
const clean = (r) => {
  if (r.faults.length) throw new Error(r.faults.map((f) => f.why).join("; "));
  return r;
};
const num = (n) => (n === null ? "-" : n.toLocaleString("en-US"));
/** A line of the table: a case and its columns. */
const WIDTHS = [10, 10, 7, 12, 8];
const line = (name, ...cols) =>
  console.log(name.padEnd(44) + cols.map((c, i) => c.padStart(WIDTHS[i])).join(""));

line("case", "holder", "reader", "trips", "received", "ms");

/** Run `fn` and print what it cost `holder` and `reader` (either may be null) over `net`. */
async function row(name, net, holder, reader, fn) {
  const h = holder?.calls(), r = reader?.calls(), { frames, received } = net.stats;
  const t = performance.now();
  await fn();
  const ms = performance.now() - t;
  const cost = (n, before) => num(n ? n.calls() - before : null);
  line("  " + name, cost(holder, h), cost(reader, r), num(net.stats.frames - frames),
    num(net.stats.received - received), ms.toFixed(0));
}

// ---- one author's lane, as it grows -----------------------------------------------------------

for (const N of long ? [1024, 4096, 16384, 65536] : [1024, 4096, 16384]) {
  const net = network(), author = node(net, { name: "author" });
  const A = (await author.store.names.self()).id;
  const posts = (i, n) => Array.from({ length: n }, (_, k) => ({ thread: T, body: said(i + k) }));
  const publish = (i, n = 1) => author.store.publish(CTX, posts(i, n));
  const T = (await author.store.publish(CTX, [{ thread: null, body: said(0) }])).posts[0].thread;
  for (let i = 1; i < N - 2; i += 5000) await publish(i, Math.min(5000, N - 2 - i));
  const reader = node(net, { name: "reader" }), whole = node(net, { name: "whole" });
  const read = (n, tail = 0) => n.store.sync([author.key], CTX, [T], { tail }).then(clean);
  const back = async () => {
    const got = await reader.store.older(author.key, CTX, [{ author: A, thread: T }], 20);
    if (got !== 20) throw new Error(`older: ${got}, not 20`);
  };
  console.log(`a lane of ${num(N - 2)} posts`);
  await row("reader takes the newest 20", net, author, reader, () => read(reader, 20));
  await row(`author publishes one, to ${num(N - 1)}`, net, author, null, () => publish(N - 2));
  await row("reader takes it", net, author, reader, () => read(reader));
  await row("reader pages back 20", net, author, reader, back);
  await row(`author publishes one, to ${num(N)}`, net, author, null, () => publish(N - 1));
  await row("reader takes it", net, author, reader, () => read(reader));
  await row("reader pages back 20", net, author, reader, back);
  await row("a new reader takes it whole", net, author, whole, () => read(whole));
}

// ---- a holder of many authors -----------------------------------------------------------------

for (const M of [10, 40, 160]) {
  const net = network(), hub = node(net, { name: "hub" }), writers = [];
  const fresh = Array.from({ length: 20 }, (_, k) => ({ thread: null, body: said(k) }));
  let T = null;
  for (let i = 0; i < M; i++) {
    const writer = node(net, { name: "writer " + i });
    const { posts } = await writer.store.publish(CTX, [{ thread: T, body: said(i) }, ...fresh]);
    T ??= posts[0].thread;
    clean(await hub.store.sync([writer.key], CTX, "all"));
    writers.push(writer);
  }
  const reader = node(net, { name: "reader" }), [first] = writers;
  const read = () => reader.store.sync([hub.key], CTX, [T]).then(clean);
  console.log(`${M} authors in one thread, each with 20 threads of their own, at a hub`);
  await row("reader takes the thread", net, hub, reader, read);
  await row("reader asks again, nothing new", net, hub, reader, read);
  await first.store.publish(CTX, [{ thread: T, body: said(M) }]);
  const update = () => hub.store.sync([first.key], CTX, "all").then(clean);
  await row("the hub takes one new post", net, first, hub, update);
  await row("reader takes it", net, hub, reader, read);
}

// ---- a long thread of many authors ------------------------------------------------------------

for (const M of [10, 40, 160]) {
  const net = network(), hub = node(net, { name: "hub" }), reader = node(net, { name: "reader" });
  let T = null;
  for (let i = 0; i < M; i++) {
    const writer = node(net, { name: "writer " + i });
    const posts = Array.from({ length: 60 }, (_, k) =>
      ({ thread: T ?? (k ? "previous" : null), body: said(k) }));
    T = (await writer.store.publish(CTX, posts)).posts[0].thread;
    clean(await hub.store.sync([writer.key], CTX, "all"));
  }
  console.log(`${M} authors in one thread, each with 60 posts there, at a hub`);
  await row("reader takes the newest 20 of each", net, hub, reader,
    () => reader.store.sync([hub.key], CTX, [T], { tail: 20 }).then(clean));
  const lanes = await reader.store.lanes(CTX);
  await row("reader pages back 20 of each", net, hub, reader, async () => {
    const got = await reader.store.older(hub.key, CTX, lanes, 20);
    if (got !== 20 * M) throw new Error(`older: ${got}, not ${20 * M}`);
  });
}
