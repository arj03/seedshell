# Threadstore: threads stored and synced as lanes, under one signature a tree

Threadstore stores and syncs threads of signed posts between peers. Each author's posts in a
thread are a **lane**, and all of an author's lanes in a context are one **tree**, signed with
a single signature. A reader takes from any peer only what proves to be the author's. A post
names its body by hash and length; the body is not kept here.

## The model

What people read is **threads**. What can be signed is **one author's own posts**. There is
one structure, a **log**, used twice.

- A **log** is items numbered from 0, the leaves of an append-only Merkle tree shaped as in
  Certificate Transparency (RFC 6962), so the count alone fixes where every item sits.
- A log's **peaks** are the tops of the full subtrees its items make, one for each 1 bit of
  the count: 13 items are subtrees of 8, 4 and 1. The peaks folded together are its **top**.
- A copy of a log is **the items from some number, `start`, to the last it has, and the peaks
  of those before.** That is enough to check them, to add the next item and to serve any run.
- A **piece** is a run of items with the peaks before it and the tops of the subtrees after
  it, up to some count: whatever run it is, it checks against that count's top alone.
- A **lane** is a log of posts: one author's, in one thread. A thread is the lanes with its
  id, and is never stored or signed as one thing.
- A **tree** is one author's, under one key, in one context: a log of **updates**, each saying
  "thread T's lane now has this count and top", and a lane for each thread in it.
- The key signs **one root** a tree: the count and top of its log. An ML-DSA-65 signature is
  3.3 KB, and this one covers every lane.

A lane is held **as of one update**, which the log held proves: the update itself, where the
copy of the log holds it, or else its **path**, the hashes from it to the peak before the copy's
start that holds it. Those peaks never change, so neither does a path, and a reader that holds
the update needs none. The log only grows, so an old update stays provable under every later
root.

```
   tree's log:     u0   u1   u2   u3   u4       one signed root: count 5, top
                   T:1  U:1  T:2  V:1  U:3

   lane T:         2 posts, proved by u2
   lane U:         3 posts, proved by u4
```

**What is missing shows:** the posts before a lane's start, and a thread the log speaks of
that is not held. **There is no direct jump** to an old post: a reader pages back to it. An
update has no time, so threads are in order of age within one tree's log, and only there.

## Keys and trees

Where keys come from, and how and why they change, is not threadstore's. A root names its key
with `ref`, 4 bytes that mean nothing here, and threadstore asks the application's `names`:

- `self()`: this node's author, and the `ref` and public key it signs with; `held`, why it may
  not sign yet, if it may not; `leftOut`, the ids in hex of the posts under an earlier key
  that the author does not take as theirs; and `use`, while `held`, the peer, in hex, whose
  copy they chose where there is more than one history;
- `compared({ context, peer, theirs, mine, other, at, posts, whole })`: told, while `held`, how
  many updates a peer has of this author's trees, how many are here, whether the peer has an
  `other` history, not the same one further on or behind, and when the newest post here was;
  and of the trees of earlier keys, the `posts` here, `{ id, time }` in the order they were
  signed, and whether they are all those have;
- `keyOf(author, ref, peer)`: that public key, or none, with the peer that sent the root, in
  case it has to be asked;
- `admit(author, ref, peer)`: whether the author signs with the key `ref` now, to refuse a
  retired key's new roots, with the peer that sent the root if the author's keys have to be
  asked of it;
- `after(author, a, b)`: whether key `a` took the place of key `b`. An author with several
  devices has a key for each at once, and a new key takes the place of its own device's alone;
- `listed(trees)`: those of `trees`, each `{ author, ref }`, whose key is still one of its
  author's. One that a thief had put there, and that the author's next key left out, is not:
  its trees count no more.

**A new key starts over.** Its tree in a context begins with every post the author takes as
theirs from the keys whose place it took, signed again, and from then on no tree of those counts
there. The posts go in as they are: a post's id has the author in it and not the key, so
replies, edits and bodies still go by it. A reader that takes the new tree reads, takes and
serves the earlier ones no more; what it kept of them stays on disk, and counts again if the
new key turns out never to have been the author's. The trees of the author's other devices go
on beside it.
It costs a reader the author's posts in that context once more, 141 bytes each, without their
bodies.

**The author may leave posts out then,** those a thief signed, and they go for everyone who
takes the new tree, one who had them too. Only a new key can do this, and only once: the first
root of its tree says that it starts over, and every later one must say the same.

**It waits until the old posts are all here,** each log and lane to its end, as the author's
device gets them back from its peers: one it did not have would go for everyone. Where some
are missing, the author writes in a new tree beside the old ones, which those who have them
keep. But where they left a post out it starts over with what is here, so the application
should say when some are missing (`compared`).

**A retired key makes no new state.** The driver asks `names.admit(author, root.ref, peer)`
before taking a new root: once a reader knows that another key took a key's place, it refuses a
new root of the old one, also in a context the new key has not started over in. So **a stolen
old key can add nothing**. The author's own devices may get such a tree back: the key that took
the old one's place takes all of it, to start over with, and any other device takes it only
where it holds none of it, so that nothing is added to what it has.

**A restored author is held first.** It has only what the peers it meets have, and the first
may be behind: started over there, or written on from there, the later posts would be lost. So
while `self()` says `held`, nothing is signed, and what is synced is compared with each peer's
`LIST`. The next sync once it is not held starts over.

**Where two histories were signed under one key, the author chooses.** A held node whose
`self()` names a peer to `use` asks that peer for this author's trees as if it held none, where
the peer's are another history, and each replaces the one here as it comes: the only time a
log held is let go of for one that does not extend it. Until then the one here stays, and any
other peer's is refused as before.

**A new key vouches only for what it has seen.** Posts the old key made that no peer the new
node synced from had, nor its logs showed, are gone once it starts over. That is the price of
refusing a stolen key: nothing proves when the old key signed, so such a post may be a
thief's, made after the move. A planned move, synced from the old device, leaves none.

## What a peer can be trusted for

A peer can prove that what it sends is the author's. It cannot prove that it is the newest,
or all there is: any peer can withhold. So a reader asks several, and **one honest peer that
has the data is enough.** Whatever the others send, in whatever order, nothing held goes back,
and nothing taken stops the reader from taking what the honest peer has.

That holds where the honest peer's copy of a log reaches back to where the reader's ends, as
the author's and a keeper's do: a log moves forward only from where it ends. It does not cover
an author who signs two histories under one key. A reader keeps what it took and reports what
does not extend it.

## Formats

All integers are big-endian, and H is SHA-256.

| What | Bytes |
| --- | --- |
| Post | `time 8, ms \| id 32 \| kind 1 \| parent 64 \| body hash 32 \| body length 4`, 141 bytes, sent and kept as it is. Its thread is its lane's. |
| Post id | `H(author ‖ thread ‖ time ‖ kind ‖ parent ‖ body hash ‖ length)`, with the thread zero for a thread's first post, whose id is the thread id. |
| Update | `thread 32 \| lane count u32 \| lane top 32`, 68 bytes. |
| Log tree | An update's leaf is `H(0x00 ‖ update)`, and a post's is its id, a hash of all of it already; a branch is `H(0x01 ‖ left ‖ right)`, whose 65 bytes hashed are not an id's 173. The left branch of n leaves has the largest power of two below n. |
| Peaks, top | The peaks of n items are the roots of the full subtrees for the 1 bits of n, largest first. The top folds them from the right: `H(0x01 ‖ peak ‖ top of those after)`. |
| Root | `author 32 \| ref u32 \| count u32 \| top 32 \| over u8 \| unused 39`, 112 bytes, then the 3,373-byte hybrid signature. `over` is 1 in a tree that starts over, and 0 in any other. |
| What a root signs | `"threadstore-root-v6\0" ‖ context length u8 ‖ context ‖ the root's 112 bytes`, under `identity/sign-hybrid`, which puts the app's scope in front. |

- **A parent** is a link, `author ‖ post id`: what a reply answers. It is how a thread's
  lanes join. The format gives it, and the one-byte **kind**, no meaning of its own.
- **A context** is what a tree is signed under, so that a lane of one cannot be served as
  another's, and so that each is served to its own readers.
- **A thread id commits to its starter:** it is the id of the first post, whose hash has the
  author in it. An application may use it as a context too (`create`).

## Writing

A signature needs no old post. To write, the signer needs the end of its tree's log and of
each lane it writes in. It adds the posts to those lanes, one update for each lane to the log,
and signs the log: one publish is one signature, however many threads it writes in.

A device must hold the end of its own history before it adds to it: a signature shows who
signed, not that what it signs is the newest. That is the end of its log and of each lane it
writes in, and its log back to that lane's update, or to 0 for a thread whose lane it does not
hold, so that it sees a later update by another device. The driver refuses to sign otherwise,
and every read brings the asker's own logs to the end the peer has, whatever it names.
Fetching the lane to write in is an ordinary sync of that thread, and a log held from past it
is paged back with OLDER.

## Taking

1. **A root** newer than the one held is checked: the signature under the key `keyOf` gives
   for its `ref`, and whether it may start over, as under Keys and trees.
2. **The log moves on its own,** and only from where it ends: the updates sent must start at
   the end held, bring at least one update until the log reaches the root's count, and make
   the root's top. A newer root is taken whatever lanes come with it.
3. **A lane** must match its posts' ids and, with the peaks before them, make the count and
   top of an update in the log held: the update it holds there, or before the log's start,
   one its path proves.
4. **A lane moves only to a later update, and must extend the lane held.**
5. **Each lane is taken or refused alone.** Nothing waits for another, and a lane too long
   for one answer is kept as it comes.

| Against the root held of the tree | |
| --- | --- |
| Longer | taken if its log extends the one held, else it is a **rewrite**, refused |
| Same count | the tops match, or it is a **fork**, refused |
| Shorter | brings nothing |
| Of a key before one that started over | brings nothing |
| Starting over where the roots held do not, or the other way | refused |

A lane is **behind** where the log held shows a later update of its thread: the reader knows
the count to reach, and any holder may bring it there. `lanes()` gives `start`, `end`, `count`
(the count of the lane's update) and `latest` (the count in the last update of its thread).

## Keepers

**A node that keeps** a context (`keeps(context)`) wants every log from 0, and that is all it
is: it takes a log or lane only from 0, from anyone, and always asks for the logs, since it
takes a lane only under a log it holds from 0. It reads back what it lacks with OLDER, and
keeps every tree that counts. **Complete** is worked out, never a condition for taking:
each log starts at 0, and each thread in it has its lane from 0 to its latest update. Of a
tree it has all of, a keeper says only how far the log goes, then asks for the lanes the log
shows to have changed: two round trips, the first the same size for 10 lanes as for 200.

## Requests

```
request [type u8][body]; a context is [length u8][bytes]; a tree is [author 32][ref u32]
READ    [context][tail u32][logs u8]
        [n u16] n × [tree][start u32][end u32]              trees held: where their logs go
        [k u16] k × [thread 32][j u16] j × [tree][end u32]  threads wanted, their lanes held
        → [more u8][t u16] t × ([1][root], or [0][tree] where the asker's log ends at its
            count; [has log u8][piece of updates]
            [l u16] l × [thread 32][index u32][path][count u32][piece of posts])
LIST    [every u8][context] → [n u32] n × [context][tree][thread 32, or zero: the log][start u32][end u32][count u32]
OLDER   [context][tree][thread 32, or zero: the log][start u32][n u32] → [piece]
PUSH    [context] n × [thread 32]                           one-way: these threads have news
```

Peaks, paths and hashes are `[n u8] n × [hash 32]`. A **piece** is
`[from u32][peaks before][n u32] n × item [hashes after]`. A tree named with ref `0xffffffff`
stands for each of that author's trees not named on its own.

- **READ** reads what is new. The asker names every tree it holds in the context and where
  its log starts and ends, and with `logs` wants every tree's log. Each tree with something to
  send is answered on its own: the root, the log from where the asker's ends, and each lane
  wanted from where the asker's ends, with its update's number. The update proves the lane in
  the asker's log, and only where that starts past it does a **path** come: from the update to
  the peak before the asker's start that holds it, which the holder makes from its log and
  any path it keeps: the hash of the update beside the lane's, and a read for each node
  above. Only a first read without the log needs one. Where the asker's log ends at the root's
  count it holds a signed log to there, so the tree is only named, and the lanes must prove under the root the asker holds:
  a sync of "all" gets the root with the log and not again with the lanes. A log or lane the
  asker holds none of comes whole, or as its last `tail` items. The asker also names itself
  with ref `0xffffffff`, so its own logs come too, whole where it holds none. A first read of
  a thread is one round trip, and a lane held and not asked about stays where it is.
- **A peer leaves a tree out** when its root is behind the asker's, when its copy of the log
  begins after the asker's ends, or when it has nothing asked for. It sends a lane only when
  it holds it to its update.
- **An answer stays under 1 MiB.** A piece with no room for all its items has the first of
  them and the hashes after, so it checks at once, and `more` says to ask again.
- **`sync(…, "all")`** reads the logs, then the lanes they show to be behind, and asks again
  while any is behind and something comes. Of each log it reads only the updates not yet
  checked.
- **OLDER** reads up to n items before `start` of a lane or log. They must make the peaks held,
  so they need no signature, and any holder that has them will do.
- **LIST is a hint,** unsigned: what a peer holds that the asker may read, in one context or,
  with `every`, in all. It is how a node that lost everything finds what it may read, and how
  holders are counted. A sync proves whatever it names.
- **PUSH carries no proof.** Whoever gets one syncs those threads from the sender, or not.
- **Who may read** is the application's: `mayRead(peer, author, context)`, on the key the
  transport authenticated, and what may not be read is answered as not held. `accepts(author,
  context)` is the reader's side: whose trees it takes.

## Storage

In the application's own `fs` scope:

A **log** is recorded as `[start u32][peaks before][end u32][peaks at end]`, its items in
chunks; a **lane** as `[thread 32][log][index u32][count u32][path]`, its update and, only
where its tree's log starts past that, its path.

| Key | |
| --- | --- |
| `t.<author>.<ref>.<context, or _>` | a tree: `[format u8]`, 2; the signed root; its log; `[checked u32]`; `[n u32]` n × lane, those its last write changed. Written last: it commits the write. |
| `tl.<tag>.<thread>` | a lane, once a later write of its tree is saved |
| `d.<tag>.log.<first>`, `d.<tag>.<thread>.<first>` | a chunk of the tree's log or of a lane, from item `first`, u32 in hex: each item followed by the nodes it completes |

A tree's **tag** is the first 16 bytes of `H(author ‖ ref u32 ‖ context)`, so that a chunk's
key, 108 characters, can be a file's name on every backend. Only trees are under `t.` and lanes
under `tl.`, so listing them reads no chunk's name, and an application keeps its own keys
beside them under any other prefix.

**A write is committed by one record,** its tree's: the root, where the log goes, and the
lanes the write changed, whatever their number. The next write of the tree first copies those
to their own records, so a crash between leaves them in the tree's; and a lane's record is
written only when the lane changes, never because its tree's log grew, as its path does not
change. What a publish writes does not grow with the lanes a tree holds: 4 KB, most of it the
root's signature, where one tree of 4,000 lanes used to write 1.8 MB.

**A log is kept in chunks** of 1,024 items, each named by its first item: from a multiple of
1,024 to the next, or in the first from the log's start. New items are appended and the record written after, so a crash between leaves
some that count for nothing: a chunk holding more than the record counts is written again
with what counts when it is next added to. Paging back writes the older items to chunks of
their own, and writes again only the chunk the log started inside, under its new first item;
the old one is deleted once the record counts the new, and a crash between leaves it unread.
No file grows past a chunk: 173 KiB of posts with their nodes, or 100 KiB of updates.

**Every log's peaks at its end are kept** in its record, so adding to a log hashes only what is
added, and a log is read only when its items are wanted. **A log is read by range:** a read for
each chunk the run wanted is in, so what a write, a read or a page costs does not grow with
the log.

**Each tree's head is kept in memory:** its root's count, where its log starts and ends and how
far it is checked, and each lane's start, end, update and count, about 60 B a lane, read the
first time the lane is asked about. A start reads every tree's
record and lists the lanes, and each record written updates its head. A sync names what it holds, and
a peer finds what it has to send, from the heads alone: a tree is read only when it is sent or taken, so a
tree with nothing new costs nothing, however many are held. A tree not held is never looked
for, and a log's updates, to list its threads or find the lanes behind it, are read from its
head without its record.

**How far a log is checked is kept:** no lane is behind an update before `checked`. A count
names one root of the tree, as the log only extends. A sync of "all" reads a log only from
there, and where none of those updates leaves a lane behind, moves it to the log's end, so a
log is read only while it has something new. Publishing moves it on with the updates it adds,
and paging back a log moves it to the log's new start.

**Every log keeps its nodes:** the top of each subtree of 2 items or more, right after the item
that completes it, smallest first, so the first i items complete `i − popcount(i)` of them and
a node is found by the item it follows. A run, or a path, is served from the peaks and the
nodes, wherever it is in however long a log, and nothing is hashed but an update at an edge.
They cost 32 B an item, and each is read on its own when a run needs it.

**A tree's record begins with its format,** 2 for now. A tree kept in any other is deleted
when the store starts, its record and files, and is fetched again like one never held.

## The driver

```js
const store = Threadstore.open({ send, names, mayRead, accepts, keeps, onPush, maxAnswer });
store.sync(peers, context, what, { tail })  // what: threads, "logs" or "all" → { changed: [{ context, author, ref, thread }], faults }
store.older(peer, author, context, thread, n) // up to n items before those held; thread null: the logs → how many came
store.list(peer, context)                   // what a peer says it holds; null: every context → [{ context, author, ref, thread, start, end, count }], and `other` while held
store.publish(context, [{ thread, kind, parent, body }]) // → { links, posts: [{ thread, id, bodyHash }] }
store.create(first, more); store.push(peers, context, threads)
store.posts(author, context, threads)       // threads: any list of ids, null: all → [{ author, ref, thread, index, time, id, kind, parent, bodyHash, blen, link }]
store.lanes(context)                        // → [{ author, ref, thread, start, end, count, latest }]
store.threads(context)                      // → [{ author, ref, thread, count, held }], each tree's newest first
store.logs(context)                         // → [{ author, ref, start, end }]: each tree's log held
store.authors(context); store.names
store.onFrame(peer, frame)                  // a request: the reply; a push: what onPush answers; else false
```

An application chooses what to sync and from whom, and whether it keeps all of a context;
checking, saving and every rule above are the driver's. What it builds from them:

| To show | Use |
| --- | --- |
| An author's newest threads | `sync(…, "logs", { tail })`, then `threads()` |
| Older threads, or older posts of a lane | `older`, with no thread or with one |
| Whether there are older threads to read | `logs()`, a `start` past 0 |
| The newest posts of a long lane | `sync([thread], { tail })` |
| A thread | `posts()` of every author, with its id |
| Unread | `latest` against `end` |
| What a peer has for you | `list(peer, null)` |

## Open questions

- **Readers do not notice a fork where both histories have the same number of updates.** Two
  devices that write under one key while apart can make one. A peer whose log is as long as
  the asker's sends only the tree's name, not its root, so the asker never sees that the roots
  differ. The lanes the peer sends are refused, but so is any lane that does not check, so
  that does not show a fork. Each reader keeps the history it took first until the author
  confirms one under a new key. Only the author is told, when they restore and their node
  compares its copy with each peer's (`compared`). [CIRCLE-STATE](CIRCLE-STATE.md) describes a
  way to show it to every reader, which is not built.
- **A copy waits for a peer that reaches back.** A peer whose log begins after the asker's ends
  sends nothing of the tree, and "all" does not backfill a log held from past 0: the
  application does it with OLDER.
- **A request grows with what is held:** 44 bytes a tree, 34 a thread wanted and 40 a lane of
  it held. A request is not split, and its counts are u16: a sync that would name
  more than 65,535 trees or threads fails.
- **LIST is not cut.** Its answer is a row for each log and lane the asker may read, about
  113 B each, and nothing splits it: past about 18,000, as a keeper asked for every context
  holds, it is more than a link reads, 2 MiB.
- **A crash while paging back can leave a chunk behind.** The chunk the log started inside is
  deleted once the record counts the new one; a crash between leaves it, up to 1,024 items,
  never read again and never deleted.
- **A first post in a thread not held reads the whole log** of the writer's tree, 68 B an
  update, to see that no other device of the author's wrote there: a log held from past 0 is
  paged back first.
- **How often an author publishes.** Each publish is a new signature, which every reader of a
  thread it writes in fetches and checks.
