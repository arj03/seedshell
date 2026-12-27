# Persona: a name that outlives keys

Persona gives a node an id that outlives its keys. One recovery phrase gives the id. A persona
can be used on several devices at once, each with a key of its own. The phrase adds the first
device, and a device can add others. One that is lost or stolen is retired the same way: the
first with the phrase, and any other, without it, from a device above it, such as the one that
added it. A retired key adds nothing more, and what it had posted stays, up to where a thief
began. The persona bundle keeps and serves the posts that say which keys a persona has, and
tells other apps which persona a key belongs to.

**What it gives up:** a post you signed is not there for good. The phrase, or a device above
the one that signed it, can cut it, as that is how a theft is undone.

## The model

- A **node key** is how seedkernel identifies a node. It is a hybrid key: an Ed25519 key,
  whose public half is the node's peer id, and an ML-DSA-65 key, both made from one seed. It
  cannot be replaced. If the seed is lost, so is the identity, and if it leaks, anyone can
  act as the node.
- A **persona** names one or more node keys at a time. Its id is the hash of its top key, so it
  stays the same while the node keys change, and is the same in every app.
- The **recovery phrase** is 12 words, never stored on a node. It gives the **top key**, which
  exists only while the user types the phrase.
- A **device** makes its own node key, which never leaves it. It can add other devices, and
  retire any that is further from the phrase than itself.

```
phrase ── laptop ─┬─ phone ── watch
                  └─ tablet
```

Here the laptop can retire the other three. The phone and the tablet can each retire the watch,
but not each other or the laptop.

**Peers hold the rest.** The phrase gives the id, but not which keys the persona has now or
anything it wrote. A new device gets those from the peers and keepers it is linked to. A node
knows only the newest it has seen: nobody can prove there is nothing newer.

**Every node is a persona.** A node without a phrase is a persona of its own key, which can
never be replaced, so the app offers to set up a phrase. A phrase set up later starts a new
persona, which is in none of the circles the node was in, so it is best done first.

**A persona holds devices only,** never a persona or a circle. Were Ann a circle of devices
inside her friends' circle, it would be unclear whether her phone is an admin when she is, or
whether a ban from her phone stands once she retires the phone. This way the friends' circle
has one member, Ann, and what any of her devices signs is hers.

## Several devices

**Adding one.** The new device keeps its key and shows a code, the first 16 hex digits of
`SHA-256("persona-device-v3\0" ‖ persona id ‖ key)`. The user types the code on a device that
has the persona, which asks the peers linked for their requests and adds the one whose key
gives that code. The key is then no persona of its own any more, for good: a circle it owned
has no owner left, and to leave, the device takes a new key. Each device writes its own trees,
so two that write at once make no fork.

**Retiring one.** Say Ann retires her phone on her laptop. The laptop signs that, with its own key.
It has a copy of the phone's logs, as any peer in those rooms does, and so can say how far they had
come. Every node that hears of it refuses anything new the phone signs, whoever delivers it.

- **Everyone counts the same.** A node that has more of a log ignores the rest. One that has less
  takes the log from any peer, checks that it goes through that point, and then takes no more. One
  that does not go there is let go again.
- **What the laptop had not seen does not count.** Say the phone posted while the laptop was away,
  or in an app the laptop does not have. The Persona app says so before Ann retires it. Once the
  laptop meets a peer that has that post, the Persona app says so, and Ann can retire the phone
  again with that too.
- **Cutting is retiring again at an earlier point.** Ann picks the first post in a room that is not
  hers, and that and all after it is gone for everyone. The texts and images are no longer fetched,
  as they are kept apart from the log.
- **A retire is whole.** It repeats what the one before it said of the logs the laptop does not
  have, so only the last has to be read.

**A lost phone needs no more than that.** The new one is added as any device is, and writes at
once. It takes the old one's posts from the peers, as any newcomer does.

**What a stolen device did to the persona** is shown as it is retired, or later, and the user
can cut that from some act on. A device the thief added is gone then, and one they retired is in
use again.

## When the first device is lost

No other device is above the first, so this takes the phrase. If Ann still has her phone, she types
it there, and it retires the laptop as the laptop would the phone. If she has no other device, the
phrase adds a new one in the laptop's place, which may then retire it. The new one is empty, so it
first takes the laptop's posts from the peers linked, as any peer does.

- **Until it is retired, the laptop still counts,** and so do the circles it started. A thief can go
  on as well, and what they do meanwhile is cut with the rest.
- **Is it all there?** Once Ann has retired it, the Persona app shows what the new device has
  of each of the laptop's logs, and which of the peers linked have the same or an older copy.
  Only she knows what she wrote last.
- **A room found later is counted then.** Ann may meet the only peer that has an old circle months
  later, and retires the laptop again with that.

**A browser that lost its posts and not its key** also asks if this is the latest. It writes
nothing until the user answers, as that could contradict what was lost. If some of what came
back is not theirs, someone else has that key. With the phrase the browser then takes a new one
in its place, and can retire the old one and cut what it posted.

### Two versions of the posts

If one key wrote in two copies of a browser while they were apart, a log of its has two versions.
Each peer keeps the one it met first and refuses the other. The user picks one as they retire that
device, and it becomes everyone's. They are never merged. A thief who shows a newcomer another
version is dealt with the same way.

**A node keeps a log that counted there for 30 days,** once another version does or none. So a
thief who has a device, and retires those below it, deletes nothing at once: undo it before that,
and the old logs count again.

## Which keys count

It is worked out from the id down. The top key is the one whose hash is the id, so it needs
nobody's word.

1. **A key counts once a key that counts added it.** The phrase is at the top, and a key is one
   level below the one that added it.
2. **Only a key on a level above can retire it,** or one added in its place from a level above
   it, and for good. It can be retired again, and the last retire counts. Of two made at once
   it is that of the highest key, and of two as high, that of the one added first.
3. **Of a retired key, only the posts up to its end are believed.** A device it had added before
   that goes on.

So what counts depends only on which posts a node holds, and not on who sent them or in what
order. A persona has at most 64 keys, retired ones too, counted from the top down, so a thief's
cannot crowd out those above.

The rule set is a file of its own, `assembly/persona-app/keys.js`, which goes by the posts
alone: it asks nobody and waits for nothing. How much of a log counts by it is for each app to
say, as only that has the logs (`countOf` in `assembly/guest-lib/persona-restore.js`).
`test/persona-keys.test.mjs` holds both against the three rules above, written out a second time,
on every history of a few steps that a few devices can make. And at random, on the stores the apps
use: once the stolen device is retired where it was stolen, all is as if there had been no thief.

## Posts about keys

A post adds a key, retires one, or renames the one that signs it. It is a threadstore post
([THREADSTORE](THREADSTORE.md)) in the tree of the key that signs it, under the context
`persona`, and syncs as any other does.

```
add        kind 1
body       [replaces 8][n u8][name, UTF-8, at most 32 characters][request]
replaces   the ref of a retired device whose place it takes, or zeros
request    [persona id 32][node key 1,984][ref of the device it asks 8, zeros for the phrase]
           ‖ hybrid signature 3,373 by that key, over "persona-device-v3\0" ‖ the three

retire     kind 2
body       [ref 8][n u16] n × [id of a retire of it that this one comes after 32]
           [m u16] m × [first 32][count u32][top 32]
first      the hash of the log's first update, its top when it had one

rename     kind 3
body       the name the device that signs it has from then on, UTF-8, at most 32 characters
```

- **A key has to agree,** by signing the request, so nobody can add a key whose holder did not
  ask. It names the device it asks, so no other can add it with the same request.
- **A key is known by its `ref`,** 8 bytes: the start of the id of the post that added it, with
  the top bit set. Whatever a key signs names it by that.
- **Retiring says how far each of the key's logs had come:** its own here, and those in the rooms
  and circles of each app. A log counts up to there, `count` updates whose top is then `top`, and
  nothing after. One that the retire does not name counts for nothing. `first` says which log it is
  only to who has it.

### Signing with the phrase

The phrase adds the first device, can retire any and add one in its place, and closes the
persona. It is typed in the Persona view, which derives the top key, has the shell sign with
it, and forgets both.

Each time, the phrase signs a whole new tree with all it has to say. Its ref is a number, one
higher than the last, and 4 random bytes: `[number u32][random 4]`. **The highest ref counts,**
so a device that restores a persona needs only the newest tree, from any peer. The tree that
closes the persona has the highest number, 2^31 − 1. A persona without a phrase has one tree,
whose ref is zeros.

If the phrase is typed where the newest tree is not known, two can have the same number. Every
node that meets both takes the same one. A device added in the other tree then says that it is
not the persona's, and the user types the phrase once more. If they did not sign both, someone
else has the phrase, and the persona should be closed.

## Keys from the phrase

A phrase is 12 BIP-39 English words: 128 bits and a 4-bit checksum, so a mistyped word is almost
always caught, instead of giving a different persona.

```
root       = PBKDF2-HMAC-SHA256(phrase, salt "persona-phrase-v1\0", 600,000 rounds)
top seed   = SHA-256("persona-top-v1\0" ‖ root)
persona id = SHA-256(top key)          the key's 1,984 bytes: Ed25519 and ML-DSA-65
```

The KDF is slow on purpose, because a phrase is easier to guess than a random seed. It is
PBKDF2, as WebCrypto has that wherever a phrase is typed, and the host's crypto has no Argon2.
The top key is a blob whose hash is the id ([BLOBSTORE](BLOBSTORE.md)), so any peer that has
the persona can give it. If the phrase is lost, the first device can no longer be retired, and
the user should start a new persona while a device still works.

## From a key to its persona

The transport authenticates only the node key, which says nothing of its persona. So an app asks
the persona service which persona a peer acts as.

- **`idOf(peer key)` answers only when exactly one known persona has the key in use.** A retired
  key is nobody, on each node that has heard of it, and is never a persona of its own.
- **Two personas naming one key is a fault,** as the key signed both requests. `idOf` answers
  neither. `keyOf` still answers by ref, so what each signed before still checks.
- **A node without a phrase signs an empty tree when it first starts,** which shows that both
  halves of the key are the peer's.

Two personas are never linked: one person's two phrases are two personas.

## Threat model

**A thief with a device** can do what the persona can, and change the devices on the levels below,
until each node hears that it is retired. It cannot touch a device above it or beside it. Retiring
it where it was stolen undoes all of it, what it did and what it posted, but for:

- **What it read:** everything the device held, and everything the persona's circles serve.
  Encrypting what is on disk would not change that, as the device has to read it.
- **The impersonation** until then, and what others did in reply.
- **A removal whose data no node holds any more** (below).

**In a circle,** a cut undoes what the thief did there. An admin they made is none, and whoever
they let in is out, with all those let in by them, unless another member accepted them too
([CIRCLES](CIRCLES.md#when-a-writers-key-changes)). The member list is still worth a look after
a theft.

**A thief with the phrase** owns the persona for good. The owner can only close it and start a
new one.

**A peer or keeper** holds no secret. It can withhold data or serve old copies, which does
nothing while one honest peer has the data. It can hurt in two cases: a restore that meets only
peers that are behind, which is why the user confirms; and a node whose peers are all the
attacker's, which never hears that a key was retired.

### Keeping what a removal drops

A deletion, a kick or a cut may be a thief's, and can be undone only while some node still has
the bytes. Forum holds the texts and images of a log that stopped counting for as long as the
log is kept ([above](#two-versions-of-the-posts)). **What was deleted or cut is at risk:**
forum keeps those texts and images in its blobstore cache, the 20 MB of blobs kept last, and
still serves them ([FORUM](FORUM.md#what-is-held-for-good)). If that is undone, the posts count
again for everyone.

This costs storage, also for what a thief writes, and a real deletion can still be fetched from
some disks for a while. Nothing a node key signs can shorten that, as a thief could sign it too.

## The profile

A persona has a **nick and a small picture**, which people and apps know it by. The shell asks
the bundle's `names` service, so a nick is the same in every app on every node that holds it. It
gives each device's name with it, as in `ann (laptop)`.

It is a post of kind 0 beside those about keys, by any of the persona's devices. Its body is a
blob: `[nick length u8][nick, UTF-8][picture, a JPEG or nothing]`, the nick at most 32 characters
and the picture 16 KB. Each names the one it replaces as its parent, and the last counts, so a
device whose clock is ahead is outdone by the next change. It is the persona's own claim, not
proof: only the id says who someone is.

**A node keeps the keys and profiles of the personas it has a reason to:** its own, a linked
peer's, one an app or a keeper asked for, and one it holds already. It refuses others, so a peer
cannot fill it with personas it made up.

## Requests

Persona's protocol, `persona`, carries threadstore's and blobstore's frames, and two messages of
its own. Each is JSON with bytes (`toJson`, browser/bytes.js). Anyone linked may ask, as keys and
profiles hold nothing private.

```
{ who: true }        → the id of the persona the peer acts as: it only says what to fetch
{ join: [id, ref] }  → the peer's request to be a device of persona id, asked of the device ref, or
                       nothing
```

Two peers that link ask each other who they are, and read what is new under `persona`, from the
top key down, one round for each level. A node that learns something new of a persona's keys tells
the other peers linked.

## Storage

Threadstore's and blobstore's keys are in the bundle's own `fs` scope, and beside them:

| Key | |
| --- | --- |
| `said` | which persona this node is to be a device of, and that the user said its own posts are their latest, under which key, and the context's `lost` then ([APPS](APPS.md#2-the-guest-the-apps-behaviour)) |
| `logs.<app>` | how far each log of the persona's devices goes in that app here, as it last said |
| `side.` | in each app's scope, the versions of logs this node gave up, as threadstore keeps them |
| `since.<tree>` | in each app's scope, since when it has been there |
| `hold.<peer key>` | `{ at, keys: "current" \| "older" \| null, profile }`: what a peer last said it holds of this node's persona, for the view. Deleted after 30 days, and only the peer's word |

## The service

Other apps call the `persona` service at `onApp`, in JSON, with ids, refs and peer keys in hex,
and node keys and pictures as bytes. No call can change which keys count.

| Call | Answer |
| --- | --- |
| `self()` | what this node signs as: `id`, `ref` and `key`, or null |
| `idOf(peer key)` | the persona that has this key in use, or null. For a peer on a live link |
| `keyOf(id, ref?)` | the key `ref` names, also a retired one, to check what it signed; by default one in use |
| `keys(id)` | every key the persona has had, with its `ref`, its device's name and whether it is in use |
| `admit(id, ref)` | whether to take something new that key signed: true if it is in use. Null if the key is not known here |
| `ends(groups)` | for each `[id, refs]`, by ref how far the logs of that key count: null for one in use, and else what its last retire names. Nothing for a ref that is not one of the id's |
| `fetch(id?, peer)`, `fetch(ids)` | fetches a persona's keys from a linked peer, or with no id the peer's own; or those of all of `ids` not asked for yet, at once |
| `profiles(ids)` | the nick and picture of each, fetched from linked peers when not held |
| `version()` | a number that changes whenever this node learns something of a persona's keys |
| `mine()`, `logs(app, logs)`, `found(app, logs)`, `page(app, top, posts, last)` | for `guest-lib/persona-restore.js`, persona's part in each app, which says what each is |

An app checks its own signatures, with its own `identity/verify-hybrid` against the key `keyOf`
gives, since what it signs is under its own scope. How the view has the shell derive the top key,
sign with it and restart with a new one is in [SOCIAL](SOCIAL.md#what-binds-them).

## Prior work

Each part has been done before:

- **An id that is the hash of a key** is an [OpenPGP
  fingerprint](https://www.rfc-editor.org/rfc/rfc9580#name-key-ids-and-fingerprints), and an
  [IPNS](https://specs.ipfs.tech/ipns/ipns-record/) name.
  [KERI](https://trustoverip.github.io/kswg-keri-specification/) and
  [did:plc](https://web.plc.directory/spec/did-plc) hash the first record instead.
- **A key kept off every device, which moves the identity,** is an
  [offline OpenPGP primary key](https://wiki.debian.org/OfflineMasterKey) over its subkeys, or
  did:plc's rotation keys over its signing key. As with the PGP key, the id fixes it. did:plc
  can replace its rotation keys, and KERI uses new ones at each rotation, but a persona whose
  phrase leaks can only be closed.
- **Signing it all again under a higher number, and the highest counts,** is how an IPNS record
  is updated. Two versions under one number show in KERI that the keys were misused. Here the
  user can make both by mistake, so all take the same one, and the user signs once more.
- **The phrase** is BIP-39's words and checksum, as in wallets and Nostr's
  [NIP-06](https://github.com/nostr-protocol/nips/blob/master/06.md). The top key comes from it
  by a slower KDF of persona's own, not by BIP-39's seed.
- **Keys that add other keys, and answer for them,** are in Matrix's
  [cross-signing](https://github.com/matrix-org/matrix-spec-proposals/pull/1756), with three
  levels: a master key signs a self-signing key, which signs the user's devices. In KERI an
  identifier can delegate to another, and recover it.
  [Keyhive](https://github.com/inkandswitch/keyhive/blob/main/design/convergent_capabilities.md)
  is closest to the rules here, as nobody can end what is above them. But there ending a key
  ends all it let in, unless whoever ends it lets them in again. Holochain's
  [DeepKey](https://github.com/holochain/deepkey) has rules for how many keys it takes to
  revoke one. In [Keybase](https://keybase.io/blog/keybase-new-key-model) and Scuttlebutt's
  [fusion identity](https://github.com/ssbc/fusion-identity-spec) no device is above another.
  Any Keybase device, or the paper key, can add or revoke another. A fusion identity pairs
  devices under one identity until something breaks it, and then a new one is made.
- **A new key that has to agree** is a fusion identity's consent, and in KERI both sides record a
  delegation.
- **A retired key's posts that still count** are in OpenPGP, where the signatures of a key that
  was retired, and not compromised, stay valid, and in
  [Keybase](https://book.keybase.io/docs/server), where one chain for each account shows which
  came before. Without one, someone has to say how far they go. A Keyhive revocation can, by
  naming the newest content its issuer had seen, as a retire does here.
- **Closing a persona** is did:plc's tombstone, the one that ends a fusion identity, and KERI's
  abandonment, a rotation to no next keys.
- **A higher key undoing what a lower one did** is did:plc's recovery, in which a higher
  rotation key may rewrite history for 72 hours, and KERI's, in which a rotation may supersede
  what the compromised current keys signed.

What differs is how they fit together:

- **No server and no total order.** did:plc's directory orders the operations, and KERI's
  witnesses are ones the identifier names. Here, as in Keyhive, any peer serves the keys.
- **Every node undoes a theft.** The user picks where the thief's posts begin, and a node that
  learns of it reads them no more. A recovery cuts the log at one point in did:plc and KERI
  too. In atproto the new host restores what a backup held, and in Keyhive what a revoked key
  wrote has to stay. Persona gives up the permanence Scuttlebutt keeps.
- **The user says which copy is the latest.** No service orders the posts, so a new first device
  asks the person who wrote them. Two versions of one's posts are then a choice, where in
  Scuttlebutt a forked feed is broken.

## Open questions

- **Finding a peer after a loss.** The phrase gives the persona id but not where its posts are.
  A new device needs a first link, by a room or a saved contact link, to a peer or keeper that
  knows the persona. Without one it waits.
- **A node that holds only the end of a log,** as the forum's do, may start after the point where it
  counts. It has to page back to there before it can tell, and shows none of its posts until then.
  Where it starts before that, it leaves out those posts alone that may have come after.
- **A copied key** that both its owner and a thief wrote with: a cut takes the owner's later
  posts too.
- **Bundle authors as personas.** Admission goes by a bundle author's key, so an author who
  replaces it must be admitted again. An embedder could feed personas into its admission policy,
  which keeps them out of the kernel's install path.
