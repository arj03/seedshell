# Persona, circles and forum: using them, and how they are built

How to use persona, circles and forum and run a keeper; then how they are put together, and
the encodings their design documents ([PERSONA](PERSONA.md), [CIRCLES](CIRCLES.md),
[FORUM](FORUM.md)) left open. The designs say why; this says how. Section numbers (§) are
seedkernel's.

## Using them

**Persona.** Every browser is a persona. Without a phrase it is one of the browser's own key,
which works like any other, nick and all, and lasts as long as the browser keeps its key, but
nothing restores it anywhere else. For one that can be restored from a recovery phrase, open
the Persona app: **Create persona** shows a 12-word recovery phrase; write it down, then **I
wrote them down: use this persona**. A persona has a key of its own, which the browser can
only take by restarting: the view derives the key's seed from the phrase and asks the shell
to restart as the node that seed gives; the shell asks you, keeps the seed (never the
phrase) on the device, and reloads. The Persona app then signs the persona's first record.
Apps reading names through Persona know you by the persona id.

**The phrase is not a backup on its own.** It gives the persona's id and its keys, so a node
can check a log against it, but it does not hold the log or say which epoch is current.
Restoring a persona on a new device needs a surviving witness: a linked peer or keeper that
holds the persona's log, and for its profile and other app data, peers that hold those. With
no witness, only a persona never used elsewhere can be started from its phrase.

Peers and keepers are witnesses in both senses: they hold the log and history so a new device
can find the newest valid chain, and once they know a persona has moved to a later key they
refuse anything new signed by an older one. No one can prove a log is the latest; asking
witnesses is what bounds how stale it can be.

**Your nick.** Under **Your nick and picture**, type a nick, click the circle to pick a
picture (cut to a small square), and **Save**. The persona's key signs it and every peer you
meet keeps it, so the shell and every app, chat and jam among them, call you by it, and it
comes back on a new device from a peer that kept it, for a persona from a phrase. Creating a
persona from a phrase makes a new persona, which gets a nick of its own.

**When a browser loses its state**, or on a new device: link it first, in a room, to a
surviving witness, a peer or keeper that holds the persona's log; the phrase alone cannot
supply the log or tell which epoch is current. Then **Restore from phrase**, type the words
and **Continue**, which asks the linked peers where the persona is. Then either **Use it here
again** (the same key: this browser forgot it) or **Move it to this device**: the persona's
next key, which only the phrase can put in place, after which the old one counts for nothing.
The new node fetches the log from the witness and signs its record. The forum gets your own
posts back from the members who hold them, thread by thread. The Persona app then asks **Is
this your latest?**: it shows your posts in each app, what they say and when, and which peers
have the same. You can read meanwhile, but write nothing until you say yes, and on a new device
your own old posts and circles appear in the apps only then. If a newer post is missing, link to
a peer that has it first: what you wrote after the ones shown may otherwise be lost.

**When a device is stolen,** move the persona to another, as above, with **Move it to this
device**. Under **Is this your latest?**, untick the posts you did not write. They are gone for
everyone who learns of your new key, and the thief can write no more as you. You can only do it
then.

**When someone else may have your words,** they can take the persona over at any time, and
only closing it stops that. **Restore from phrase**, type the words, **Continue**, and press
**Close it for good** twice. The persona then counts for nothing for everyone who hears of it.
Create another, and tell those who know you.

**When two devices used the same key,** there may be two versions of your posts. Press **Move
to its next key**, or restore on a new device, and **Is this your latest?** lists both, with what
each says and who has it. Pick one, and everyone gets that one. Your posts come from the peers
linked, and from the browser if it had the persona already, so if only one device has them all,
move there, or with that one open.

**To use a persona on several devices,** do not type the phrase on each: give each a key of its
own. On the new one press **Add to a persona I have** and paste the persona id, which **Copy
persona id** gives on the main device. The browser restarts and shows a code. Link the two, in a
room, and type the code under **Your devices** on the main device, with a name for it. Both then
write as you, at the same time if you like, and peers see one person. The names are public.

- **If one is lost or stolen,** press **Retire** on the main device at once: it can write no
  more. **Is this your latest?** then asks which of its posts are yours, and what the thief wrote
  goes. You can add a new one **in place of** it, before or after.
- **If one is no longer used,** press **Retire** too, and keep all it wrote.
- **If the main one is lost or stolen,** press **Make this the main device** on another, or
  restore from the phrase on a new one. Under **Is this your latest?**, untick any change to
  **Your list of devices** that you did not make: a device the thief added goes, with all it
  wrote. A device made the main one is still listed by the key it had, which keeps what it
  wrote before: retire that one, as nothing uses its key any more.

**Circles.** Nobody is put in a circle: everyone asks. **Create** a circle, and give its
**code** (shown on the circle) to whoever should join, by any channel. They paste it under
**Join a circle** and **Ask to join**; their request reaches the members they are linked to,
and any member can **Accept** it. The one let in is told by a push and reads the circle from
then on. Removing works by rank, as Matrix's power levels: the owner names admins (**Make
admin**), an admin removes members and the owner anyone. **Kick** puts someone out until they
ask again and a member accepts; **Ban** keeps them out until the ban is lifted (**Unban**) by
whoever banned them or by the owner. [CIRCLES](CIRCLES.md) says why, and how close this
is to Matrix.

**Forum.** Pick a space: a room you are in (`#`) or a circle (`◯`). Its threads are a card
each; **New thread** starts one. A thread reads as a tree: **Reply** under a post answers it,
and the answer is drawn indented under it. A post may carry an image (📎) and emoji (😀),
and its author shows with their persona's nick and picture. Posts reach the space's members
as they are written, and a member coming online catches up from whoever is linked. A post's
image is fetched when it scrolls into view; until then, and while nobody who has it is
online, the post shows its thumbnail, which travels in the post.

**Who keeps what.** Everything is kept in the browser, and by the peers who hold it: the
Network tab says how much each app keeps here, and each app says who else keeps what.

- **Forum, Kept by** asks the members linked which posts in the space they hold, and
  remembers each answer with its time, for 30 days, so someone offline still shows. Your own
  posts get a badge: **Safe** with two copies elsewhere, **One copy**, or **Only here**. A
  copy of yours is checked by asking its holder for one of your posts, picked at random. The
  map under it shows whose posts each member keeps, and a row in red is kept nowhere but its
  author's device. **Keep** beside a member holds their posts in that space here, images and
  all, for whenever they need them back: a keeper for one person.
- **Persona, Who keeps your persona** asks the peers linked whether they hold your persona's
  history to its newest step, and your profile: those are the peers a new device restored
  from your phrase can get them back from, once it is linked to them.
- **Images** are kept whole by their poster, by keepers and by whoever keeps the poster's
  posts. Anyone else keeps the ones they looked at in a cache of at most 20 MB, the oldest
  going first, which counts as no copy.

## Threadstore and blobstore ship as one file each

Neither is an app. Each app that keeps lanes signs, syncs and serves them under its own label,
protocol and storage, because `identity/verify-hybrid` checks a signature only under the
calling slot's own scope (§12.2): a root circles signs verifies in circles alone. So
threadstore is carried by every such app: `assembly/threadstore/threadstore.js`, signed as it
is. Its posts name their bodies by hash, and the bodies are blobs, which blobstore
(`assembly/blobstore/blobs.js`) keeps, fetches and serves. An app names both in its
`app.json`, after guest-lib's prelude, which the builder puts in front, so every app on
them signs the same bytes:

```json
"guest": [
  "../guest-lib/persona-names.js", "../threadstore/threadstore.js", "../threadstore/restore.js",
  "../blobstore/blobs.js",
  "guest.js"
]
```

They are plain JavaScript over the host's `crypto/sha256`, `identity` and `fs`. Their helpers
are the prelude's: `browser/bytes.js` (`toHex`, `fromHex`, `concat`) and guest-lib's `base.js`
(integers as bytes, a reader, the app's fs, SHA-256), behind seedkernel's op-frame
(`utf8Encode`). [THREADSTORE](THREADSTORE.md) has threadstore's rules, formats, storage and
interface, and [BLOBSTORE](BLOBSTORE.md) blobstore's. Their tests run them in-process
(`test/guest-harness.mjs`), beside each in `assembly/`.
An app hands each the peers' frames that name it (The wire).

`names` answers who signs: `personaNames()` (`guest-lib/persona-names.js`) asks the persona app
in JSON, so persona must be installed beside an app on threadstore. A root names its key by
`ref`: the epoch of a persona's main key, or the start of the hash of a device key's request
(PERSONA.md, Several devices). Its `idOf`, `keys`, `version` and `profiles` are for the apps;
threadstore asks `self`, `keyOf`, `admit` and `standing`, and restore.js `mine`, `kept` and
`found`. Every node is a persona, or one of its devices: one booted from a phrase, or else a
persona of its own key (The bundles).

## The wire

**A read is the transport's request and reply.** A request waits in the asking guest for
the peer's reply, which goes back to it alone; the shell hands a view only the answer to a
one-way frame ([APPS](APPS.md#2-the-guest-the-apps-behaviour)). So every entrypoint of
persona, circles and forum defers (`guest.defer`, which sets `__deferred`, §12.2), letting
a peer's own request in while one of this node's waits, and the driver locks each tree, so
syncs that interleave never commit over each other. A peer that does not run the app
answers its requests with nothing, at once, so an app asks every linked peer without first
learning which run it. One that never answers is given up on after 4 seconds
(`REQUEST_MS`, browser/peers.js), less than the 5 a guest's call may take, so it costs the
app that answer and not the call.

Every frame under an app's protocol is a message (`toJson`) whose key names the part it is
for, so the parts share the protocol knowing nothing of each other but their names:
`{ threadstore: frame }` carries threadstore's READ, LIST, OLDER and the one-way PUSH
(THREADSTORE.md, Requests), and `{ blobs: frame }` blobstore's BLOBS, for bodies and images
alike (BLOBSTORE.md). Each app routes them in its `guest.peer`, and the drivers send by the
`send` it gives them (`sendAs`). Circles adds two messages of its own:

```
{ knock }                one-way: a request to join, to members, the knock as its bytes
{ knocks: [id hex] }     one-way: the knocks you hold for our circles, but these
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
| Persona record | body `[2][0 u32][recovery key 1984][node key 1984]` for record 0, and `[2][n u32][persona id 32][node key 1984]` for any other, then the hybrid signature of the recovery key and of the node key, each over `"persona-record-v2\0" ‖ body`. A record with no recovery key, or no node key, has no signature of it. Persona id `SHA-256("persona-id-v2\0" ‖ record 0 body)`. |
| Phrase | 12 BIP-39 English words (128 bits and a checksum). Root: PBKDF2-HMAC-SHA256, 600,000 rounds, salt `"persona-phrase-v1\0"`. `seed_R = SHA-256("persona-recovery-v1\0" ‖ root)` and `seed_n = SHA-256("persona-seed-v1\0" ‖ root ‖ n u32)`; the recovery key is seedkernel's `deriveNodeKey(seed_R)`, and the node key `deriveNodeKey(seed_n)`. |
| Persona requests | `{ ask: [{ id, count, last }] }`, an id zero for the peer's own → for each `{ id, count, records }` or null; one-way `{ push: { id, records } }` (PERSONA.md). A main device's `{ join: id }` → the asked node's request to be a device of that persona, or nothing. A persona of a node's own key is record 0 with a recovery key of zero, so it never moves. |
| Persona devices | a request: `[persona id 32][node key 1984][ref 8]`, the ref the main key takes over or zeros, then the hybrid signature over `"persona-device-v1\0" ‖ body`. The list: a threadstore post of kind 1 under `profiles`, in the main key's tree, its body a blob: `[{ name, requests }]` in JSON with bytes, its parent the one it replaces; a device whose last request is the main key's is retired. A device key's `ref`: the first 8 bytes of `SHA-256("persona-device-v1\0" ‖ body)`, the top bit set. |
| Persona profile | a threadstore post in the persona's tree under the context `profiles`, its body a blob: `[n u8][nick, UTF-8, ≤ 32 characters][picture, a JPEG ≤ 16 KB, or none]`. Its parent is the one it replaces, which counts no more. |
| Service calls | JSON, with ids and peer keys in hex, and node keys and pictures as bytes. Persona: `self`, `keyOf`, `admit`, `standing`, `mine`, `kept`, `found`, `idOf`, `fetch`, `keys`, `version`, `profiles` (persona-app/guest.js); it claims the shell's `names` service too, which the shell asks at `onHost` `names` for the context's nicks. Circles: `circles`, `members`, `isMember`, `version` (circles-app/guest.js). |
| Persona boot note | `[persona id 32][epoch u32][how u8][n u32][record n bytes]`, `how` 0 for a new persona, 1 for **Use it here again** and 2 for its next key, and the record the recovery key signed; the epoch `0xffffffff` and no record for one that is to be a device; kept by the shell with the seed and handed back at the `boot` op. |
| Circle posts | In the thread whose id is the circle id, in each writer's lane. List (kind 0, owner only, its parent the one it replaces): `[3][name len u8][name][admins u16][ids][secret 16]`; the circle's code is its id and that secret. Accept (1): the knock. Kick (2) and ban (3): `[target 32][n u16][knock ids][m u16][the target's accept post ids]`. Unban (4): `[n u16][the target's knock ids]`, its parent the ban's link. |
| Knock | `[3][circle 32][joiner id 32][ref 8][expires u32][nonce 16][proof 32]`, then the hybrid signature of the joiner's key that `ref` names over `"circles-knock-v3\0" ‖ those 125 bytes`. Its id is SHA-256 of the 125 bytes; `expires` is Unix seconds, at most seven days ahead; `proof` is `H("circles-code-v1\0" ‖ secret ‖ joiner id)`. |
| Forum space | the threadstore context: `[1][room id 32]` or `[2][circle id 32]`. Kinds: 5 starts a thread, 0 replies, 1 edits and 2 deletes a post of the same author, linked as its parent; an edit's body is the post's new text (a start's, title and text). A body is UTF-8 text, then, when the post shows an image, a zero byte and `[1][image hash 32][size u32][thumbnail]`, the thumbnail a JPEG of at most 8 KB or nothing. The body is a blob of the space, named by the post's hash of it, and the image, a JPEG of at most 256 KB, is another, fetched only when shown. |

The KDF is PBKDF2 because WebCrypto has it on every platform the phrase is typed on, and the
host's crypto has no Argon2.

## The bundles

**Persona** (`persona-app/guest.js`) keeps each persona's log under `log.<id>`, checks every
record when it arrives (index, id, and the signatures of the recovery key record 0 names and
of the key it names), and indexes which logs name which peer key. A second valid record at an
index it holds, with another body, is a fork: the log is frozen at the record before, and both
are kept as the proof. A frozen persona counts for nothing, as a closed one does. One with the
same body is the same record signed again (signing is randomized), as a node whose storage was
cleared signs its record before it links, and the copy held stands.
One persona's records are taken one answer at a time, since several peers may answer at
once. Its
service (`onApp`) answers `self`, `keyOf`, `admit`, `after`, `devices`, `idOf`, `fetch`, `keys`,
`version` and `profiles`.
The shell hands it the note its view kept with the boot seed at `onHost` (`boot`), once after
install and before the context, and it answers where the node stands: current, waiting for the
log, asking to be a device, rotated away, frozen, closed, or refused, with the reason. The note
carries the node's record as the recovery key signed it, which the guest signs too once it
holds the log up to there. The note is empty when
the node's key is its own, and the guest then signs record 0 of a persona of that key, so it
never makes one it must drop. Every entrypoint defers, so two nodes asking each other at once do
not each hold their realm and wait out the deadline.

A persona's **profile**, its nick and picture, is a threadstore tree under `profiles`, its body
a blob; the last counts (PERSONA.md, The profile). The list of its devices is another post
there, and is read again after each sync. A node takes the profile trees of its own persona, a
linked peer's or a contact's, those an app or a keeper asked for, and those it holds already
(`accepts`); any other a peer offers is refused, so a peer cannot fill a node with personas it
minted. A profile signed here is pushed to the linked peers, one asked for and not held is
synced from them, and this node's own persona's is signed again by a new key as every post is
(PERSONA.md, The cutover). The guest claims the shell's `names` service too: the shell asks it
at `onHost` `names`, and it answers each persona's current keys with its nick, which the shell
puts in every app's context. Circles and forum ask the `profiles` call for their views' names
and pictures.

**Circles** (`circles-app/guest.js`) keeps the circles it is in under `c.<circle>`, its own knock
while it waits under `j.<circle>`, and knocks peers sent it under `k.<circle>.<knock id>`. It
computes a circle's members from every post in every writer's lane, by CIRCLES.md's rule:
first the admins, judging the owner's own kicks and bans alone, then everyone, with ranks;
then local exclusions (`e.<id>`). Each knock is checked once against the key of its joiner's it
names, which the names fetch from a linked peer if need be, and the result kept until the
names move. A circle's context is its id, and its lanes and the bodies they name (blobs, kept for
good) are served only to a member's current keys. Who is in depends on every post, so every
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
first post; one with only some of their threads, or only a lane's end, is no copy. A holder of
all of this node's own posts is asked for one body of them, picked at random, as a blob
(`proves`), so a holder that says it keeps the posts and has dropped them is caught. A receipt
goes after 30 days, or once its member leaves the circle. Persona's `copies` does the same for
this node's persona: `ask` for its last record and `LIST` for its profile, receipts under
`hold.<peer>`, for 30 days. Both ask every linked peer at once. A receipt is what a witness
says it has, not proof it is the newest: no node can show that no later rotation exists, only
the latest valid log it holds.

**The shell knows nothing of personas.** A persona's key at an epoch is the node key, which
only the embedder sets, when it stands the node up, and only the page's crypto derives a key
from a seed. So the shell offers three things any app may use
([APPS](APPS.md#3-the-view-uihtml)): `keys`, the public node keys a view's seeds give; `sign`,
a signature by the key a view's seed gives, under the app's own scope; and `boot`, a restart of
the browser as the node a view's seed gives, which the user confirms. The shell keeps the seed
with a note from the app and hands the note back at the `boot` op after every boot. Everything
persona is the app's: the Persona view derives the persona id, the epoch's seed and its record
from the phrase (`phrase.js`, by WebCrypto, with the public keys asked of the shell), has the
shell sign the record with the recovery key, asks for the boot with the note `[persona id]
[epoch][how][record]`, and the guest, handed the note, signs the record too if it names
the node's key. The phrase and the recovery key live in the view alone, while the phrase is
shown or typed.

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

```sh
npm run keeper -- --relay ws://<relay key>.<secret>@localhost:8080 --room <room> --join <circle code>
                  [--join <another code>]... [--dir keeper-data]
                  [--key keeper.key] [--nick keeper] [--every 60]
```

It runs `bundle/persona.skb`, `circles.skb` and `forum.skb`, so build first. It catches up
when it starts and every `--every` seconds, printing what it holds:

```
holds 1 circle(s), 3 member(s), 2 forum tree(s), 14 post(s), 1 image(s)
```

**Having it keep a circle.** Copy the circle's code from **Circles** and start the keeper with
`--join <code>`; it asks to join, as anyone does. Join the keeper's room in the shell, so the
two link, and **Accept** its request on the circle. Its request is kept on disk with the rest,
so a keeper restarted before anyone accepts goes on asking; a later `--join` adds another
circle. Once in, members push to it as they write, and it hands a knock left with it to the
members that link later, for the week the knock lasts. A member whose browser was cleared, or
who restores a persona on a new device, gets the circle, its forum and their own posts back from
the keeper alone, once linked to it: each node asks the peers it links to which circles it
may read, and they answer only with its own.

Each app has a `keep` call, which only the script makes, never a view. The script calls the
three when it starts, before it meets anyone, then every minute (`--every`), and prints what
it holds when that changes:

| App | `keep` |
| --- | --- |
| Circles | Syncs every circle a linked peer lets it read where a lane differs from what it holds (`LIST`), asks peers for fresh knocks they hold for shared circles, and takes a circle it was let into, as every node does on meeting a peer. Answers the state the view draws, whose members the script hands on. |
| Persona | `{ op: "keep", ids }`: asks every linked peer for the newer records of each persona in `ids`, every member of every circle, and for what is new of their profiles, so the keeper can serve both to a member recovering on a new device. |
| Forum | Marks the node a keeper, syncs the whole of every circle space from then on (not ten newest threads), and catches up on each. Room spaces are skipped, on `keep`, on a push and on meeting a peer: a room is only where the keeper meets members. Answers what it holds of each space: the members' trees, one per author and key, the posts in them, and the images. |

**Joining** is the keeper's own, as anyone's: its operator starts it with a circle's code
(`--join`), which a member gave them, and it knocks, then and on every peer it meets until a
member lets it in from the circles view. The knock is kept on disk with the rest, so a
restart goes on asking. Nobody can put a keeper in a circle it was not started to ask for.
Once in, members tell it of what they write, as any member, and it syncs it, and catches up
from those it meets. Its reads name every tree it holds, 44 bytes each, and then only the
lanes its logs show to be behind, so they do not grow with the lanes it keeps (THREADSTORE.md,
Requests).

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

## Open questions

Each design keeps its own: [PERSONA](PERSONA.md#open-questions),
[CIRCLES](CIRCLES.md#open-questions), [FORUM](FORUM.md#open-questions),
[THREADSTORE](THREADSTORE.md#open-questions) and [BLOBSTORE](BLOBSTORE.md#open-questions).
[CIRCLE-STATE](CIRCLE-STATE.md) is a whole design not built yet: how a circle's members know
how far the others have got.

## Troubleshooting

- **The forum shows no circles.** Install Circles, and be in a circle: ask to join with its
  code, and have a member you are linked to accept.
- **Nobody sees my request to join.** It reaches only the members you are linked to now or
  link to later: join a room with one of them. A member who holds you in already drops it.
- **A circle member shows `key not known yet`.** A member's persona comes from a linked peer
  that has its log; link to the member, or to whoever let them in.
- **Persona says the log is not here yet.** A new device needs the persona's log from a
  peer that holds it: join a room with someone who has met the persona.
- **Persona says this key no longer counts.** The persona has moved on to another device's
  key. Press **Use it here as a device** to go on beside it, or with the phrase **Make this the
  main device**, linked to a peer that holds the log; or forget it on this device.
- **The main device does not find the code.** Link the two first: the one that shows the code
  answers only a peer linked to it.
- **Using a persona does not restart the browser.** The shell asks before it restarts:
  look for its dialog. When it does not restart, the Persona view says why.
- **A cleared browser does not get its circle back from the keeper.** Its Circles app asks
  each peer it links to which circles it is in: check both are in the same room on the same
  relay, that the browser has the same key as before (a persona's, or its own), and that the
  keeper asked to join the circle (`--join`) and a member accepted it (it prints
  `holds 1 circle(s)` and up once it is in).
