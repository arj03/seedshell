# Threadstore: threads stored and synced as lanes, under one signature a tree

Threadstore stores and syncs threads of signed posts between peers. Each author's posts in a
thread are a **lane**, and all of an author's lanes in a context are one **tree**, signed with
a single signature. A reader takes from any peer only what proves to be the author's. A post
names its body by hash and length; the body is not kept here.

Any part can be taken on its own: one thread of a hundred, or the newest posts of a long one. A
reader can prove what it took, see what it lacks, and pass it on while the author is offline.
Threadstore does not put all posts in one order, show that a peer withholds something, or choose
between two histories signed with one key.

## The model

Say Ann writes in a room.

- Her posts in one thread are a **lane**, numbered from 0, as a chain. Its first **link** is the
  first post's id, and each after hashes the link before it with its post's id. So a count and a
  link say exactly which posts a lane has.
- A **thread** is everyone's lanes with its id. It is never stored or signed as one thing, as each
  author can sign only their own posts.
- Her **log** gets an **update** for each lane she adds to: "thread T's lane now has this count and
  link".
- Her **tree** in the room is that log and its lanes. A tree is one author's, under one key, in one
  **context**, such as a room or a circle.
- Her key signs one **root** a tree: the log's count and its **top**, a hash of all its updates.
  A signature is 3.4 KB, so signing each post or each lane would be too much. This one covers every
  lane, and a publish needs only one, however many threads it writes in.

```
   Ann's log:      u0   u1   u2   u3   u4       one signed root: count 5, top
                   T:1  U:1  T:2  V:1  U:3

   lane T:         2 posts, as of u2
   lane U:         3 posts, as of u4
```

**The application decides the rest:** what a post means, where its body is kept, who may read, and
whose key counts.

## Taking a part

Bob wants only thread T. He gets Ann's root, the two posts, and four hashes that prove u2 is in the
log she signed. He needs no list of her other threads. Anyone who has T can give it to him, with
Ann offline, and he can pass the same on. In a log of 1,000 updates it is 4.2 KB, 3.4 of them the
signature.

**Of a log and of a lane a node holds the end:** the items from some number, `start`, to the last.
So a reader can take the end of a log first, which names the author's newest threads and how many
posts each has, and then the newest posts of the lanes it wants. The rest is paged back to later,
or never. **There is no direct jump** to an old post: a reader pages back to it.

**What is missing shows:** the posts before a lane's start, and a thread the log speaks of that is
not held. The newest 30 posts of 75 never pass for the whole lane. An update has no time, so
threads are in order of age within one tree's log, and only there.

**It costs what is new, not what is held.** Publishing a post, taking one, or asking a peer that has
nothing new costs the same for ten lanes as for thousands.

What the applications take of a room or circle:

| Application | Threads there | Takes |
| --- | --- | --- |
| Circles | one | all of it |
| Persona | one an author | all of it, of the personas it wants |
| Forum | many | the end of each log, the newest threads, and the newest posts of each |
| A keeper | many | all of it |

A keeper needs no rule of its own: it takes what anyone has. A tree is **complete** when its log
starts at 0 and each thread in it has its lane from 0 to its latest update.

## Proving a part

The log is an append-only Merkle tree shaped as in Certificate Transparency (RFC 6962), so that one
update is proven without the others. This is Ann's:

```
                top
               /   \
             p        u4         p and u4 are the peaks of 5 updates
           /   \
         a       b
        / \     / \
      u0   u1 u2   u3
```

Each letter is a hash. Bob works out u2 from T's posts. With u3 he gets b, with a he gets p, and
with u4 the top, which Ann signed. So the four he was sent are the two **peaks**, p and u4, and the
**path** of u2, which is u3 and a.

- The **peaks** are the tops of the full subtrees the updates make, one for each 1 bit of the
  count: 13 updates are subtrees of 8, 4 and 1.
- **What comes before `start` is held as hashes:** the log's peaks there, or the lane's one link.
  That is enough to check the items held, to add the next and to page back.
- **A lane is held as of one update.** Where the reader's copy of the log has that update, it is
  proof enough. Else the path is needed, up to the peak over it: 32 bytes for each doubling of the
  log, 320 for 1,000 updates.
- **A proof lasts.** The log only grows and those hashes never change, so an old update is proven
  under every later root. That is how a node can pass on a thread older than its part of the log.

## Keys and trees

Where keys come from, and how and why they change, is not threadstore's. An author may write from
several devices at once, each with a key and so a tree of its own, and a new key may take the place
of an old one. A root names its key with `ref`, 8 bytes that mean nothing here, and threadstore
asks the application's `names`:

- `self()`: this node's author, and the `ref` and public key it signs with;
- `keyOf(author, ref, peer)`: that public key, or none;
- `admit(author, ref, peer, context, top)`: whether to take a new root of the key `ref`, whose log
  has that top in that context;
- `standing(groups)`: for each `[author, refs]`, those of the refs that are still the author's
  and whose place no other of them took.

`peer` is the one that sent the root, in case the author's keys have to be asked of it.

**From a key's first root in a context on, no tree of a key whose place it took counts there.** The
two never count side by side. A reader that takes the new tree reads, takes and serves the earlier
ones no more. What it kept of them stays on disk, and counts again if the new key turns out never to
have been the author's.

**A retired key makes no new state.** Once a reader knows that a key signs no more, `admit`
refuses a new root of it, whoever sent it. The application may say how far such a key goes, and
then admits the root with that top, for a reader that has less.

**Of posts that take each other's place, the last of the chain counts.** An application whose
posts replace one another, as a circle's list or a profile does, names the one replaced as the
parent. `Threadstore.newest` then gives the one no other names. A post's time is its writer's word,
and decides only between two written at once.

### Getting one's own posts back

`restore.js` is for an application whose author can move to another key, or lose what is here
(PERSONA.md, The cutover). `Restore.open` gives a threadstore that also keeps the bodies of what
the author writes, and that refuses to publish where they have yet to say which posts they keep.

1. **Each peer's copy goes in a store of its own,** its keys under `old.<peer>.`, never served or
   read by the application. What this node still has is one more copy.
2. **Copies are compared by their logs' tops,** where the shorter ends. The same top is one
   history, and the posts of its copies add up; another is a second version.
3. **The author picks** a version and the posts to keep. One they were not shown is left out.
4. **`startOver` begins the tree of their key** with those posts as they are, and the copies go. A
   post's id has the author in it and not the key, so replies, edits and bodies still go by it. A
   reader takes the author's posts there once more, 109 bytes each, without their bodies.

Posts of the old key that no peer here had are lost then. Nothing proves when that key signed, so
one that turns up later may be a thief's. A planned move, synced from the old device, loses none.

## Threat model

**A peer** can prove that what it sends is the author's. It cannot prove that it is the newest, or
all there is: any peer can withhold. So a reader asks several, and **one honest peer that has the
data is enough.** Whatever the others send, in whatever order, nothing held goes back, and nothing
taken stops the reader from taking what the honest peer has. Where each has only a part, the parts
add up. All this holds where the honest peer's copy of a log reaches back to where the reader's
ends, as the author's and a keeper's do.

**A thief with a key** signs as the author, until each reader hears that the key is retired. Which of
those posts then count is the application's to say (PERSONA.md, Threat model).

**An author who signs two histories under one key** makes a **fork**, as when two copies of a browser
write while apart. A reader keeps the one it took first and refuses the other, and they are never
merged. The author picks one as they start over under a new key.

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

To write, the signer needs the end of its tree's log and of each lane it writes in, and no older
post. It adds the posts to those lanes, one update for each lane to the log, and signs the log.

**A device must hold the end of its own history before it adds to it:** a signature shows who
signed, not that what it signs is the newest. The driver refuses to sign otherwise. The log has to
reach back to the update of each lane written in, or to 0 for a thread whose lane is not held, so
that a later update by another device shows. Every read brings the asker's own logs to the end the
peer has, whatever it names. A lane is fetched by a sync of its thread, and a log is paged back
with OLDER.

## Checking what comes

1. **A root** newer than the one held is checked: the signature under the key `keyOf` gives
   for its `ref`, and whether that key may sign now (`admit`). It is one signature a tree.
2. **The log moves on its own,** and only from where it ends: the updates sent, after the peaks
   held, must make the root's count and top. A newer root is taken whatever lanes come with it.
3. **A lane's posts,** after the link before them, must make the count and link of an update that
   is proven. A lane moves only to a later update, and must extend the lane held.
4. **Each lane is taken or refused alone.** Nothing waits for another.

| Against the root held of the tree | |
| --- | --- |
| Longer | taken if its log extends the one held, else it is a **rewrite**, refused |
| Same count | the tops match, or it is a fork, refused |
| Shorter | brings nothing |
| Of a key whose place that of a tree held took | brings nothing |

A lane is **behind** where the log held shows a later update of its thread. The reader knows the
count to reach, and any holder may bring it there.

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

run     the end of a log or lane, or a page before it:
        [from u32][the peaks of `from` updates, or the link before][n u32] n × item
        [number u32], of posts: the one the thread is named by, or -1 where it is not there
```

- **READ** reads what is new. The asker names every tree it holds in the context, where its log
  starts and ends, and the lanes it wants there. Each tree with something to send is answered on
  its own: the root and the updates after the asker's, then each lane wanted from where the asker's
  ends, with the number of its update, and the path where the asker's log starts past that. A log
  or lane the asker holds none of comes whole, or as its last `tail` items. The asker's own logs
  come whole. An asker with nothing of a tree gets every lane with the log, so a first sync of
  everything is one round trip, and so is a first read of a thread.
- **A peer leaves a tree out** when its log is behind the asker's, when its copy of the log begins
  after the asker's ends, or when it has nothing asked for.
- **An answer stays under 1 MiB.** What does not fit waits for the next, and `more` says to ask
  again. A log or lane that alone is too long comes as the newest items that fit, and the reader
  pages back: of one it had nothing of, to its start, keeping each page; else to where the
  one it holds ends, before any of it counts.
- **`sync(…, "all")`** reads the logs, then the lanes they show to be behind, and asks again while
  any is behind and something comes. Where all is held but the news, that is two round trips, the
  first the same size for 10 lanes as for 200. With no `tail` it reads back what is held from past
  its start, so a peer that sent only the end of a lane keeps nobody from the rest.
- **OLDER** reads up to n items before `start` of a lane or log. They must lead to the peaks or the
  link held, so they need no signature, and any holder that has them will do.
- **LIST is a hint,** unsigned: what a peer holds that the asker may read, in one context or,
  with `every`, in all. It is how a node that lost everything finds what it may read, and how
  holders are counted. A sync proves whatever it names.
- **PUSH carries no proof.** Whoever gets one syncs those threads from the sender, or not.
- **Who may read** is the application's: `mayRead(peer, context)`, on the key the transport
  authenticated, and what may not be read is answered as not held. `accepts(author, context)` is
  the reader's side: whose trees it takes.

## Storage

In the application's own `fs` scope:

| Key | |
| --- | --- |
| `t.<tag>` | a tree: `[format u8]`, 3; the signed root; `[context length u8][context]`; `[start u32]`, where its log is held from; `[posts u32][nodes u32]`, how many of each count. Written last: it commits the write. |
| `d.<tag>.log.<k>` | the updates from number 1,024 × k on |
| `d.<tag>.posts.<k>` | 1,024 posts, of every lane, in the order they came: `thread 32 \| number in its lane u32 \| number of the update it came under u32 \| link before 32 \| id 32 \| post 109` |
| `d.<tag>.nodes.<k>` | 1,024 nodes of the log's tree, in the order they came: `number u32 \| hash 32` |

A tree's **tag** is the first 16 bytes of `H(author ‖ ref 8 ‖ context length u8 ‖ context)`, so
that a key can be a file's name on every backend. An application keeps its own keys beside these,
under any other prefix.

**A lane has no file of its own.** Most lanes are a post or two, and a file and a record for each
cost more than all the rest: taking 1,000 posts onto a disk took close to 4 seconds with them, and
0.1 without.

**A write adds to the end of a file:** the updates to the log's, the posts and nodes to theirs. Then
the tree's record is written again, 3.5 KB. What it does not count is not there, so **a crash
between any two writes loses nothing that counted before.** A file is written again only where a
crash left it longer than what counts, or to put older updates in the places left for them when a
log is paged back, 70 KB at most.

**Lanes are worked out, not kept:** when a tree is first asked about, its files are read once, and
from then on where each lane starts and ends, where its posts and the nodes are, the update it is
held as of and the last of its thread are in memory, some 350 bytes for each lane and 110 for each
update. A start reads only the trees' records.

**Every hash of the log's tree is a node,** also those that came as peaks and paths. A node over
`size` updates from update `lo` has the number `2 × lo + size − 1`, its place in the tree from left
to right. Peaks and paths are looked up by it, and nothing is hashed to serve them. They cost 72
bytes an update.

**A tree's record begins with its format,** 3 for now. A tree kept in any other, or whose record
is not as long as it says, is deleted when the store starts, its record and files. It comes back
only from a peer that has it in this format. A record or file that cannot be read is left as it is,
and what needs it fails until it can.

## The driver

```js
const store = Threadstore.open({ send, names, mayRead, accepts, onPush, maxAnswer, at });
```

A context, an author and a thread are bytes, a `ref` is hex, and what is optional is in brackets.
`store.names` is the `names` it was opened with.

| Reading from peers | |
| --- | --- |
| `sync(peers, context, what, [{ tail, threads }])` | takes what is new: with `what` a list of threads, everyone's lanes in them; `"logs"`; `"all"`; or `"own"`, all of this author's trees alone; and the lanes in `threads` beside. With `tail`, only the last so many items of a log or lane not held. Answers `{ changed: [{ context, author, ref, thread }], faults }` |
| `older(peer, author, context, thread, n)` | takes up to n items before those held of a lane, or with `thread` null of the log. Answers how many came |
| `list(peer, context)` | what a peer says it holds there, or with null everywhere: `[{ context, author, ref, thread, start, end }]`, `thread` null for a log |
| `push(peers, context, threads)` | tells peers that threads have news |
| `onFrame(peer, frame)` | a peer's request: the reply. A push: what `onPush` answers. False for neither |

| Writing | |
| --- | --- |
| `publish(context, items, [again])` | adds posts, `{ thread, kind, parent, body }` each, after `again`, posts there are. Answers `{ links, posts: [{ thread, id, bodyHash }] }` |
| `create(first, [more])` | starts a thread whose id is its context |
| `startOver(context, { id, ref }, posts, [sig])` | begins that tree with those posts, `sig` being another key's signature |
| `draft(context, { id, ref }, posts, [items])` | what that other key signs for it: `{ posts, message }` |

| Reading what is held | |
| --- | --- |
| `posts(author, context, [threads])` | the author's posts, or with null everyone's, in some threads or all: `[{ author, ref, thread, index, time, id, kind, parent, bodyHash, blen, link }]` |
| `lanes(context)` | `[{ author, ref, thread, start, end, latest }]`, `latest` being the count in the last update of the thread: past `end` there is more to take |
| `threads(context)` | `[{ author, ref, thread, count, held }]`, each tree's newest first |
| `logs(context)`, `authors(context)` | `[{ author, ref, start, end }]`, each tree's log, which has older threads to page back to where `start` is past 0; and who has a tree there |
| `heads(context, [author])` | the trees that count |
| `signedPosts(head, [more])`, `topAt(head, n)` | a tree's posts in the order they were signed, with another copy's; and its log's top at n updates |
| `Threadstore.newest(posts)` | of posts that name the one they replace, the one that counts |

## Open questions

- **Readers do not notice a fork where both histories have the same number of updates.** A peer whose
  log is as long as the asker's sends only the tree's name, not its root, so the asker never sees
  that the roots differ. The lanes sent are refused, as any that does not check. Only the author is
  told, when they get their posts back. [CIRCLE-STATE](CIRCLE-STATE.md) describes a way to show it
  to every reader, which is not built.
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
- **All of a tree's lanes are in memory** once it is asked about (Storage), of the 64 MB an app has.
  Reading them the first time grows with the posts held: 0.1 seconds for 5,000.
- **A first post in a thread not held needs the whole log** of the writer's tree, to see that no
  other device of the author's wrote there: a log held from past 0 is paged back first.
- **How often an author publishes.** Each publish is a new signature, which every reader of a
  thread it writes in fetches and checks.
