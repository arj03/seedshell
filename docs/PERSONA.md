# Persona: a name that outlives keys

Persona gives a node an id that outlives its keys. A persona is a sequence of node keys, one
per epoch, all derived from one recovery phrase. Each is put in place by a record that the
phrase's **recovery key** signs, and that key is kept on no node, so only the phrase can move
the persona to a new key, and no node key, stolen or not, can. The persona bundle keeps and
serves the signed logs that say this, and answers other apps which key a persona had and which
persona a key belongs to. What an attacker can do is under [Threat model](#threat-model).

## The model

- A **node key** is what seedkernel calls a node's identity: an Ed25519 key, which is its
  peer id, and its ML-DSA-65 half. Nothing revokes or recovers it: a lost or leaked seed is a
  lost identity, and anything that names the key loses it too.
- A **persona** names one node key at a time. Its id is the hash of its first record, so it
  stays the same as its keys change.
- The **recovery key** is the persona's authority: a key derived from the phrase, named in
  record 0 and so fixed by the persona id, which signs every record. It is derived only while
  the phrase is typed, and kept on no node.
- A **record** names one node key, and is signed by the recovery key and by the key it names.
  Record 0, the **inception**, starts a persona; each later record is a **rotation**.
- A persona's **log** is its records in order. Each record checks on its own against record
  0's recovery key, so a node needs only record 0 and the newest; the records between are
  history, fetched when something signed at an older epoch has to be checked, and kept whole
  by keepers. Any holder can serve any of them.
- The **epoch** is the number of rotations: epoch e's key is the one record e names.
- The **recovery phrase** gives the recovery key and the seed of every epoch's key, one way
  only. A node holds only its own epoch's seed, and the phrase is kept on no node.
- **Peers hold the rest.** The phrase gives the persona's id and keys, but not which epoch is
  current or anything the persona wrote: a new device gets those from linked peers and keepers.
  Freshness is witnessed, never proven: a node knows only the newest record it has seen.
- **A retired key cannot add.** Once a node knows a later epoch, it refuses anything new signed
  at an earlier one, whoever delivers it (What a stolen key signed). Apps ask the persona
  service's `admit(id, epoch)` before taking a new object.

**A node key is never an authority.** Only the recovery key moves the persona, so a node key,
current or retired, can sign no record that counts, however it leaked. In KERI each rotation is
signed by keys that are then in use, which could later sign a second version of it, so each
KERI validator keeps the version it saw first. Here a second version needs the phrase, and
freezes the persona.

**Every node is a persona.** A node booted from a phrase is that phrase's persona at an epoch,
and signs its record. A node booted from no phrase is a persona of its own key that cannot
rotate, so the app should offer a phrase; one taken later is a new persona.

**One node key, one persona.** A persona may have several devices, each with a node key of its
own (Several devices, below). What follows here is about its main key, the one its log names. A
persona is the same everywhere it is used, so two apps that both see it can tell; two unlinked
names are two personas.

## Keys from the phrase

A phrase is 12 BIP-39 English words: 128 bits and a 4-bit checksum, so a mistyped word is
caught before it derives some other persona.

```
root    = PBKDF2-HMAC-SHA256(phrase, salt "persona-phrase-v1\0", 600,000 rounds)
seed_R  = SHA-256("persona-recovery-v1\0" ‖ root)        the recovery key's seed
R       = the hybrid key seedkernel derives from seed_R
seed_n  = SHA-256("persona-seed-v1\0" ‖ root ‖ n u32)       the node's master seed at epoch n
K_n     = the node key seedkernel derives from seed_n       Ed25519, and its ML-DSA-65 half from that
```

- **A node holds only its own seed.** The hash is one way, so `seed_n` gives neither another
  epoch's nor `seed_R`. Only the bundle's view ever sees the phrase; the guest never does.
- **The recovery key exists only while the phrase is typed.** The view derives `seed_R`, has
  the record signed with it, and forgets both.
- **Every key follows from the phrase** before any node holds it, since seedkernel derives the
  ML-DSA half from the Ed25519 seed. So record 0's body, and with it the persona id, comes from
  the phrase alone.
- **The KDF is slow,** because a phrase is guessable in a way a random seed is not.

## Records

```
record 0    [2][0 u32][recovery key 1,984][node key 1,984]
record n    [2][n u32][persona id 32][node key 1,984]
            ‖ hybrid signature 3,373 by the recovery key, over "persona-record-v2\0" ‖ the body
            ‖ hybrid signature 3,373 by the node key it names, over the same
persona id  SHA-256("persona-id-v2\0" ‖ body of record 0)
```

Record 0 is about 10.7 KB and each later one about 8.8 KB. A persona with no phrase has a
recovery key of zero, and no recovery signature. A record whose node key is zero **closes** the
persona, and has no node key's signature: no record after it counts.

**Checking a log** is the same for every record. Record 0 must hash to the persona id, and
gives the recovery key. Record n > 0 must name the persona and come after the newest record
held. Both signatures must verify, both halves of each, since a log must outlast Ed25519. The
recovery key's is the right to rotate; the node key's proves possession, so nobody can name
another node's key as theirs. Each binds its two halves, so the record fixes which ML-DSA key
belongs to the peer id, which seedkernel does not gossip.

**A log cannot fork honestly.** The phrase gives the same body for an index every time, so
two different records at one index prove the recovery key leaked: the persona is **frozen** at
the record before, and the second is kept as proof. Records compare by body, as signing is
randomized. A frozen persona counts for nothing, as a closed one does: none of its keys is
current, though each still checks what it signed.

**Rotating:**
1. On the new device, the phrase gives the persona id, and the log, fetched from a surviving
   peer or keeper that the device is linked to, gives the current epoch n − 1. With no such
   witness the device waits and cannot rotate.
2. The view, while the phrase is typed, has record n signed with the recovery key, and the
   new node boots with `seed_n`, the record in its boot note.
3. Its persona bundle signs the record with its own key, and pushes it to the peers linked.
4. It fetches back what the persona wrote, and signs nothing more until the user, shown the
   newest posts found and who has the same, says they are the latest, but for any they leave
   out.
5. Peers that learn of the rotation retire the old epoch: they refuse anything new signed at
   it, and keep what it signed before as history.

A planned move to a new device is the same steps, and so is a routine rotation that only
limits how long one key is in use.

**A restored persona is confirmed first.** A node restored from the phrase, under the same key
or the next, has only what the peers it meets hold, and nobody can prove that is all. A peer
that is behind would have it write on from an old copy, or start over from one under the new
key, and the later posts would be lost. So the Persona app asks first. For each app and
context it shows when the newest post found was, and which peers have the same, an older copy,
or more than could be fetched. The user knows when they last wrote, which no peer does.

**Which of these is it?** One of three:

1. **The same key again,** on a device that forgot it: the user confirms, and goes on.
2. **The next key,** the old device lost: the user confirms, and each app signs what they
   wrote again under the new key. Nothing an earlier key signed counts after that.
3. **The next key, and an attacker had the old one:** the same, but the user first unticks
   the posts that are not theirs, and those go for everyone who learns of the new key.

**The posts are listed as their app and time,** last signed first, as a post's time is only
its writer's word. Nothing the attacker did has to be undone by hand: an admin they made in
a circle is one no more. It is done once, as the new key's first act, and an attacker's post
found later can only be deleted. Where the user leaves a post out, one of their own that is
not here yet goes too, so the app says when some are missing.

**A fork is two versions, and one is kept.** Where one key wrote on two devices while apart,
each peer keeps the version it met first and refuses the other, and a new node gets that of
the peer it meets first. The app says when a peer has another version, also one of the same
length, and offers it: **Use Bob's version**. The browser then restarts, and as each app meets
Bob, his copy of the user's posts replaces the one here, whoever is met before him. Nothing is
signed yet, so the user may go back and forth. Until all of Bob's version is here the app says
that it waits for him, and the user can keep the one here, but not confirm.

Once they confirm under a new key, that version is everybody's. The two are not put together.
On the same key a fork stays, since neither side's peers take the other's, so the user then
moves to the next one. The choice is kept in the boot note, so it comes along: the peer, and
in which apps and contexts it had another version.

Until they confirm it, the service says `held` with this node's key, and threadstore signs
nothing in any app: reading works, and writing is refused with the reason. It holds only after
**Restore from phrase**, which the boot note says: not for a new persona, the browser's own
key, or a restart.

**The recovery key need not come from the phrase:** record 0 can name the key of a spare
device kept for this. **If the phrase is lost** the persona can no longer rotate, so the user
starts a new one while the device still works.

## From a key to its persona

The tie runs one way: a log names node keys, and a node key knows nothing of its persona. The
transport authenticates only the node key, so which persona a peer is acting as is asked of
the persona service.

- **`idOf(peer key)` answers only when exactly one known persona names the key, in its log or
  its list of devices, and names it as current.** After a rotation the old key is nobody, so a
  stolen old device is nobody. Nodes that have not seen the rotation still answer for it, until
  they do.
- **Two logs naming one node key, at any epoch, are a fault.** The service keeps both and
  answers neither persona for that key. A persona that still has the key as current rotates
  away from it, as for a stolen key. `keyOf` still answers by epoch, so what each signed in
  the past still checks.
- **A node refuses** to start or rotate a persona to a key that a log it holds already names.

A node finds the fault only if it sees both logs, so the rule makes misuse provable, not
impossible.

## What a stolen key signed

A rotation does not say which of the old key's signatures were honest, and nothing can prove
when the old key signed. So the line is drawn at admission, by every node that has learned
the rotation:

- **No retired epoch makes new state.** A signed object names the epoch whose key signed it,
  and `keyOf(id, epoch)` gives that key for checking history. A new tree, post, profile, knock
  or other record at an earlier epoch than the author's known current one is refused,
  whoever delivers it.
- **The new key says what is the persona's.** It signs again the posts the user takes as
  theirs, and no tree of an earlier key counts after that (THREADSTORE.md, Keys and trees).
- **A node that has not learned of the rotation cannot refuse; once it learns, it does.**

The line is not in the rotation record, which would then grow with every app and tell anyone
who fetches the log which apps the persona uses.

## Threat model

**Whoever holds the recovery key owns the persona,** so the phrase is the one thing to guard.
Any node key can leak, current or retired, and the owner wins the persona back by rotating: a
node key signs no record that counts, and a node that knows a later epoch refuses anything new
signed at an earlier one (What a stolen key signed).

**An attacker with a node key** is the persona until the owner rotates, on every node that has
not heard of it yet. It can post, edit and delete in every app, and act in circles with the
persona's rank. Leaving its posts out at the rotation undoes all of that, as long as holders
still keep what it removed (below). What stays done:

- **What it read.** Nothing is encrypted, so it had all the device held, and all the persona's
  circles serve it.
- **The impersonation,** until each node hears of the rotation, and what others did meanwhile
  in reply.
- **A removal no holder keeps any more.**

**In a circle,** letting someone in is a post like any other, and leaving the accept out puts
them out again. What they read they keep, but the attacker could read it anyway. The one
difference is that it can spread: whoever the attacker lets in can let in others, before the
rotation. An accept counts only while its writer is in (CIRCLES.md), so those fall out with
the first, unless a member accepted them too; the member list is still worth a look after a
theft.

**An attacker with the recovery key** owns the persona for good: it can rotate before the owner
and leave out everything the owner wrote. The owner can only close the persona, by a record
naming no node key, and start a new one. A spare device that holds the recovery key is worth
the same.

**A peer or keeper** holds no secret. It can withhold or serve stale copies, which changes
nothing while one honest peer has the data, but it cannot forge a record or a post, or roll
back what a node holds. Where it can hurt: a restore that meets only peers that are behind,
which is why the app shows times and asks; and a node whose every peer is the attacker's never
hears of a rotation.

### Keeping what a removal drops

**As long as nodes keep data, what an attacker can do is limited.** A deletion, a kick, a post
left out: any of them may be an attacker's, and can be undone only while some node still has
the bytes. So a node that stops counting something because of a removal stops showing it, but
**keeps it for a span of its own** before it deletes it: a week on a phone, say, and months on
a keeper. It still serves it to the author's current key, so a restore gets it back with the
rest, and once the rotation undoes the removal it counts again and is served to anyone. This
covers a forum deletion's bodies and images, the trees of an earlier key, the posts a new key
leaves out, and what an app would drop of a removed member.

It costs storage, also for what an attacker writes, and a real deletion stays on some disks
that long. Nothing a key signs can shorten it, as an attacker would sign that too; a node's own
local exclusion still drops at once. **A keeper of one's own is optional:** a holder its owner
can count on, keeping for as long as they set, which a restore goes to first.

### Known gaps

- **Every node fetches and keeps whole logs,** though each record checks on its own, and takes
  a record only right after the last it holds.
- **No node keeps what a removal drops yet.** Forum drops a deletion's bodies as it arrives.

## The profile

A persona has a **nick and a small picture**, which people and apps know it by. The shell
has no nicks of its own and asks the bundle's `names` service, so a nick is the persona's and
the same in every app on every node that holds it.

A profile is a **threadstore post** in its persona's own tree under the context `profiles`
(THREADSTORE.md), signed as any tree is, by the persona's key at that epoch. Its body is a
blob (BLOBSTORE.md): `[n u8][nick, UTF-8][picture, a JPEG or nothing]`.

- **The newest counts,** whichever of the persona's devices posted it, but nothing of a key
  once a later one of the same device has posted, so a rotation outranks whatever the old key
  signs. Once a persona has moved to a node's key, that node posts its newest profile again in
  the new tree, which also tells its peers of the move.
- **A nick is at most 32 characters,** and a picture a JPEG of at most 16 KB, cut down by the
  view.
- **A node keeps only the profile trees it has a reason to:** its own persona's, a linked
  peer's or a contact's, one an app asked for (`profiles`) or a keeper (`keep`), and one it
  holds already. Persona knows no app: circles and forum ask for the profiles of the members
  and authors they draw, and that is the reason. Any other tree a peer offers is refused
  (threadstore's `accepts`), so a peer cannot fill a node with personas it minted.
- **A profile asked for and not held** is synced from the linked peers, the first time it is
  asked for. A node whose storage was cleared, or a new device restored from the phrase, gets
  its own profile back from a peer it meets that kept it.
- **A persona of a node's own key has one too,** signed, kept and served as any other's. It
  lasts as long as the key: no phrase restores it.
- **It is the persona's word,** not proof: anyone can call themselves anything, and the id is
  what names them.

## Requests

Under the `persona` protocol, by the transport's request and reply, beside threadstore's and
blobstore's for the profiles; anyone linked may ask, since a log and a profile hold nothing
private. The logs cannot be threadstore's, which checks every root by the key a log gives,
so they have two messages of their own. Every frame is a message in JSON with bytes
(`toJson`, browser/bytes.js) that names its part by its key, threadstore's
`{ threadstore: frame }` and blobstore's `{ blobs: frame }` among them:

```
{ ask: { id, from } }                 id 32 bytes, zero: the asked node's own
  → {} nothing known | { id, from, records: [record bytes] }
{ push: { id, from, records } }       one-way: a rotation
{ join: id }                          → the asked node's request to be a device of persona id,
                                        or nothing
```

- **Each peer newly linked** is asked for this node's own log, to catch up or learn it moved
  on, for its own log, so its profile is taken as a linked peer's, and for what is new of the
  profiles kept here. One that pushes its profile and is not known, as it got Persona after it
  was linked, is asked for its own log then.
- **A log is fetched** when an app asks for it (`fetch`), when a profile tree comes of a
  persona whose key is not held, and from where the log held ends when a rotation is pushed
  past it.
- **A rotation is pushed** to the peers linked when it is signed, and taken only of a log
  held: a push of any other is dropped, so a peer cannot fill a node with personas it minted.

## Storage

In the bundle's own `fs` scope:

| Key | |
| --- | --- |
| `log.<persona id>` | the log: its records end to end, each `[length u32][record]` |
| `fork.<persona id>` | `[index u32][record]`: where the persona froze, and the second record that proves the fork |
| `t.`, `tl.`, `d.`, `x.`, `xc.`, `xu.` | threadstore's and blobstore's, for the profiles |
| `leftout` | the ids of the posts left out, in JSON, once the user has confirmed a restored persona's latest |
| `hold.<peer key>` | `{ at, log: "current" \| "older" \| null, profile }`: what a peer last said it holds of this node's persona |

A `hold.` receipt is written each time the view asks who keeps this node's persona: every
linked peer is asked for the log's last record (`ask`) and what it holds of the profiles
(threadstore's `LIST`). A
receipt shows a peer offline as of when it last answered, and goes after 30 days, so a peer
gone for good stops counting. It is evidence of at least the record it named, not that no
newer one exists elsewhere.

## The service

Other apps ask at `onApp`, in JSON with ids and peer keys in hex, and node keys and pictures
as their bytes (`toJson`, browser/bytes.js). Reads, but for `compared`:

| Call | Answer |
| --- | --- |
| `self()` | what this node signs as: `id`, `ref` and `key`; `held`: why no app may sign yet, or null; `leftOut`: the ids of the posts the user left out; and `use`: while `held`, the peer whose version of the posts the user chose. Null where its key is no persona's current one |
| `keyOf(id, ref?)` | the node key of the persona's that `ref` names, by default its current main one, with its `ref` |
| `compared(app, context, peer, theirs, mine, other, at, posts, whole)` | keeps what an app found a peer to have of a restored persona's posts, for the view |
| `admit(id, ref)` | true if that key is its main one or a listed device's now, false if not, null if its log, or the list with that key, is not held here |
| `after(id, a, b)` | whether key `a` took the place of key `b`: a later one of the same device |
| `devices()` | the refs of the keys each persona lists for its devices |
| `idOf(peer key)` | the persona whose current node key has this Ed25519 half, under the rules above |
| `version()` | a count that moves whenever this node learns a record; it starts anywhere when persona starts |
| `fetch(id?, ref?, peer)` | fetches and checks a persona's log from a linked peer, or with no id the peer's own, and the list of its devices where the log does not name the key; and answers the current main key |
| `keys(id)` | every node key the persona has had, with its `ref` and whether it is `current` |
| `profiles(ids)` | the profiles of these personas: nick and picture, fetched from linked peers when not held |

- **Live and past questions use different calls.** `idOf` answers only for a current key: the
  question for a peer on a live link. Something signed earlier, under a key since rotated, is
  checked by its `ref` with `keyOf`, or against `keys`. `admit(id, ref)` is the admission check
  for new objects: true when that key is current, false when it is not (a retired key, or a
  future one), and null when it is not known here.
- **An app checks its own signatures.** What an app signs is signed by the node key under the
  app's own scope, so the app checks it with its own `identity/verify-hybrid` against the key
  `keyOf` gives.
- **Changes are the bundle's own.** Records and profiles are signed at `onHost`, from its
  view (`status`, `find`, `profile`, `copies`, `confirm`, `use`, `add`, `remove`, `close`) or
  the operator (`keep`, which fetches the logs and profiles of the given personas, to hold and
  serve). No app call reaches them.

## On seedkernel and seedshell

| Need | seedkernel / seedshell |
| --- | --- |
| Sign records | the node key's half: `identity/sign-hybrid` under the bundle's scope, on the node the record names. The recovery key's half: the shell's `sign`, with a seed the view gives, under the same scope, as it derives keys from one for `keys` |
| Verify records | `identity/verify-hybrid` under the same scope, so only this bundle can, and other apps ask it |
| Profiles | threadstore and blobstore, under the bundle's scope and protocol |
| A node's own key | `identity/hybrid-key` |
| Ids and key hashes | `crypto/sha256` |
| Storage | `fs/*`, scoped to the bundle |
| Requests | a `persona` protocol, answered at `onPeer` |
| The service | a `persona` service at `onApp`, and `names` for the shell at `onHost` |
| Boot from the phrase | the view derives `seed_n` and asks seedshell to boot from it (`boot`); the shell passes `deriveNodeKey(seed_n)` as the node's `identity`, and keeps the seed on the device with the note, which carries the record the recovery key signed |

The bundle needs `identity`, `fs` and `_net`, all of which seedshell grants. Seedkernel needs
no change for personas: a node signs with its own key, and the shell signs for the view with
seedkernel's own identity service.

## Several devices

Everything names the persona's id and not its key, so a persona can have a list of devices,
each with a key of its own. The list is a post in the persona's public tree, as its profile is,
signed by its main key, the one from the phrase, and the newest one counts. Each device writes
its own trees, which threadstore keeps side by side, so two that write at once make no fork.

A circle of devices looks tempting, as circles have members, admins and an owner already. But
Ann would then be a circle inside her friends' circle, and that raises questions:

- If Ann is an admin there, is her phone one too?
- If her phone bans someone and she then removes the phone, does the ban still count?
- If two friends hold different versions of Ann's circle, who do they each think is in theirs?

With a flat list none of these come up. The friends' circle has one member, Ann, whichever
device she uses, and what any of them signs is Ann's. So the list holds devices only, never a
persona or a circle.

**This changes nothing in the threat model.** The main key is a node key like any other: it
keeps the list, and only the recovery key moves it. The list is a post, so what an attacker
with the main key does to it goes with its other posts when the user moves the persona to its
next key, on any device: the newest list left then counts. A stolen device that is not the main
one is only a stolen node key.

**Each device looks after its own history.** A device that changes its key signs its own posts
again under the new one, but for those the user leaves out, as a persona that moves does now.
The others keep their keys and their trees, so they can write on before they hear of it, and
what they wrote while away is not lost.

**The list keeps each device's keys in order,** the newest one current. That order is what says
a new key takes the place of an old one, and the older keys still check what they signed. Only
the main key needs the recovery key; for the others the main device's word is enough, so
changing their keys takes no phrase.

**A root's `ref` names the key.** A main key's is its epoch, below 2^31. A device key's is 2^31
and 30 bits of its request's hash. It is not a number on the list, as an attacker may have shown
one peer a list that the new main device never saw: a number given twice would name two keys,
and that peer would take what the attacker wrote for the user's. A key comes `after` the earlier
ones of the same device, and no others, which only the list says.

**A new device makes its own key,** and only the public half leaves it. It restarts with that
key and signs a request to be a device of the persona, as nobody may list a key whose holder
did not ask, and everyone who reads the list checks it. It cannot use the key it had, as a
browser's own key is a persona already, and a key that two personas name is nobody's. The user
types the first 16 digits of the request's hash on the main device, which asks the peers linked
for their requests (`join`) and lists the one with that hash, under a name the user gives.

```
request    [persona id 32][node key 1,984]
           ‖ hybrid signature 3,373, by that key, over "persona-device-v1\0" ‖ the body
its hash   SHA-256("persona-device-v1\0" ‖ the body)
list       [{ name, requests: [request] }], in JSON with bytes, at most 64 requests:
           a post of kind 1 under `profiles`, beside the profiles, of kind 0
boot note  [persona id 32][0xffffffff][0][0 u32]     one that is to be a device
```

**A stolen or lost device is the same step:** the phone, or the one bought in its place, asks
with a new key, and the main device lists it as the next key of that device, not as a new one.
It gets the device's posts back from peers, the user leaves out the attacker's, and the old key
counts no more. What no peer had yet is lost, so a phone still in hand syncs first.

**A device removed from the list** goes with all it wrote, for everyone who has the new list:
its keys are as if never listed. To keep what it wrote, another device takes its place instead,
as any new key does. A device that an attacker listed goes the same way, with the lists it
signed.

## Prior work

Each part has been done before:

- **An id that is the hash of the first record** is how
  [KERI](https://trustoverip.github.io/kswg-keri-specification/) names an identifier, and
  [did:plc](https://web.plc.directory/spec/did-plc) a DID.
- **A key kept off every device, which moves the identity,** is an
  [offline OpenPGP primary key](https://wiki.debian.org/OfflineMasterKey) over its subkeys, or
  did:plc's rotation keys over its signing key. As with the PGP key, the id fixes it. did:plc
  can replace its rotation keys, and KERI uses new ones at each rotation, but a persona whose
  phrase leaks can only be closed.
- **Two signed versions of one step prove the key leaked,** as duplicity does in KERI.
- **The phrase** is BIP-39's words and checksum, as in wallets and Nostr's
  [NIP-06](https://github.com/nostr-protocol/nips/blob/master/06.md). The keys come from it by
  a slower KDF of persona's own, not by BIP-39's seed.
- **Devices on a list that one key signs** are in Matrix's
  [cross-signing](https://github.com/matrix-org/matrix-spec-proposals/pull/1756), with the same
  three levels: a master key signs a self-signing key, which signs the user's devices.
  Holochain's [DeepKey](https://github.com/holochain/deepkey) puts devices under a revocation
  key kept offline. In [Keybase](https://keybase.io/blog/keybase-new-key-model) and
  Scuttlebutt's [fusion identity](https://github.com/ssbc/fusion-identity-spec) no device is
  above another. Any Keybase device, or the paper key, can add or revoke another. A fusion
  identity pairs devices under one identity until something breaks it, and then a new one is
  made. Here only the main key changes the list.
- **Closing a persona** is did:plc's tombstone, the one that ends a fusion identity, and KERI's
  abandonment, a rotation to no next keys.
- **A new key signing the history again** is what atproto does when an account's signing key
  changes: a new [commit](https://atproto.com/specs/repository) over the same records.
- **A higher key undoing what a lower one did** is did:plc's recovery, in which a higher
  rotation key may rewrite history for 72 hours, and KERI's, in which a rotation may supersede
  what the compromised current keys signed.

What differs is how they fit together:

- **No server and no total order.** did:plc's directory orders the operations, and KERI's
  witnesses are ones the identifier names. Here any peer or keeper serves the log, and a node
  knows only the newest record it has seen.
- **Every node undoes a theft.** The user picks which posts were the thief's, and a node that
  learns of the new key drops them as it takes things in. In did:plc and KERI a recovery cuts
  the log at one point, and in atproto the new host restores what a backup held. Persona gives
  up the permanence Scuttlebutt keeps.
- **The user says which copy is the latest.** No service orders the posts, so a restore asks
  the person who wrote them. Two versions of one's posts are then a choice, where in
  Scuttlebutt a forked feed is broken.

## Open questions

- **Reaching a surviving witness after a recovery.** The phrase gives the persona id and lets
  a new device check a log, but it gives neither the log, the current epoch, nor a link to
  whoever holds them. The new device needs a first link, by a room or a saved contact link, to
  a peer or keeper that knows the persona; without one it waits, and cannot recover a persona
  that has moved or any of its data from the phrase alone.
- **A wrong clock can keep a profile.** Of two devices' profiles the one with the later time
  counts. One posted by a device whose clock is ahead stands until that time comes, or the
  device posts another or is removed.
- **Learning of a rotation quickly.** A rotation is pushed to the peers linked when it is
  signed. Any other node learns of it only when it sees a signed object naming a newer epoch,
  or fetches the log. Pushing the record to each peer linked later, while the rotation is
  recent, would close that. Until a node learns, it cannot refuse old-epoch additions; once it
  learns, the retired-key rule applies.
- **Old history in contexts not synced after a rotation.** A node that knows an author's
  later epoch refuses a tree of an earlier one. The author's new node signs its posts again in
  each context it gets them all back in (THREADSTORE.md, Keys and trees); in one it does not, a
  node new to it cannot take that author's old posts, and those who have them keep them.
- **Bundle authors as personas.** Admission keys on a bundle author's id, so a rotated author
  has to be admitted again. An embedder could feed persona logs into its admission policy,
  which keeps lineage out of the kernel's install path.
