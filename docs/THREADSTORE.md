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

A lane is held **as of one update**, proven by its **path**: the update's number and the
hashes from it to a peak of the log. The log only grows, so an old update stays provable under
every later root, and the holder keeps paths up to date as it grows.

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

- `self()`: this node's author, and the `ref` and public key it signs with;
- `keyOf(author, ref, peer)`: that public key, or none, with the peer that sent the root, in
  case it has to be asked;
- `after(author, a, b)`: whether key `a` came after key `b`. It is asked about roots only.

**A new key starts a new tree** beside the old ones; nothing a key signed is replaced by what
another signs. A new tree's root may **close** one earlier tree of the same author: it names
that tree's key and the count and top it ended at, and every later root of the new tree says
the same. The author's node closes the latest tree it holds under an earlier key. A reader
that holds the close takes no root of the closed tree but the one it closed at, from anyone:
not one past it, nor one before it that the reader does not hold already, which a thief could
sign from where the reader's copy ends. So **a stolen old key can add nothing** once its
owner's new tree is known, and what it signed before stays good. A root may close only a
key that `after` puts before its own, so an old key cannot close a new one.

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
| Post | `thread 32 \| time 8, ms \| id 32 \| kind 1 \| parent 64 \| body hash 32 \| body length 4`, 173 bytes. On the wire the thread is left out (141). |
| Post id | `H(author ‖ thread ‖ time ‖ kind ‖ parent ‖ body hash ‖ length)`, with the thread zero for a thread's first post, whose id is the thread id. |
| Update | `thread 32 \| lane count u32 \| lane top 32`, 68 bytes. |
| Log tree | A leaf is `H(0x00 ‖ item)` and a branch `H(0x01 ‖ left ‖ right)`. The left branch of n leaves has the largest power of two below n. |
| Peaks, top | The peaks of n items are the roots of the full subtrees for the 1 bits of n, largest first. The top folds them from the right: `H(0x01 ‖ peak ‖ top of those after)`. |
| Root | `author 32 \| ref u32 \| count u32 \| top 32 \| closes: ref u32, count u32, top 32`, 112 bytes, then the 3,373-byte hybrid signature. A closed count of 0 closes nothing. |
| What a root signs | `"threadstore-root-v5\0" ‖ context length u8 ‖ context ‖ the root's 112 bytes`, under `identity/sign-hybrid`, which puts the app's scope in front. |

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
   for its `ref`, and its close, as under Keys and trees.
2. **The log moves on its own,** and only from where it ends: the updates sent must start at
   the end held and make the root's top. A newer root is taken whatever lanes come with it.
3. **A lane** must match its posts' ids and, with the peaks before them, make the count and
   top of an update that its path proves is in the log held.
4. **A lane moves only to a later update, and must extend the lane held.**
5. **Each lane is taken or refused alone.** Nothing waits for another, and a lane too long
   for one answer is kept as it comes.

| Against the root held of the tree | |
| --- | --- |
| Longer | taken if its log extends the one held, else it is a **rewrite**, refused |
| Same count | the tops match, or it is a **fork**, refused |
| Shorter | brings nothing |
| Of a closed tree, other than where a later key closed it | refused |
| Closing other than the roots held close | refused |
| A first root, closing a later key's tree | refused |

A lane is **behind** where the log held shows a later update of its thread: the reader knows
the count to reach, and any holder may bring it there. `lanes()` gives `start`, `end`, `count`
(the count of the lane's update) and `latest` (the count in the last update of its thread).

## Keepers

**A node that keeps** a context (`keeps(context)`) wants every log from 0, and that is all it
is: it takes a log or lane only from 0, from anyone, and always asks for the logs, since it
takes a lane only under a log it holds from 0. It reads back what it lacks with OLDER, and
keeps every tree, closed ones too. **Complete** is worked out, never a condition for taking:
each log starts at 0, and each thread in it has its lane from 0 to its latest update. Of a
tree it has all of, a keeper says only how far the log goes, then asks for the lanes the log
shows to have changed: two round trips, the first the same size for 10 lanes as for 200.

## Requests

```
request [type u8][body]; a context is [length u8][bytes]; a tree is [author 32][ref u32]
READ    [context][tail u32][logs u8]
        [n u16] n × [tree][end u32]                         trees held, to where their logs go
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

- **READ** reads what is new. The asker names every tree it holds in the context and how far
  its log goes, and with `logs` wants every tree's log. Each tree with something to send is
  answered on its own: the root, the log from where the asker's ends, and each lane wanted
  from where the asker's ends, with its update's path. Where the asker's log ends at the
  root's count it holds a signed log to there, so the tree is only named, and the lanes must
  prove under the root the asker holds: a sync of "all" gets the root with the log and not
  again with the lanes. A log or lane the asker holds none of comes whole, or as its last
  `tail` items. The asker also names itself with ref `0xffffffff`, so its own logs come too,
  whole where it holds none. A first read of a thread is one round trip, and a lane held and
  not asked about stays where it is.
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

| Key | |
| --- | --- |
| `t.<author>.<ref>.<context, or _>` | `[format u8]`, 1; the signed root; the log's end and its peaks there; `[checked u32]`; `[n u32]`, then for each lane `[thread 32][end u32]`, its peaks there and its update `[index u32][count u32][top 32][path]`. Written last: it commits the logs. |
| `d.<tag>.log` | the tree's log: `[start u32][peaks before][updates]`, appended |
| `d.<tag>.l.<thread>` | a lane: `[start u32][peaks before][posts]`, appended |
| `d.<tag>.log.h`, `d.<tag>.l.<thread>.h` | a log's nodes, once it has any: `[from u32][nodes]`, from at or before its start, appended |
| `d.<tag>.c` | `[count u32][top 32]`: where a later key closed this tree |

A tree's **tag** is the first 16 bytes of `H(author ‖ ref u32 ‖ context)`, so that a lane's
key, 101 characters, can be a file's name on every backend. Only a tree's state is under `t.`,
so listing the trees reads no lane's name. New items are appended and the state written after,
so a crash between leaves some that count for nothing: a file holding more than its state
counts is written again with what counts when it is next added to.

**Every log's peaks at its end are kept** in the state, so adding to a log hashes only what is
added, and a log is read only when its items are wanted. **A log is read by range:** its start
and the peaks before it, then only the run wanted, so what a write, a read or a page costs
does not grow with the log.

**Each tree's head is kept in memory:** its root's count, where its log ends and how far it
is checked, and each lane's end and count, about 44 B a lane. A start reads every state for
it, and each state written updates its head. A sync names what it holds, and a peer finds
what it has to send, from the heads alone: a tree is read only when it is sent or taken, so a
tree with nothing new costs nothing, however many are held.

**How far a log is checked is kept:** no lane is behind an update before `checked`. A count
names one root of the tree, as the log only extends. A sync of "all" reads a log only from
there, and where none of those updates leaves a lane behind, moves it to the log's end, so a
log is read only while it has something new. Publishing moves it on with the updates it adds,
and paging back a log moves it to the log's new start.

**Every log keeps its nodes:** the top of each full subtree of 16 items or more that an item
it holds completes, in the order its items complete them, smallest first. They are the
subtrees of the tree whose leaves are runs of 16 items, so the first i items complete
`2m − popcount(m)` of them, m being i / 16 rounded down, and a node is found by where it ends.
A run is served from the peaks and the nodes, hashing fewer than 16 items at either side of
it, wherever it is in however long a log. They cost 4 B an item, and each is read on its own
when a run needs it. A log's new nodes are appended after its new items. Its nodes file names
where its nodes go from, at or before the log's start: paging back writes the nodes whole
before the items, so a crash between leaves nodes from before the log's start, which serve it
as it is. Until a log's items complete a node its nodes file counts for nothing, and it is
written whole when they first do.

**A state's first byte is its format,** 1 for now. A version that changes the format reads
the earlier ones and upgrades them; a store refuses a format later than its own.

## The driver

```js
const store = Threadstore.open({ protocol, names, mayRead, accepts, keeps, onPush, maxAnswer });
store.sync(peers, context, what, { tail })  // what: threads, "logs" or "all" → { changed: [{ context, author, ref, thread }], faults }
store.older(peer, author, context, thread, n) // up to n items before those held; thread null: the logs → how many came
store.list(peer, context)                   // what a peer says it holds; null: every context → [{ context, author, ref, thread, start, end, count }]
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

- **Paths are always sent.** Each lane comes with its update's path, 32 B for each doubling
  of the log, 256 B at 256 updates, even when its log came in the same answer. It is most of
  what a whole author costs over its posts.
- **A fork at the same count goes unseen.** A peer at the asker's count names the tree
  without its root, and the lanes it sends do not prove under the asker's, as any made up
  would not. Two devices that write under one key while apart make such a fork, and each
  reader keeps whichever history it took first.
- **A copy waits for a peer that reaches back.** A peer whose log begins after the asker's ends
  sends nothing of the tree, and "all" does not backfill a log held from past 0: the
  application does it with OLDER.
- **A close and an old tree held past it.** A reader that already holds the old tree beyond
  where the new key closed it keeps what it has, and is not told.
- **A request grows with what is held:** 40 bytes a tree, 34 a thread wanted and 40 a lane of
  it held. A request is not split, and its counts are u16: a sync that would name
  more than 65,535 trees or threads fails.
- **LIST has no tops,** so it says how far a peer's copy goes, not whether it is the same. It
  is not cut at 1 MiB.
- **A page writes a whole lane.** Paging back puts the older posts before the reader's copy,
  which is written again whole with its nodes, so history is read back in answers of 1 MiB,
  not a screenful at a time.
- **A first post in a thread not held reads the whole log** of the writer's tree, 68 B an
  update, to see that no other device of the author's wrote there: a log held from past 0 is
  paged back first.
- **A state is written whole** at each publish or take: 77 B a lane, and 32 B for each hash of
  its peaks and its path, however few lanes changed, and again when a sync of "all" moves on
  how far a log is checked.
- **How often an author publishes.** Each publish is a new signature, which every reader of a
  thread it writes in fetches and checks.
- **Stored files are capped at 16 MiB a log,** the largest value seedkernel stores: about
  97,000 posts a lane, or 246,000 updates a tree. A tree's state has the same cap, which
  bounds how many lanes a tree holds.
