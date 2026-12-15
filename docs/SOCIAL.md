# Persona, circles and forum: how they are built

How persona, circles and forum are put together, the encodings their design documents
([PERSONA](PERSONA.md), [CIRCLES](CIRCLES.md), [FORUM](FORUM.md)) left open, the keeper, and
where the implementation departs from the designs. The designs say why; this says how.
Section numbers (§) are seedkernel's.

## Threadstore and blobstore ship as one file each

Neither is an app. Each app that keeps lanes signs, syncs and serves them under its own label,
protocol and storage, because `identity/verify-hybrid` checks a signature only under the
calling slot's own scope (§12.2): a root circles signs verifies in circles alone. So
threadstore is carried by every such app: `assembly/threadstore/threadstore.js`, signed as it
is. Its posts name their bodies by hash, and the bodies are blobs, which blobstore
(`assembly/blobstore/blobs.js`) keeps, fetches and serves. An app names both in its
`app.json`, as it names guest-lib's files, so every app on them signs the same bytes:

```json
"guest": [
  "../guest-lib/net.js", "../guest-lib/base.js", "../guest-lib/persona-names.js",
  "../threadstore/threadstore.js", "../blobstore/blobs.js", "../guest-lib/context.js",
  "guest.js"
]
```

They are plain JavaScript over the host's `crypto/sha256`, `identity` and `fs`. Their helpers
are guest-lib's: `base.js` (integers as bytes, a reader, the app's fs, SHA-256, JSON) and
`net.js` (`netSend`, `toHex`, `fromHex`, `concat`), behind seedkernel's prelude
(`utf8Encode`). [THREADSTORE](THREADSTORE.md) has threadstore's rules, formats, storage and
interface, and [BLOBSTORE](BLOBSTORE.md) blobstore's. Their tests run them in-process
(`test/guest-harness.mjs`), beside each in `assembly/`.
An app answers a peer's frame with blobstore first, which leaves alone a frame not its own,
then threadstore.

`names` answers who signs: `personaNames()` (`guest-lib/persona-names.js`) asks the persona
app in JSON, so persona must be installed beside an app on threadstore. A root names its key by the
persona's epoch, and a later epoch is a later key. Its `idOf`, `keys` and `version` are for
the apps; threadstore itself asks only `self`, `keyOf` and `after`. Every node is a persona:
one booted from a phrase, or else a persona of its own key (The bundles).

## The wire

**A read is the transport's request and reply.** A request waits in the asking guest for the
peer's reply, which goes back to it alone; the shell hands a view only the answer to a
one-way frame ([APPS](APPS.md#2-the-guest-the-apps-behaviour)). So every entrypoint of
persona, circles and forum defers (`guest.defer`, which sets `__deferred`, §12.2), letting a
peer's own request in while one of this node's
waits, and the driver locks each tree, so syncs that interleave never commit over each other. A peer that does not run the app answers its requests with nothing, at
once, so an app asks every linked peer without first learning which run it.

Threadstore's requests are READ, LIST, OLDER and the one-way PUSH, types 1 to 4
(THREADSTORE.md, Sync), and blobstore's is BLOBS, 0x10, for bodies and images alike
(BLOBSTORE.md). Circles adds one frame of its own under its protocol:

```
KNOCK     [0x20][knock]                         one-way: a request to join, to members
KNOCKS    [0x21][knock id 32 ..]                one-way: the knocks you hold for our circles, but these
```

- **A refusal is silence's twin:** what the asker may not read is answered as not held, and a
  malformed request with nothing.
- **`LIST` is how a node that lost what it held finds it again.** A peer lists the lanes it
  holds that the asker may read by the app's own rule, judged on the key the transport
  authenticated. So a node asks as itself, says nothing of what it is looking for, and hears
  only of what it could sync anyway. The list is not signed: a sync proves what it names.
- **A request names what the asker is after,** so an app sends a READ for a context only to
  peers that may read it: a circle's code is its id and a secret.
- **Peers newly linked are caught up with.** `guest-lib/context.js` hands an app the peers
  each new context links (`guest.context`'s `met`): persona asks them for its log and the
  profiles they hold, circles hands them its knocks still waiting, asks them which circle
  lanes it may read and for the fresh knocks they hold for shared circles, syncs the circles
  where they differ, and takes any circle it did not know that it is in; forum catches up on
  the spaces it shares with them.

## Encodings

The designs left the exact bytes open; these are they. Threadstore's are in THREADSTORE.md.

| What | Encoding |
| --- | --- |
| Persona record | body `[1][n u32][persona id 32, not in record 0][node key 1984][next 32]`, then the hybrid signature over `"persona-record-v1\0" ‖ body`. Persona id `SHA-256("persona-id-v1\0" ‖ record 0 body)`; `H(K) = SHA-256("persona-next-v1\0" ‖ K)`. |
| Phrase | 12 BIP-39 English words (128 bits and a checksum). Root: PBKDF2-HMAC-SHA256, 600,000 rounds, salt `"persona-phrase-v1\0"`. `seed_n = SHA-256("persona-seed-v1\0" ‖ root ‖ n u32)`, and the node key is seedkernel's `deriveNodeKey(seed_n)`. |
| Persona requests | `ASK [1][id, zero for the peer's own][from u32]` → `[0]` or `[1][id][from][n u16][records]`; one-way `PUSH [2][id][from][n u16][records]`. `PROFILES [3][n u16][n × id]`, none for every one held → `[n u16] n × [length u32][profile]`; one-way `PROFILE [4][profile]`. A persona of a node's own key is record 0 with `next` zero, which no key hashes to, so it never rotates. |
| Persona profile | `[1][persona id 32][epoch u32][time u32, seconds][n u8][nick, UTF-8, ≤ 32 characters][m u16][picture, a JPEG ≤ 16 KB, or none]`, then the Ed25519 signature of the persona's key at that epoch over `"persona-profile-v1\0" ‖ all before it`. The newest by epoch, then time, counts. |
| Service calls | JSON, with ids and keys in hex. Persona: `keyOf`, `admit`, `idOf`, `fetch`, `keys`, `version`, `names`, `profiles` (persona-app/guest.js); it claims the shell's `names` service too, which the shell asks at `onHost` `names` for the context's nicks. Circles: `circles`, `members`, `keys`, `isMember`, `version` (circles-app/guest.js). |
| Persona boot note | `[persona id 32][epoch u32][next 32]`, kept by the shell with the seed and handed back at the `boot` op. |
| Circle posts | In the thread whose id is the circle id, in each writer's lane. List (kind 0, owner only, the newest counts): `[3][name len u8][name][admins u16][ids][secret 16]`; the circle's code is its id and that secret. Accept (1): the knock. Kick (2) and ban (3): `[target 32][n u16][knock ids][m u16][the target's accept post ids]`. Unban (4): `[n u16][the target's knock ids]`, its parent the ban's link. |
| Knock | `[2][circle 32][joiner id 32][epoch u32][expires u32][nonce 16][proof 32]`, then the joiner's hybrid signature at that epoch over `"circles-knock-v2\0" ‖ those 121 bytes`. Its id is SHA-256 of the 121 bytes; `expires` is Unix seconds, at most seven days ahead; `proof` is `H("circles-code-v1\0" ‖ secret ‖ joiner id)`. |
| Forum space | the threadstore context: `[1][room id 32]` or `[2][circle id 32]`. Kinds: 5 starts a thread, 0 replies, 1 edits and 2 deletes a post of the same author, linked as its parent; an edit's body is the post's new text (a start's, title and text). A body is UTF-8 text, then, when the post shows an image, a zero byte and `[1][image hash 32][size u32][thumbnail]`, the thumbnail a JPEG of at most 8 KB or nothing. The body is a blob of the space, named by the post's hash of it, and the image, a JPEG of at most 256 KB, is another, fetched only when shown. |

The KDF is PBKDF2 because WebCrypto has it on every platform the phrase is typed on, and the
host's crypto has no Argon2.

## The bundles

**Persona** (`persona-app/guest.js`) keeps each persona's log under `log.<id>`, checks every
record when it arrives (index, id, the previous record's commitment, the record's own
signature), and indexes which logs name which peer key. A second valid record at an index it
holds, with another body, is a fork: the log is frozen at the record before, and both are
kept as the proof. One with the same body is the same record signed again (signing is
randomized), as a node whose storage was cleared signs its record before it links, and the copy held stands.
One persona's records are taken one answer at a time, since several peers may answer at
once. Its
service (`onApp`) answers `keyOf`, `idOf`, `fetch`, `keys` and `version`. The shell hands it
the note its view kept with the boot seed at `onHost` (`boot`), once after install and before
the context, and it answers where the node stands: current, waiting for the log, rotated
away, or refused, with the reason. The note is empty when the node's key is its own, and the
guest then signs record 0 of a persona of that key, so it never makes one it must drop.
Every entrypoint defers, so two nodes asking each other at once do not each hold their realm
and wait out the deadline.

A persona's **profile**, its nick and picture, is a threadstore tree under `profiles`, its body
a blob; the newest counts, by epoch and then time. A node takes the profile trees of its own
persona, a linked peer's or a contact's, those an app or a keeper asked for, and those it holds
already (`accepts`); any other a peer offers is refused, so a peer cannot fill a node with
personas it minted. A profile signed here is pushed to the linked peers, one asked for and not
held is synced from them, and one of this node's own persona at an earlier epoch is signed
again by its current key once it is back.
The guest claims the shell's `names` service too: the shell asks it at `onHost` `names`, and
it answers each persona's current key with its nick, which the shell puts in every app's
context. Circles and forum ask the `profiles` call for their views' names and pictures.

**Circles** (`circles-app/guest.js`) keeps the circles it is in under `c.<circle>`, its own knock
while it waits under `j.<circle>`, and knocks peers sent it under `k.<circle>.<knock id>`. It
computes a circle's members from every post in every writer's lane, by CIRCLES.md's rule:
first the admins, judging the owner's own kicks and bans alone, then everyone, with ranks;
then local exclusions (`e.<id>`). Each knock is checked once against its joiner's key at its
epoch, which the names fetch from a linked peer if need be, and the result kept until the
names move. A circle's context is its id, and its lanes and the bodies they name (blobs, kept for
good) are served only to a member's current key. Who is in depends on every post, so every
node keeps its circles whole (threadstore's `keeps`: every log and lane from its start), and
fetches the bodies missing after each sync, never while it answers a peer. A circle it does not know is taken only if, with the lanes a peer lets it read, the rule
puts this node in it, which only its own knock can. Before it writes in a circle, a node syncs
it with the members linked, so that a node that lost its own posts writes after them. A fresh
knock is kept by a member of its circle, from its joiner or a member, for the view to show,
and handed to a member that asks on linking; one expired is dropped. Member keys the names do not have yet are asked of linked
members once per change, and every caller meanwhile waits on the one ask.

**Forum** (`forum-app/`, its guest's files listed in `app.json`) takes a space by thread. Catching
up, it reads the end of every member's log from the members linked (the last 256 updates),
which names their newest threads, and syncs the threads it holds, each member's ten newest,
those named by a view, and every thread of an author it keeps, itself among them, whose log it
reads back to its start (`older`), so that a node that lost its posts gets them back. Then
it fetches the bodies those posts name that it lacks, as blobs, and keeps them for good while
it holds the post. A thread is
synced as a whole, every member's lane of it, so its counts and edits are all there; it is
synced when opened, and again before this node writes in it. A post pushed to a member online
brings its thread, whichever it is, and a thread once held stays held. Asked to show all, or
on a keeper's circle spaces, the whole space is synced: every log and every lane, each from
its start. In a circle, only members' lanes are
taken (`accepts`). A thread is drawn from every member's lane of it, in time order, with what
each post answers. The bodies and images a deletion takes away are dropped as it arrives, not
when the thread is read, unless a post still shown names the same bytes. A post shows an image by reference, its hash and size, so reading a
thread brings no image: the view asks for one only when it scrolls into view, and the guest
fetches it then from the members linked, its author first, checks it against the hash the
signed post names, and keeps it to serve to the space: for good when it keeps the poster's
posts (its own, a keeper's circles, a member it keeps, `kw.<context>.<author>`), and otherwise
in blobstore's cache of the 20 MB fetched last, which counts as no copy; a member's images
go into that cache once this node stops keeping its posts. The post carries a thumbnail of a
few KB, so every holder of the post shows it before the image comes, or when nobody who has
the image is online. The forum takes whole lanes: it does not yet ask for only a lane's
newest posts, which threadstore can. A keeper fetches every image of the spaces it keeps. The view cuts an
image to a JPEG as chat does, and draws a thread as a tree of replies.

**Who keeps what is asked, not tracked.** Forum's `copies` asks each linked member of a space
which lanes of it they hold (`LIST`), and keeps each answer as a receipt with its time
(`hold.<context>.<peer>`): a holder offline still shows, as of when it last answered. A member
keeps an author's posts when it has every lane of that author this node knows of, from its
first post; one with only some of their threads, or only a lane's end, is no copy. A holder of all of this node's own posts is asked for
one body of them, picked at random, as a blob (`proves`), so a holder that says it keeps the posts and
has dropped them is caught. A receipt goes after 30 days, or once its member leaves the
circle. Persona's `copies` does the same for this node's persona: `ASK` for its last record
and `PROFILES` for its profile, receipts under `hold.<peer>`, for 30 days. Both ask every
linked peer at once. A receipt is what a witness has seen, not proof it is the newest: no node
can show that no later rotation exists, only the latest valid log it holds.

**The shell knows nothing of personas.** A persona's key at an epoch is the node key, which
only the embedder sets, when it stands the node up, and only the page's crypto derives a key
from a seed. So the shell offers two things any app may use
([APPS](APPS.md#3-the-view-uihtml)): `keys`, the public node keys a view's seeds give, and `boot`, a restart of the browser as the
node a view's seed gives, which the user confirms. The shell keeps the seed with a note from
the app and hands the note back at the `boot` op after every boot. Everything persona is the
app's: the Persona view derives the persona id, the epoch's seed and the next key's hash from
the phrase (`phrase.js`, by WebCrypto, with the public keys asked of the shell), asks for the
boot with the note `[persona id][epoch][next]`, and the guest, handed the note, signs the
node's record if it is its to sign. The phrase lives in the view alone, while it is shown or
typed.

## Keeper mode

A keeper (`npm run keeper`, `node/keeper.mjs`) is a storage box for circles: an
always-on node with no page that joins circles like any member and keeps every member's data
whole. It is a witness in both senses: it keeps the logs and history to serve, and once it
knows a persona is at a later epoch it refuses anything new signed at an earlier one. It runs
the three bundles as they are, in the headless shell
(`node/shell.mjs`, `hostNode`): several apps with no head, each told the context as it
changes, and driven by the script through their `ui` op. Its store is seedkernel's `NodeFs`
on a directory (`--dir`, `keeper-data`). Its key is in a file (`--key`, `keeper.key`),
minted on its first start, and it is a persona of that key, as a browser with no phrase is,
which signs its profile with the nick `--nick` before it meets anyone. So after a restart
it is the same peer and the same persona, holding the same data. It writes nothing else.

Each app has a `keep` call, which only the script makes, never a view. The script calls the
three when it starts, before it meets anyone, then every minute (`--every`), and prints what
it holds when that changes:

| App | `keep` |
| --- | --- |
| Circles | Syncs every circle a linked peer lets it read where a lane differs from what it holds (`LIST`), asks peers for fresh knocks they hold for shared circles, and takes a circle it was let into, as every node does on meeting a peer. Answers the state the view draws, whose members the script hands on. |
| Persona | `{ op: "keep", ids }`: asks every linked peer for the newer records of each persona in `ids`, every member of every circle, so the keeper can serve logs to a member recovering on a new device. |
| Forum | Marks the node a keeper, syncs the whole of every circle space from then on (not ten newest threads), and catches up on each. Room spaces are skipped, on `keep`, on a push and on meeting a peer: a room is only where the keeper meets members. Answers what it holds of each space: the members' trees, one per author and key, the posts in them, and the images. |

**Joining** is the keeper's own, as anyone's: its operator starts it with a circle's code
(`--join`), which a member gave them, and it knocks, then and on every peer it meets until a
member lets it in from the circles view. The knock is kept on disk with the rest, so a
restart goes on asking. Nobody can put a keeper in a circle it was not started to ask for.
Once in, members tell it of what they write, as any member, and it syncs it, and catches up
from those it meets. Its reads name every tree it holds, 41 bytes each, and then only the lanes
its logs show to be behind, so they do not grow with the lanes it keeps (THREADSTORE.md,
Sync).

**A member's way back** is its own doing, with nothing pushed to it, and needs a surviving
witness: a linked peer or keeper that holds the lanes. A node that lost what it held (its
storage cleared, a new device under the same persona) still has its key, and so its identity.
Witnesses also bound freshness: they keep the newest log they have seen and refuse new content
from a retired key, though none can prove no later epoch exists elsewhere.
When its circles app meets a peer, it asks which circle lanes it may read; a keeper
in the circle answers with every one it holds, since the asker's key is a member's. Its
circles app syncs them, finds its own knock accepted, and takes the circle. The forum then
offers the circle's space, and opening it syncs from the keeper every thread this member
wrote in, so it can write on, and the newest as ever. Any member linked could answer the
same; the keeper is the one that always is. The keeper does the same for itself on a fresh
directory: its `keep` asks too.

## Departures from the designs

- **No trivial names.** The designs offer a key's hash as an id for nodes without personas.
  Here every node is a persona, one of its own key when it was booted from no phrase, so
  there is one kind of id and one service answers for all of them.

## Open questions

Each design keeps its own: [PERSONA](PERSONA.md#open-questions),
[CIRCLES](CIRCLES.md#open-questions), [FORUM](FORUM.md#open-questions),
[THREADSTORE](THREADSTORE.md#open-questions) and [BLOBSTORE](BLOBSTORE.md#open-questions).
