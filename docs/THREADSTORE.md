# Threadstore: threads stored and synced as lanes, under one signature a tree

Threadstore stores and syncs threads of signed posts between peers. Each author's posts in a
thread are a **lane**, and all of an author's lanes in a context are one **tree**, signed with
a single signature. A reader takes from any peer only what proves to be the author's. A post
names its body by hash and length; the body is not kept here.

## What it must do

Any change to threadstore is held to this list, worst cases included.

1. **Take any part.** One thread of a hundred, without the others or a list of them. The newest
   posts of one long thread. The end of an author's log. The rest is paged back to later, or
   never.
2. **Know exactly what is here and what is not.** All of a thread's posts by an author can be told
   from the newest 30 of 75, and a log held whole from one held from some update on.
3. **Prove every part** against its author's signature, from whoever has it. The proof does not
   grow with what was left out: a thread on its own comes with a path of about 320 bytes in a log
   of 1,000 updates.
4. **Sign once a publish,** however many threads it writes in, and check one signature a tree. A
   signature is 3.4 KB, so signing each post or each lane is too much.
5. **Pass on whatever is held,** with its author offline. That goes for one thread alone, and for a
   thread older than the part of the log that is held.
6. **Need only one honest peer.** Nothing a peer sends or withholds takes away what is held, or
   stops another from bringing the rest. Parts from several peers add up.
7. **Show what is new before taking it.** The end of a log names the newest threads, and how many
   posts each has.
8. **Cost what is new, not what is held.** Publishing a post, taking one, or asking a peer that has
   nothing new costs the same for ten lanes as for thousands.
9. **Survive a crash** between any two writes: what counted before still does.
10. **Leave the rest to the application:** the bodies, who may read, and whose key counts. An author
    may write from several devices at once, and a new key may take the place of an old one.

It does not put all posts in one order, show that a peer withholds something, or choose between two
histories signed with one key.

What the applications take of a space:

| Application | Threads in a space | Takes |
| --- | --- | --- |
| Circles | one | all of it |
| Persona | one an author | all of it, of the personas it wants |
| Forum | many | the end of each log, the newest threads, and the newest posts of each |
| A keeper | many | all of it |

## The model

What people read is **threads**. What can be signed is **one author's own posts**. Two structures
hold them: **a chain where nothing is skipped, and a tree where things are.**

- A **lane** is one author's posts in one thread, numbered from 0, as a chain. Its first **link**
  is the first post's id, and each after hashes the link before it with its post's id. So a count
  and a link say exactly which posts a lane has. A thread is the lanes with its id, and is never
  stored or signed as one thing.
- A **tree** is one author's, under one key, in one context: a **log** of **updates**, each saying
  "thread T's lane now has this count and link", and a lane for each thread in it.
- The log is an append-only Merkle tree shaped as in Certificate Transparency (RFC 6962), so that
  one update is proven without the others. That is what lets a reader take one thread of many. Its
  **peaks** are the tops of the full subtrees its updates make, one for each 1 bit of the count: 13
  updates are subtrees of 8, 4 and 1. The peaks folded together are its **top**.
- The key signs **one root** a tree: the count and top of its log. An ML-DSA-65 signature is
  3.3 KB, and this one covers every lane.
- **Of a log and of a lane a node holds the end:** the items from some number, `start`, to the
  last, and what came before them as hashes, the log's peaks there or the lane's one link. That is
  enough to check them, to add the next and to page back. A **run** is such an end, or a page
  before one, as it is sent.

A lane is held **as of one update**, which the log held proves: the update itself, where the
copy of the log holds it, or else its **path**, the hashes beside it up to the peak before the
copy's start that is over it. Those never change, and a reader that holds the update needs none.
The log only grows, so an old update stays provable under every later root.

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
with `ref`, 8 bytes that mean nothing here, and threadstore asks the application's `names`:

- `self()`: this node's author, and the `ref` and public key it signs with;
- `keyOf(author, ref, peer)`: that public key, or none, with the peer that sent the root, in
  case it has to be asked;
- `admit(author, ref, peer, context, top)`: whether to take a new root of the key `ref`, whose log
  has that top in that context, with the peer that sent it if the author's keys have to be asked
  of it;
- `standing(groups)`: for each `[author, refs]`, those of the refs that are still the author's
  and whose place no other of them took. An author with several devices has a key for each at
  once, and a new key takes the place of its own device's alone.

**From a key's first root in a context on, no tree of a key whose place it took counts there.**
There is no state between: the two never count side by side. A reader that takes the new tree
reads, takes and serves the earlier ones no more; what it kept of them stays on disk, and counts
again if the new key turns out never to have been the author's.

**A retired key makes no new state.** Once a reader knows that a key signs no more, `admit`
refuses a new root of it, whoever's node it is and whoever sent it. The application may say how far
such a key goes, and then admits the root with that top, for a reader that has less.

**Of posts that take each other's place, the last of the chain counts.** An application whose
posts replace one another, as a circle's list or a profile does, names the one replaced as the
parent.
`Threadstore.newest` then gives the one no other names. A post's time is its writer's word, and
decides only between two written at once.

### Getting one's own posts back

Threadstore knows nothing of this. `restore.js` is for an application whose author can move to
another key, or lose what is here: `Restore.open` gives a threadstore, and keeps the author's old
posts out of it until they have said what they keep (PERSONA.md, The cutover). It keeps the bodies
of what the author writes too, as blobs, for good.

1. **Each peer's copy goes in a store of its own,** with the same code and its keys under
   `old.<peer>.`. It takes any key of this author's and nobody else's posts, and it is never
   served or read by the application. What this node still has itself is one more copy.
2. **Copies are compared by their logs' tops,** where the shorter ends. The same top is one
   history, further on or behind, and the posts of its copies add up; another is a second version.
3. **The author answers** which version is theirs and which posts they keep. A tree they were not
   shown is asked of, and a post they were not shown is left out.
4. **`startOver(context, { id, ref }, posts)`** begins the tree of their key with those posts, as
   they are: a post's id has the author in it and not the key, so replies, edits and bodies still go
   by it. It costs a reader the author's posts there once more, 109 bytes each, without their
   bodies.
5. **The copies are deleted** once nothing waits.

Until then `publish` is refused where an answer is due. The names tell it what to ask for:
`mine()`, the ref this node signs with, whose place it took, and the author's retired keys;
`kept(context)`, the answer; and `found(questions)`, which hears what waits.

It also says how far retired keys go, to the names' `ends(list)`, by the trees held here that
`admit` would refuse.

**A new key vouches only for what it has seen.** Posts the old key made that no peer the new
node synced from had are gone once it starts over. That is the price of refusing a stolen key:
nothing proves when the old key signed, so such a post may be a thief's, made after the move. A
planned move, synced from the old device, leaves none.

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
| Post | `time 8, ms \| kind 1 \| parent 64 \| body hash 32 \| body length 4`, 109 bytes. Its thread is its lane's, and its id is not sent, as the reader works it out. |
| Post id | `H(author ‖ thread ‖ time ‖ kind ‖ parent ‖ body hash ‖ length)`, with the thread zero for a thread's first post, whose id is the thread id. |
| Link | A lane's first is its first post's id; each after is `H(link before ‖ post id)`. |
| Update | `thread 32 \| lane count u32 \| lane link 32`, 68 bytes. |
| Log tree | An update's leaf is `H(0x00 ‖ update)`, and a branch `H(0x01 ‖ left ‖ right)`. The left branch of n leaves has the largest power of two below n. |
| Peaks, top | The peaks of n updates are the roots of the full subtrees for the 1 bits of n, largest first. The top folds them from the right: `H(0x01 ‖ peak ‖ top of those after)`. |
| Root | `author 32 \| ref 8 \| count u32 \| top 32`, 76 bytes, then the 3,373-byte hybrid signature. |
| What a root signs | `"threadstore-root-v7\0" ‖ context length u8 ‖ context ‖ the root's 76 bytes`, under `identity/sign-hybrid`, which puts the app's scope in front. |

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
   for its `ref`, and whether that key may sign now, as under Keys and trees.
2. **The log moves on its own,** and only from where it ends: the updates sent, after the peaks
   held, must make the root's count and top. A newer root is taken whatever lanes come with it.
3. **A lane's posts,** after the link before them, must make the count and link of an update in
   the log held: the update it holds there, or before the log's start, one its path proves.
4. **A lane moves only to a later update, and must extend the lane held.**
5. **Each lane is taken or refused alone.** Nothing waits for another.

| Against the root held of the tree | |
| --- | --- |
| Longer | taken if its log extends the one held, else it is a **rewrite**, refused |
| Same count | the tops match, or it is a **fork**, refused |
| Shorter | brings nothing |
| Of a key whose place that of a tree held took | brings nothing |

A lane is **behind** where the log held shows a later update of its thread: the reader knows
the count to reach, and any holder may bring it there. `lanes()` gives `start`, `end`, which is
the count of the lane's update, and `latest`, the count in the last update of its thread.

## Keepers

**A node that keeps** a context syncs "all" of it, which also reads back with OLDER what it holds
from past its start. Threadstore has no other rule for it: it takes what anyone has, and the parts
add up.
**Complete** is worked out: each log starts at 0, and each thread in it has its lane from 0 to its
latest update. Of a tree it has all of, a keeper says only how far the log goes, then asks for the
lanes the log shows to have changed: two round trips, the first the same size for 10 lanes as for
200.

## Requests

```
request [type u8][body]; a context is [length u8][bytes]; a tree is [author 32][ref 8]
READ    [context][wants u8][tail u32]                       wants: 1 the logs, 2 the lanes behind,
                                                              4 of the asker's own trees alone
        [own 32]                                            the asker's own id, or zero
        [n u16] n × [tree][start u32][end u32]              trees held: where their logs go
                    [k u32] k × [thread 32][end u32]        lanes wanted there, and where they end
        [k u16] k × [thread 32]                             threads wanted, of every tree
        → [more u8][t u16] t × ([1][root][run of updates], or [0][tree] with nothing new in it)
            [l u16] l × [thread 32][update's number u32][k u8] k × [hash 32][run of posts]
LIST    [every u8][context] → [n u32] n × [context][tree][start u32][end u32]
                                  [l u32] l × [thread 32][start u32][end u32]
OLDER   [context][tree][thread 32, or zero: the log][start u32][n u32] → [run]
PUSH    [context] n × [thread 32]                           one-way: these threads have news

run     [from u32][the peaks of `from` updates, or the link before][n u32] n × item
        [number u32], of posts: the one the thread is named by, or -1 where it is not there
```

- **READ** reads what is new. The asker names every tree it holds in the context, where its log
  starts and ends, and the lanes it wants there. Each tree with something to send is answered on
  its own: the root and the updates after the asker's, then each lane wanted from where the asker's
  ends. A log or lane the asker holds none of comes whole, or as its last `tail` items. The asker's
  own logs come too, whole, whatever it asks for. An asker with nothing of a tree gets every lane
  with the log, so a first sync of everything is one round trip, and so is a first read of a thread.
- **A lane is proven by its update,** which the reader works out from the posts, and the answer
  names by number. For an asker whose log starts past it, its **path** comes too, 32 bytes for each
  doubling of the log.
- **A peer leaves a tree out** when its log is behind the asker's, when its copy of the log begins
  after the asker's ends, or when it has nothing asked for.
- **An answer stays under 1 MiB.** What does not fit waits for the next, and `more` says to ask
  again. A log or lane that alone is too long comes as the newest items that fit, and the reader
  pages back: of one it had nothing of, to its start, keeping each page; else to where the
  one it holds ends, before any of it counts.
- **`sync(…, "all")`** reads the logs, then the lanes they show to be behind, and asks again while
  any is behind and something comes. With no `tail` it reads back what is held from past its start,
  so a peer that sent only the end of a lane keeps nobody from the rest.
- **OLDER** reads up to n items before `start` of a lane or log. They must lead to the peaks or the
  link held, so they need no signature, and any holder that has them will do.
- **LIST is a hint,** unsigned: what a peer holds that the asker may read, in one context or,
  with `every`, in all. It is how a node that lost everything finds what it may read, and how
  holders are counted. A sync proves whatever it names.
- **PUSH carries no proof.** Whoever gets one syncs those threads from the sender, or not.
- **Who may read** is the application's: `mayRead(peer, context)`, on the key the transport
  authenticated, and what may not be read is answered as not held. `accepts(author,
  context)` is the reader's side: whose trees it takes.

## Storage

In the application's own `fs` scope:

| Key | |
| --- | --- |
| `t.<tag>` | a tree: `[format u8]`, 3; the signed root; `[context length u8][context]`; `[start u32]`, where its log is held from; `[posts u32][nodes u32]`, how many of each count. Written last: it commits the write. |
| `d.<tag>.log.<k>` | the updates from number 1,024 × k on |
| `d.<tag>.posts.<k>` | 1,024 posts, of every lane, in the order they came: `thread 32 \| number in its lane u32 \| number of the update it came under u32 \| link before 32 \| id 32 \| post 109` |
| `d.<tag>.nodes.<k>` | 1,024 nodes of the log's tree, in the order they came: `number u32 \| hash 32` |

A tree's **tag** is the first 16 bytes of `H(author ‖ ref 8 ‖ context length u8 ‖ context)`, so
that a key can be a file's name on every backend. A peer's copy of one's own posts has all of
these under `old.<peer>.`, and an application keeps its own keys beside them under any other
prefix.

**A lane has no file of its own.** Most lanes are a post or two, and a file and a record for each
cost more than all the rest: taking 1,000 posts onto a disk took close to 4 seconds with them, and
0.1 without.

**A write adds to the end of a file:** the updates to the log's, the posts and nodes to theirs, and
then the tree's record is written again, 3.5 KB, most of it the signature. What the record does not
count is not there, so a crash before it leaves nothing that counts. A file is written again only
where a crash left it longer than what counts, or to put older updates in the places left for them
when a log is paged back, 70 KB at most. Older posts are added at the end like any others.

**Lanes are worked out, not kept:** when a tree is first asked about, its files are read once, and
from then on where each lane starts and ends, where its posts and the nodes are, the update it is
held as of and the last of its thread are in memory. A start reads only the trees' records.

**Every hash of the log's tree is a node:** the leaf of each update, the top of each full subtree,
the peaks before the log's start and the paths that came with older lanes. A node over `size`
updates from update `lo` has the number `2 × lo + size − 1`, its place in the tree from left to
right. Peaks and paths are looked up by it, and nothing is hashed to serve them. They cost 72 B an
update.

**A tree's record begins with its format,** 3 for now. A tree kept in any other, or whose record
is not as long as it says, is deleted when the store starts, its record and files, and is fetched
again like one never held. A record or file that cannot be read is left as it is, and what needs it
fails until it can.

## The driver

```js
const store = Threadstore.open({ send, names, mayRead, accepts, onPush, maxAnswer, at });
store.sync(peers, context, what, { tail, threads }) // what: threads, "logs", "all" or "own", with the threads its lanes are in → { changed: [{ context, author, ref, thread }], faults }
store.older(peer, author, context, thread, n) // up to n items before those held; thread null: the logs → how many came
store.list(peer, context)                   // what a peer says it holds; null: every context → [{ context, author, ref, thread, start, end }]
store.publish(context, [{ thread, kind, parent, body }], again) // after `again`, posts there are → { links, posts: [{ thread, id, bodyHash }] }
store.create(first, more); store.push(peers, context, threads)
store.posts(author, context, threads)       // author null: everyone's; threads: any list of ids, null: all → [{ author, ref, thread, index, time, id, kind, parent, bodyHash, blen, link }]
store.lanes(context)                        // → [{ author, ref, thread, start, end, latest }]
store.threads(context)                      // → [{ author, ref, thread, count, held }], each tree's newest first
store.logs(context)                         // → [{ author, ref, start, end }]: each tree's log held
store.authors(context); store.names
store.onFrame(peer, frame)                  // a request: the reply; a push: what onPush answers; else false
store.heads(context, author)                // the trees that count, each with its ref, start and end
store.signedPosts(head, more); store.topAt(head, n) // a tree's posts in the order signed, with another copy's; its log's top at n updates
store.startOver(context, { id, ref }, posts, sig) // begin that tree with those, `sig` another key's signature
store.draft(context, { id, ref }, posts, items) // what that key signs for it → { posts, message }
Threadstore.newest(posts)                   // of posts that name the one they replace as parent, the one that counts
```

An application chooses what to sync and from whom, and whether it keeps all of a context;
checking, saving and every rule above are the driver's. What it builds from them:

| To show | Use |
| --- | --- |
| An author's newest threads | `sync(…, "logs", { tail })`, then `threads()` |
| Older threads, or older posts of a lane | `older`, with no thread or with one |
| Whether there are older threads to read | `logs()`, a `start` past 0 |
| The newest posts of a long lane | `sync([thread], { tail })`, then `older` |
| A thread | `posts(null, …)`, with its id |
| Unread | `latest` against `end` |
| What a peer has for you | `list(peer, null)` |

## Open questions

- **Readers do not notice a fork where both histories have the same number of updates.** Two
  devices that write under one key while apart can make one. A peer whose log is as long as the
  asker's sends only the tree's name, not its root, so the asker never sees that the roots
  differ. The lanes the peer sends are refused, but so is any lane that does not check, so that
  does not show a fork. Each reader keeps the history it took first until the author confirms
  one under a new key. Only the author is told, when they get their posts back and the peers'
  copies are compared (Getting one's own posts back). [CIRCLE-STATE](CIRCLE-STATE.md) describes
  a way to show it to every reader, which is not built.
- **A copy waits for a peer that reaches back.** A peer whose log begins after the asker's ends
  sends nothing of the tree.
- **A request grows with what is held:** 52 bytes a tree, 32 a thread wanted and 36 a lane wanted
  that is held. A request is not split, and its counts are u16: a sync that would name more than
  65,535 trees or threads fails.
- **LIST is not cut.** Its answer is 40 bytes for each lane the asker may read, and nothing splits
  it: past about 50,000, as a keeper asked for every context may hold, it is more than a link reads,
  2 MiB.
- **A reader far behind may have to start again.** One more than an answer behind in a log or lane,
  about 15,000 updates or 9,000 posts by one author, takes none of it until all is there. Cut off
  before that, it begins that catching up again, and keeps what it had.
- **All of a tree's lanes are in memory** once it is asked about, some 350 bytes for each and 110
  for each update, of the 64 MB an app has. Reading them the first time grows with the posts held:
  0.1 seconds for 5,000.
- **A first post in a thread not held needs the whole log** of the writer's tree, to see that no
  other device of the author's wrote there: a log held from past 0 is paged back first.
- **How often an author publishes.** Each publish is a new signature, which every reader of a
  thread it writes in fetches and checks.
