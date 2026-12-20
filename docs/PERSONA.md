# Persona: a name that outlives keys

Persona gives a node an id that outlives its keys. A persona is a sequence of node keys, one
per epoch, all derived from one recovery phrase, each committing to the next by its hash, so
only the phrase can move the persona to a new key and a stolen key cannot. The persona bundle
keeps and serves the signed logs that say this, and answers other apps which key a persona had
and which persona a key belongs to.

## The model

- A **node key** is what seedkernel calls a node's identity: an Ed25519 key, which is its
  peer id, and its ML-DSA-65 half. Nothing revokes or recovers it: a lost or leaked seed is a
  lost identity, and anything that names the key loses it too.
- A **persona** names one node key at a time. Its id is the hash of its first record, so it
  stays the same as its keys change.
- A **record** names one node key and the hash of the next, and is signed by the key it
  names. Record 0, the **inception**, starts a persona; each later record is a **rotation**.
- A persona's **log** is its records in order. It checks from record 0 with nothing else, so
  any holder can serve it.
- The **epoch** is the number of rotations: epoch e's key is the one record e names.
- The **recovery phrase** gives the seed of every epoch's key, one way only. A node holds only
  its own epoch's seed, and the phrase is kept on no node.
- **Recovery needs a surviving witness.** The phrase gives the persona's id and its keys, but
  not its log, which says which epoch is current, or anything the persona signed. A new device
  gets those from a linked peer or keeper that holds them; with no witness, only a persona
  never used elsewhere can start from its phrase, and a persona that has moved cannot be picked
  up again.
- **Freshness is witnessed, never proven.** A log proves the records in it, never that no
  later record exists elsewhere: an older valid log is only a prefix. What a node can show is
  the newest valid log it has seen. A new device takes the longest valid log the linked peers
  and keepers give it, and a rotation is pushed to the peers linked. A receipt (`hold`) says
  what a peer held when it answered, never that nothing newer exists. Staleness is bounded by
  who is asked and what they kept, not by proof.
- **A retired key cannot add.** Once a node knows a persona's current epoch is n, it refuses
  any new object signed at an earlier epoch: no new tree, post, profile, knock or other record,
  whoever delivers it. Earlier records are still checked with `keyOf(id, epoch)`. A later epoch
  signs the persona's posts again as its own (THREADSTORE.md, Keys and trees); a node taking its
  own persona back may first fetch its own old-epoch trees to do so. Apps ask the persona service's
  `admit(id, epoch)` before taking a new object. Holders and keepers are witnesses in both
  senses: they hold the log and history, and they refuse to extend a retired key.

This is pre-rotation, as in KERI. Only whoever shows the key the last record committed to can
rotate, and that key has never been shown, so a thief holding the current key cannot. The
current key cannot name its successor either, or a thief holding it would name theirs first.

**Every node is a persona.** A node booted from a phrase is that phrase's persona at an epoch:
the shell says which before anything else, and the node signs its record, record 0 at epoch
0 and the rotation to itself at a later one. A node booted from no phrase is a persona of its
own key: its record 0 commits to a next key of zero, which no key hashes to, so it never
rotates. A node that takes a phrase later is a new persona under a new key, and what it wrote
before stays under its old id.

**One node key, one persona.** A persona is not a set of devices yet (Several devices, below):
someone with two devices has two personas. A persona is the same everywhere it is used, so two
apps that both see it can tell; two unlinked names are two personas.

## Keys from the phrase

A phrase is 12 BIP-39 English words: 128 bits and a 4-bit checksum, so a mistyped word is
caught before it derives some other persona.

```
root    = PBKDF2-HMAC-SHA256(phrase, salt "persona-phrase-v1\0", 600,000 rounds)
seed_n  = SHA-256("persona-seed-v1\0" ‖ root ‖ n u32)       the node's master seed at epoch n
K_n     = the node key seedkernel derives from seed_n       Ed25519, and its ML-DSA-65 half from that
H(K)    = SHA-256("persona-next-v1\0" ‖ ed pk ‖ ml pk)
```

- **A node holds only its own seed.** The hash is one way, so `seed_n` gives no other
  epoch's. Only the bundle's view ever sees the phrase; the guest never does.
- **Every key follows from the phrase** before any node holds it, since seedkernel derives the
  ML-DSA half from the Ed25519 seed. So record 0, and with it the persona id, comes from the
  phrase alone.
- **The KDF is slow,** because a phrase is guessable in a way a random seed is not.

## Records

```
record      [1][n u32][persona id 32, not in record 0][node key 1,984][next H(K(n+1)) 32]
            ‖ hybrid signature 3,373, by the key it names, over "persona-record-v1\0" ‖ the body
persona id  SHA-256("persona-id-v1\0" ‖ body of record 0)
```

A record is about 5.4 KB, and a log changes only when its persona rotates.

**Checking a log** is the same for every record. Record 0 must hash to the persona id. Record
n > 0 must name the persona, and its key must hash to the `next` of record n − 1. Every
record's signature must verify under the key it names, both halves, since a log is trusted
for as long as anything names the persona and must outlast Ed25519. The signature:

- **proves possession:** nobody can name another node's key as theirs, because that node
  would have to sign;
- **binds the two halves:** the hybrid preimage names both public keys, so the record fixes
  which ML-DSA key belongs to the peer id, which seedkernel does not gossip;
- **is the right to rotate:** the key's hash was fixed by the record before.

**A log cannot fork honestly.** Each step is bound to one committed key, so an honest owner has
one valid next record. Two different ones at the same index can only come from that key's
holder, and together they prove it: the persona is **frozen** at the record before, and the
second is kept as proof. Records compare by their bodies, never byte for byte: signing is
randomized, so a node that lost its log and signs its record again before it fetches it back
makes the same record with another signature, and that is no fork. The copy held stands.

**Rotating:**
1. On the new device, the phrase gives the persona id, and the log, fetched from a surviving
   peer or keeper that the device is linked to, gives the current epoch n − 1. With no such
   witness the device waits and cannot rotate.
2. The new node boots with `seed_n`.
3. Its persona bundle signs record n, naming its own key and `H(K(n+1))`, and pushes it to the
   peers linked.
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
3. **The next key, and a thief had the old one:** the same, but the user first unticks the
   posts that are not theirs, and those go for everyone who learns of the new key.

**The posts are listed as their app and time,** last signed first, as a post's time is only
its writer's word. Nothing the thief did has to be undone by hand: an admin they made in a
circle is one no more. It is done once, as the new key's first act, and a thief's post found
later can only be deleted. Where the user leaves a post out, one of their own that is not here
yet goes too, so the app says when some are missing.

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

**The next key need not come from the phrase.** `next` is any key's hash. The phrase is the
default because it needs nothing else. The alternatives:

- **A spare device:** commit to the key of a device kept for this, with no persona of its own.
  When needed, it boots and signs the rotation.
- **Nobody:** commit to the hash of a key that is thrown away. The persona can then never
  rotate, and the app should say so when it is created.

**What this protects:**

| Case | What happens |
| --- | --- |
| A device is lost | The user links a new device to a surviving peer or keeper holding the log, boots it from the phrase at the next epoch and rotates. Everything naming the persona follows. |
| A node key is stolen | The thief can act as the persona until it rotates and peers learn of it. Once they know the new epoch, they refuse any new object signed at the old one, and drop the posts the user leaves out. The thief cannot rotate: the next key has never been shown, and the device holds nothing that gives it. |
| The phrase is stolen | The persona is stolen: the thief can derive every future key. If thief and owner rotate to different keys, the two records at one index prove it and freeze the persona. If the thief only copies the owner's next key, nothing shows it. The owner starts a new persona. |
| The phrase is lost | The persona can no longer rotate. It goes on working on the current device, and is frozen once that device is lost. The user should start a new persona while the device still works. |
| A node key is named by two personas | Only that key's holder could have signed both, so the two prove the key misused or stolen. `idOf` answers neither persona for it. |

## From a key to its persona

The tie runs one way: a log names node keys, and a node key knows nothing of its persona. The
transport authenticates only the node key, so which persona a peer is acting as is asked of
the persona service.

- **`idOf(peer key)` answers only when exactly one known log names the key, and names it as
  current.** After a rotation the old key is nobody, so a stolen old device is nobody. Nodes
  that have not seen the rotation still answer for it, until they do.
- **Two logs naming one node key, at any epoch, are a fault.** The service keeps both and
  answers neither persona for that key. A persona that still has the key as current rotates
  away from it, as for a stolen key. `keyOf` still answers by epoch, so what each signed in
  the past still checks.
- **A node refuses** to start or rotate a persona to a key that a log it holds already names.

A node finds the fault only if it sees both logs, so the rule makes misuse provable, not
impossible.

## What a stolen key signed

A rotation does not say which of the old key's signatures were honest: a thief holding the
old key can sign at the old epoch, and the log cannot tell those signatures from the
persona's own. The line is drawn at admission, by every node that has learned the rotation:

- **No retired epoch makes new state.** A signed object names the epoch whose key signed it;
  `keyOf(id, epoch)` gives that key for verifying history. Once the author's current epoch is
  known to be later, a new tree, post, profile, knock or other record at the old epoch is
  refused, whichever peer or keeper delivers it.
- **The new key says what is the persona's.** It signs again the posts the user takes as
  theirs, and no tree of an earlier key counts after that (threadstore, Keys and trees).
- **A node that has not learned of the rotation cannot refuse; once it learns, it does.**
  Rotations are pushed to linked peers, and a peer answered as stale may still hold old-epoch
  content from before it learned. There is no proof of when the old key signed: history is
  what was admitted before the rotation, or what the new key signed again.

The line is not in the rotation record. A record naming a position in everything the persona
signed would grow with every app, and would tell anyone who fetches the log which apps it
uses.

## The profile

A persona has a **nick and a small picture**, which people and apps know it by. The shell
has no nicks of its own and asks the bundle's `names` service, so a nick is the persona's and
the same in every app on every node that holds it.

A profile is a **threadstore post** in its persona's own tree under the context `profiles`
(THREADSTORE.md), signed as any tree is, by the persona's key at that epoch. Its body is a
blob (BLOBSTORE.md): `[n u8][nick, UTF-8][picture, a JPEG or nothing]`.

- **The newest counts:** of the latest key's tree, then the latest post, so a rotation
  outranks whatever the old key signs. Once a persona has moved to a node's key, that node
  posts its newest profile again in the new tree, which also tells its peers of the move.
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
| `keyOf(id, epoch?)` | its node key at an epoch, by default its current one, with that epoch; and for this node's own, `held`: why no app may sign yet, or null, `leftOut`: the ids of the posts the user left out, and `use`: while `held`, the peer whose version of the posts the user chose |
| `compared(app, context, peer, theirs, mine, other, at, posts, whole)` | keeps what an app found a peer to have of a restored persona's posts, for the view |
| `admit(id, epoch)` | true if that epoch is its current one, false if not, null if its log is not held here |
| `idOf(peer key)` | the persona whose current node key has this Ed25519 half, under the rules above |
| `version()` | a count that moves whenever this node learns a record; it starts anywhere when persona starts |
| `fetch(id?, peer)` | fetches and checks a persona's log from a linked peer, or with no id the peer's own, and answers the current key |
| `keys(id)` | every node key the persona has had, by epoch |
| `profiles(ids)` | the profiles of these personas: nick and picture, fetched from linked peers when not held |

- **Live and past questions use different calls.** `idOf` answers only for a current key: the
  question for a peer on a live link. Something signed earlier, under a key since rotated, is
  checked by epoch with `keyOf`, or against `keys`. `admit(id, epoch)` is the admission check
  for new objects: true when that epoch is current, false when it is not (a retired key, or a
  future one), and null when the log is not held here.
- **An app checks its own signatures.** What an app signs is signed by the node key under the
  app's own scope, so the app checks it with its own `identity/verify-hybrid` against the key
  `keyOf` gives.
- **Changes are the bundle's own.** Records and profiles are signed at `onHost`, from its
  view (`status`, `find`, `profile`, `copies`, `confirm`, `use`) or the operator (`keep`, which
  fetches the logs and profiles of the given personas, to hold and serve). No app call reaches
  them.

## On seedkernel and seedshell

| Need | seedkernel / seedshell |
| --- | --- |
| Sign records | `identity/sign-hybrid` under the bundle's scope, on the node the record names |
| Verify records | `identity/verify-hybrid` under the same scope, so only this bundle can, and other apps ask it |
| Profiles | threadstore and blobstore, under the bundle's scope and protocol |
| A node's own key | `identity/hybrid-key` |
| Ids and key hashes | `crypto/sha256` |
| Storage | `fs/*`, scoped to the bundle |
| Requests | a `persona` protocol, answered at `onPeer` |
| The service | a `persona` service at `onApp`, and `names` for the shell at `onHost` |
| Boot from the phrase | the view derives `seed_n` and asks seedshell to boot from it (`boot`); the shell passes `deriveNodeKey(seed_n)` as the node's `identity` and keeps the seed on the device |

The bundle needs `identity`, `fs` and `_net`, all of which seedshell grants. Seedkernel needs
no change for personas: every record is signed by a node with its own key.

## Several devices

Not built. Today one device writes as a persona at a time. But everything names the persona's
id and not its key, so a persona could have a list of devices, each with a key of its own. The
list would be a post in the persona's public tree, as its profile is, signed by its main key,
the one from the phrase, and the newest one would count. Each device would write its own
trees, which threadstore keeps side by side, so two that write at once make no fork.

A circle of devices looks tempting, as circles have members, admins and an owner already. But
Ann would then be a circle inside her friends' circle, and that raises questions:

- If Ann is an admin there, is her phone one too?
- If her phone bans someone and she then removes the phone, does the ban still count?
- If two friends hold different versions of Ann's circle, who do they each think is in theirs?

With a flat list none of these come up. The friends' circle has one member, Ann, whichever
device she uses, and what any of them signs is Ann's. So the list would hold devices only,
never a persona or a circle.

**The master is the phrase, not a device.** The main device is only the one that holds the
main key now. It keeps the list, but it cannot choose the next main key: that comes from the
phrase, which is kept on no device. So when the main device is lost or stolen, the user enters
the phrase on another, which becomes the main one, and the old key counts no more. The user can
then undo what a thief did from any device, including adding new devices. Whoever has the
phrase has the persona with all its devices, so it is the one thing to guard.

**Each device looks after its own history.** A device that changes its key signs its own posts
again under the new one, but for those the user leaves out, as a persona that moves does now.
The others keep their keys and their trees, so they can write on before they hear of it, and
what they wrote while away is not lost.

**The list keeps each device's keys in order,** the newest one current. That order is what says
a new key takes the place of an old one, and the older keys still check what they signed. Only
the main key needs its next one fixed in advance, as no other device can vouch for it. For the
others the main device's word is enough, so changing their keys takes no phrase.

**A root's `ref` would name the device, and which of its keys,** 2 bytes each. The main device
is device 0 and its keys are the epochs, so every `ref` there is today keeps its meaning. A key
comes `after` the earlier ones of the same device, and no others.

**A new device makes its own key,** and only the public half leaves it. It restarts with that
key and signs a request to be a device of the persona, as nobody may list a key whose holder
did not ask. It cannot use the key it had, as a browser's own key is a persona already, and a
key that two personas name is nobody's. The user carries the request's hash to the main device
by any channel, the request itself comes over a link, and the main device puts it on the list.

**A stolen or lost device is the same step:** the phone, or the one bought in its place, asks
with a new key, and the main device lists it as the next key of that device, not as a new one.
It gets the device's posts back from peers, the user leaves out the thief's, and the old key
counts no more. What no peer had yet is lost, so a phone still in hand syncs first.

**A device removed from the list** adds nothing more, and what it wrote stays, as for one that
was sold.

**What is left to build.** In a trial with a laptop, a phone and a tablet, threadstore did all
this with one change: it remembers one key that started over for each author, and has to
remember one for each device, or an author's own devices take old trees back from a peer that
is behind. The rest is Persona's:
- to take a device's request, and to keep the list;
- to compare keys of one device only, where it compares whole refs today;
- to `admit` a new key only once the list that names it is here;
- to undo what a thief did from any device, including adding new devices.

## Open questions

- **Reaching a surviving witness after a recovery.** The phrase gives the persona id and lets
  a new device check a log, but it gives neither the log, the current epoch, nor a link to
  whoever holds them. The new device needs a first link, by a room or a saved contact link, to
  a peer or keeper that knows the persona; without one it waits, and cannot recover a persona
  that has moved or any of its data from the phrase alone.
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
