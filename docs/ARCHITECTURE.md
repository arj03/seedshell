# seedshell: architecture

How the shell is put together: what it trusts an app with and enforces, what each file
is, and the seedkernel surface it stands on. The [README](../README.md) says how to run it.

## Trust model

**An app is trusted code, as a browser extension is.** Installing one is the decision, and
the row on the Apps tab is the permission prompt: who wrote it, the protocols and services
it **serves** and what it **reaches**, all read off its signed manifest. Dropping a file, or clicking
install on an Offer, says you trust that author with what the row lists. The shell does not
try to contain an app that misuses what it was granted; it keeps the row true, and it
treats peers, who are not asked, as strangers.

**What installing an app grants.** Its guest runs with the grants in `requires`:

- `_net`, the network: it sends to any peer this node is linked to, as this node, under the
  protocols it claims and no other, and receives the frames of those protocols.
- `identity`, signing as this node in its own scope, its label (seedkernel §12.2), with
  Ed25519 or the hybrid Ed25519 + ML-DSA-65 signature. What it signs verifies as that app's
  record and as nothing else: not as a handshake, and not as another app's. The keys never
  reach it.
- `fs`, a keyspace of its own in the one storage backend the shell runs: in the page,
  IndexedDB, one store for the browser with a directory per node key, which lasts until the
  user clears it or removes the app (seedkernel-wasm/fs-idb); in the headless shell, a
  directory on disk or memory.
- `timer`, one wake.
- Another app's local service, by the id that app claims (`services`): it calls that app's
  guest, which is told the caller's id and decides what to answer.

Every other seedkernel host service is refused: `link` would make the app the network. Which
names are host services is seedkernel's to say (`isHostService`), so a service it gains
later is refused until the shell grants it, never read as another app's.

Its view is part of the app and is granted nothing of its own. Every app with a `shell`
entry is also told the context: this node's rooms (with the ids that join them), the linked
peers, the contacts and each peer's nick, as the app that serves `names` gives them. A bundle without one, such as a storage service,
is installed and runs, but the shell never calls it and it has no view.

**What the shell enforces, so that the row is true:**

- An app cannot reach the node's keys or the sockets, and a bundle that asks for a host
  service the shell does not grant is not installed (`appFacts`, `browser/app-api.js`).
- An app reaching another app's service is installed only once an app serving it is, and
  an app another stands on is not removed, or replaced by a bundle that no longer serves
  it, while that one is installed (`installRefusal`, `removalRefusal`).
- A consent names the whole bundle, guest and view, so an update that changes behaviour is a
  new consent, and a bundle from a different author under an installed label asks first.
- A view reaches nothing but its own guest: no request of any kind, no WebRTC, no frame it
  can run script in (`browser/view-guard.js`). So an app that did not ask for `_net` has no
  network through its view either. The doors a view has to the shell are held to what the
  row already says: it may make a contact only of a peer the node knows, and the call bar
  says who a call would ring, since the camera and microphone go there. A view may ask, from
  a click, that the browser restart as the node a seed of its own gives (`boot`), and the user
  decides: the key is who the node is to every peer and app, so the shell asks every time,
  says which app asked and what key it would be, and the Network tab says where the key
  came from.
- Each claim has one owner on a node, and the shell's own, `offer/v1`, `shell/v1` and
  `call/v1`, are held by the app it pinned at boot. An app sends only under the protocol ids it claims, so it
  cannot write another app's messages, or the shell's own, as you (seedkernel §12.10); an app
  that needs a second id claims it.

**What it does not defend against.** An app with `_net` can:

- claim a protocol id before the app that would use it is installed, and receive what peers
  send under it. Any app can do the same with a service id, and answer the apps that call
  it. One that claims `names` says what every peer is called, to every app;
- fill the shared storage or the send queue, and so starve every other app, or spend what
  its CPU and memory budgets allow;
- read every room, peer and nick in the context, and hand them to any peer it is linked to;
- carry a display name that looks like another app's. The row also shows its id and the
  start of its author's key.

So install apps from authors you trust, as you would an extension, and remove one you no
longer do. Removing an app drops its claims, stops it and deletes what it kept. Its label
stays its author's, so another author's bundle there still asks first. **Peers are
strangers.** What a peer sends is attributed to the key the channel authenticated and is
nothing more: the receiving guest decides what to draw, and an offer is verified, bounded and
installed only by a click. A nick is whatever the names app says: how far it holds a peer to
it is that app's.

## Calls

Media rides peer connections the page owns, one per peer, beside the transport's and
asking the same STUN servers, which the transport names for each peer (its `ice` op).
Their signaling rides the node's authenticated channel,
so a call needs no relay once the peers are linked, and nobody on the relay can inject
into one.

A call is the shell's because an app cannot hold one. A view's sandbox gives it an opaque
origin, which cannot be granted the camera or microphone: `getUserMedia` fails there in
Chromium with a `SecurityError`, whatever the iframe's `allow` says. So the shell holds
the media, and a view only says which conversation is open (`conv`, under
[The view](APPS.md#3-the-view-uihtml)).

## What a relay sees

Identity is bound in-channel by the transport bundle's handshake, which
runs end to end through the relay, so a relay can see which keys meet and refuse to
forward, but can never read the traffic or impersonate a peer. WebRTC signaling rides the
peers' own authenticated link, so no relay or room member sees SDP or candidates.

## What's here

| Path | What it is |
| --- | --- |
| `browser/shell.*` | The browser shell: identity, the store the node keeps in IndexedDB and the one tab that runs it, the names app's nicks, admission policy, the transport, the shell boot load and offers, the sockets the transport's WebRTC mesh runs over, the rooms, peers and contacts as it draws them, and a sandboxed iframe for each installed app. The inline import map in `shell.html` names the seedkernel surface. |
| `browser/peers.js` | Who a shell is linked to, and why, with nothing of a page in it: the relay, its rooms and who is in each (a key the relay lists, once it proves the room's name over shell/v1), the contacts, the nicks a names app gives, the node's context as apps are told it, and the transport ops that follow from them (`secrets`, `addr`, `dial`, `forget`, `ice`). The page and the headless shell both follow their peers through it. |
| `browser/host-blob.js` | Fetches the vendored host blob from its own `<script>`, ahead of `shell.js`, so the download runs while `shell.js`'s imports load. |
| `browser/app-api.js` | The contract between the shell and any app, in one place: the contract version, what an app may reach, what the shell reads off a signed manifest (`appFacts`), the digest a consent names, and the ops the shell calls on an app's guest. The shell gates and drives every bundle through it, and the builder refuses to sign what it would refuse. |
| `browser/shell-app.js` | The shell app as the pages that load it speak to it: its three claims and the op that sends under each. `shell/v1` is what a page tells another about itself: `{ peer }`, that it added or removed the other as a peer, or no `peer`, the answer to a contact's add, each with the sender's contact secret and the other's as the sender holds it (`yours`). A page heeds them only from a contact, or an add showing its own contact secret, which only a peer it gave it to holds; a `tell` answers whether the peer's page got it. `call/v1` is a call's signaling, and `offer/v1` an app one page offers another. The page tells them apart by the claim a frame arrived under. |
| `assembly/shell-app/` | The shell app's source, built like any app: an `app.json` with `"boot": true`, which the page loads at boot by its pin rather than a user installing it, and its guest, which hands what a peer sent under any of its claims to the page and puts the page's own on the wire. |
| `browser/view-guard.js` | What holds a view to its sandbox: `guardView` makes the page a view is loaded as, the author's own with a Content Security Policy in front that lets it make no request, and a prelude, the one script that policy lets the parser run, which takes WebRTC out of the realm and then runs the view's scripts. See [The view](APPS.md#3-the-view-uihtml). |
| `browser/media-rtc.js` | The call feature: `MediaCalls`, one `RTCPeerConnection` per peer that the page owns, beside the transport's, with perfect negotiation signaled over `call/v1`. A node in a call tells its peers so (`{ call }`), and a connection is opened only between two that have each said they are in the same one. Live media is the page's own; the host holds only the transport's connections. |
| `assembly/chat-app/` | Chat: text and images, in several rooms and in direct chats. `app.json` says what the bundle is, `guest.js` is its guest, which holds the chat wire vocabulary, decides who each frame is for and draws it, and `ui.html` its view, with the view's CSS and JS in files of their own (`ui.css`, `ui.js`) beside the page. |
| `assembly/jam-app/` | Jam: a room's chat, emoji reactions, and a playlist kept and played together. Its guest is the room pipe. `room.js` is a member of a room with nothing to show for it: the room's state, how two copies of it agree, and the audio served; the view (`ui.html`, `ui.css`, `ui.js`) is that with a page in front, which plays the room and looks through a library. `formats.js` finds where a FLAC or Ogg Vorbis file may be cut, and there is no module. See [JAM](JAM.md). |
| `assembly/notes-app/` | Notes: the step after hello, an app with a guest of its own that keeps each room's notes in its fs and sends a new one to the room's linked members. |
| `assembly/hello-app/` | Hello: the least an app can be, and the one to copy. Its `app.json` names a label, the contract and a view, and its guest is the room pipe, which the builder gives an app that names none. The view (`ui.html`, `ui.js`) casts what is typed to the first room the node is in, and shows what the room's members cast. |
| `assembly/radio-app/` | The radio: a member of a jam room with no page and a library. `app.json` is a bundle of its own, claiming `jam`, whose guest is the room pipe as jam's is, and which has no view. `head.js` is what stands in front of that guest instead: jam's `room.js`, and a library answered from a directory. See [The radio](JAM.md#the-radio). |
| `assembly/persona-app/` | Persona: names that outlive keys. Its guest keeps, checks and serves what personas post about their keys, and their profiles, works out which of those keys count (`keys.js`), and serves the `persona` and `names` services the other apps and the shell read ids and nicks through. Its view holds the recovery phrase alone: `phrase.js` (the KDF, the top key's seed, the persona id and a new key's request, by WebCrypto, with the shell's `keys` and `sign`) and `wordlist.js`. See [PERSONA](PERSONA.md) and [SOCIAL](SOCIAL.md). |
| `assembly/circles-app/` | Circles: shared members, joined only by asking, kept in threadstore lanes, and the `circles` service other apps ask who is in. Its guest, with the rule for who is in (`rule.js`), and a view to make and change circles. See [CIRCLES](CIRCLES.md). |
| `assembly/forum-app/` | Forum: threads in a room or a circle, each member's posts in threadstore lanes of their own, bodies and images in blobstore. Its guest is in parts: `rule.js` (what posts show, and which texts and images are held for good), `spaces.js`, `posts.js` (bodies, threads, and holding to the rule), `images.js`, `sync.js`, `copies.js` (who keeps what) and `guest.js` (the view's calls and a peer's frames). See [FORUM](FORUM.md). |
| `assembly/threadstore/` | Threadstore, a guest file (`threadstore.js`, one global, `Threadstore`) that persona, circles and forum each sign into their bundle: posts, lanes and trees, the hash tree over each log, storage, sync, and signing and checking roots. `test/` holds its rules and goal posts. See [THREADSTORE](THREADSTORE.md). |
| `assembly/blobstore/` | Blobstore, one guest file (`blobs.js`, one global, `Blobs`) carried beside threadstore: bytes named by their hash, kept for a context, served to its readers, held for good or in a cache. `test/` beside it. See [BLOBSTORE](BLOBSTORE.md). |
| `node/shell.mjs` | The headless shell: a node with no page. It owns the identity, the relay, the rooms and the links, as the page does, takes nicks from an app serving `names` as the page does, and has no contacts, offers or calls. It installs the shell app only to prove its rooms. `hostApp` hosts one app whose head is plain script it runs, behind the door a view has to its guest (the radio); `hostNode` hosts several apps with no head, each told the context as it changes, whose ops the program that started it drives by `invoke` (a storage box). Its store is in memory unless given one, such as seedkernel's `NodeFs` on a directory, which keeps every app's data across restarts. It also reads a node's key file and checks a relay's address, for the radio and the keeper. |
| `node/radio.mjs` | The radio, as it is started: the directory it is pointed at as a library of titles, a key file, and the headless shell running `bundle/radio.skb` with the radio's head. |
| `node/keeper.mjs` | The keeper, a storage box for circles: the headless shell running persona, circles and forum with no head, on a directory, under a key file, joining the circles it is started to ask for and calling each app's `keep` now and then. See [Keeper mode](SOCIAL.md#keeper-mode). |
| `browser/bytes.js` | Bytes joined, as hex, and in JSON (`toJson`, `fromJson`): one copy, which the page and Node import, and the builder puts in front of every guest and view. |
| `assembly/guest-lib/net.js` | Guest source the builder puts in front of every guest, with `base.js` and `context.js` after it (the boot bundle names it alone): the transport's `send` op. |
| `assembly/guest-lib/context.js` | Guest source for a guest that lives in the node's context: the shell's ops by name, the context kept (`context`, with the rooms and linked peers a guest decides with), passed on to the view once the guest took it, the view's calls and the guest's renders read and written as objects, and the entrypoints, which tell a peer's frame from the shell's ops so a guest is written as what it does with each (`guest.peer`, `guest.view`, `guest.context`, `guest.boot`, `guest.names`), and defer every one when the guest waits on peers (`guest.defer`). In front of every app's guest. |
| `assembly/guest-lib/base.js` | Guest source for a guest that keeps data: integers as bytes, a reader, the app's fs, SHA-256, a node key's signature, the messages of an app's peers, and the answer to a view's call. In front of every app's guest, and threadstore's and blobstore's tests. |
| `assembly/guest-lib/persona-names.js` | Who signs, for an app on threadstore: the persona service, asked in JSON. Circles and forum use it. |
| `assembly/guest-lib/persona-restore.js` | Persona's part in each app on threadstore (`Restore`), as only the app has the logs: it gives of a retired device's log the posts up to where it counts, keeps another version on the side for a while, and tells persona how far the logs go, for the next retire. |
| `assembly/guest-lib/room-pipe.js` | A guest, whole: a pipe scoped to a room, for an app whose state lives in its view. What the view casts goes to the room's linked members, what it tells goes to one of them, and a peer's frame is passed on only from a member of the room it names. An app that needs no more names no guest, and is given this one, as hello, jam and the radio are. |
| `assembly/view-lib/app.js` | View source any view puts in front of its own: the door to the shell as one object, `app`. A call to the guest is a promise of its answer, and `cast`, `tell` and `onFrame` are the view's half of the room pipe. Every view here uses it. |
| `assembly/view-lib/view.js`, `view.css` | What the views of chat, jam, persona, circles and forum share beside `app.js`: DOM helpers, a notice line, a picked image cut to a JPEG, and a persona's picture; the last three share their look too. |
| `assembly/view-lib/emoji.js`, `emoji.css` | The emoji picker, for a view with text to write or reactions to give: the emoji every app has, and those an app adds (`addEmoji`). Jam and forum use it. |
| `scripts/app-source.mjs` | Reads an app directory (`app.json` and what it names) into what gets signed: what an `app.json` leaves out filled in, a view's stylesheets and scripts put into its page, and guest-lib's prelude put in front of the guest. The builder and the tests share it. |
| `scripts/build-app-bundle.mjs` | The offline bundle author: signs every app directory under `assembly/`, or the ones it is named, into `bundle/<app>.skb` under `author.key`, each at the build's time as its version, which the runtime's freshness mark only lets rise. A boot bundle is also written beside the page as a module (`browser/<app>-bundle.js`). |
| `scripts/author.mjs` | The author key, which the builder signs with: its first run mints it. |
| `scripts/vendor.mjs` | Copies seedkernel's built host (`build-min`: `host/` + `services/`) into `browser/vendor/seedkernel/`, plus seedkernel's host blob without its script (`build/host-web.skb`: the QuickJS realm engine and the host's crypto) and seedrelay's room client (`rooms.mjs`). Refuses a stale seedkernel build. |
| `scripts/smoke.mjs` | Headless regression test: boots two shells over the transport bundle's channel seam, round-trips messages through the real chat app and the shell's ops, replaces it in place with a later build, round-trips a page notice, a call signal and an offer through the shell app, each under its own claim, carries a frame and a block of audio through jam's guest, a cast and a tell through hello, whose guest is the room pipe and nothing else, and puts the radio's bundle where jam stood on one shell, to hear the other's jam. |
| `scripts/e2e.mjs` | Browser regression test, for what the smoke test cannot reach: the page and the apps' views. Serves `browser/`, starts the `seedrelay` dependency, and drives two tabs of a headless Chrome, Edge or Chromium over the DevTools pipe: install by drop, rooms, peers named by key with no names app, an offer, messages, an app replaced in place by a bundle dropped over it, a direct message, a call that reaches its peer only once accepted, with a microphone muted and a camera turned off and on again, and one turned down, removing an app, and a reload. Then hello beside chat, a line from one tab shown in the other, and removed. Then jam beside chat: a message and a reaction, a FLAC file added in one tab, downloaded in the other and streamed to it, a seek, the list moving on, a peer held to an uplink slower than its track plays, the list reordered and trimmed, a reload that gets the room and its music back from the other tab, and a tab left alone in the room. Then what a view may not do: each app's view tries a request, a socket, a peer connection and a script in a frame of its own, against a server that must hear nothing, then a script that names a file on the page's own server, and asks for a contact the node has never met. Then one tab removes the other as its peer and hangs up, and the other still hears of it; adds it again by its contact link, which adds it back; and removes it again. Last the radio, started on a directory the test fills: a tab finds its library, searches it, has titles put in the list and plays one, fetched from the radio, and after a reload gets the room back from the radio alone. When the radio goes, its tracks cannot be played and the room passes over them, and a radio started again on the same directory serves them again. The FLAC files it writes itself. It adds no Ogg Vorbis file, which only an encoder can make. Then a third tab boots as the node hello's seed gives, and back. Then persona, circles and forum in two more browsers with a keeper: a persona made from its phrase and booted, a nick, a circle joined by asking, threads in the room and the circle edited and deleted, who keeps them, a reload, and what each tab cleared got back from the other tab and from the keeper alone. |
| `test/` | `node --test` tests (`npm test`) of persona, circles and forum in real seedkernel hosts, and the keeper with members on a real relay. `nodes.mjs` stands nodes up and links them, for these tests and the smoke test; `guest-harness.mjs` runs threadstore and blobstore in-process for their tests in `assembly/`; `persona-seed.mjs` is the Persona view's phrase code in Node. |
| `scripts/bench-threadstore.mjs` | What threadstore's publishing, serving and taking cost, in host calls, as a lane and the number of authors grow. Run by hand, before and after a change to threadstore. |
| `scripts/clean.mjs` | Deletes `browser/vendor/` when a rebuild isn't taking. |
| `scripts/package.mjs` | Writes the current build to `release/`: the page as `seedshell-<version>.zip`, and each app a page installs as its own `.skb`. |
| `scripts/release.mjs` | Cuts a release: refuses unless this checkout and its siblings are clean, builds, runs every test, packages, tags `v<version>` and opens a draft GitHub release. |

What the shell reads of an app (its name, version, description and view) rides in the
bundle's **signed manifest**, under `guest.config.shell`. That entry is **this shell's
convention, not a runtime contract**: the host hands `guest.config` to the guest and
reads none of it. Nothing is read out of a module, so an app needs none.

## Generated and local files (all gitignored)

| Path | What it is |
| --- | --- |
| `bundle/` | Signed bundles: `chat.skb`, `circles.skb`, `forum.skb`, `hello.skb`, `jam.skb`, `notes.skb`, `persona.skb`, `radio.skb`, `shell.skb`. |
| `browser/vendor/` | The vendored runtime the page loads. |
| `browser/shell-bundle.js` | The boot bundle embedded as a JS module, since the page is served from `browser/` and `bundle/` is not. |
| `release/` | What `npm run package` writes: the page as a zip, and the apps. |
| `author.key` | The author signing key, minted on the first build. |
| `radio.key`, `keeper.key` | A radio's and a keeper's node key, minted the first time one is started, so it is the same peer the next time. |
| `keeper-data/` | What a keeper keeps, unless `--dir` names another directory. |

**Back up `author.key`.** The key *is* the author identity: bundles signed under a new
key are a different author, so peers can no longer upgrade in one click from your earlier
bundles.

## Section references in the source

Comments across this repo cite seedkernel sections as bare `§N` (e.g. `§12.4`). Seedkernel
numbers them globally across its docs, and [its README](https://github.com/arj03/seedkernel/blob/main/README.md#the-rest-of-the-spec)
says which file holds each.

## The seedkernel surface the shell uses

The shell reaches seedkernel only through published entry points of `seedkernel-wasm`.
What each one is and does is seedkernel's to document, in its
[CLIENT](https://github.com/arj03/seedkernel/blob/main/docs/CLIENT.md) guide; this is what the shell uses them for:

| Import | Used for |
| --- | --- |
| `seedkernel-wasm` | `loadCrypto`, in the bundle builder, the radio, the keeper and the tests |
| `seedkernel-wasm/platform-web` | `browserPlatform`, the page's platform over the host blob |
| `seedkernel-wasm/platform` | `platformHost`, the host the page's node is stood up by |
| `seedkernel-wasm/host-web.skb` | The host blob without its script, vendored beside the page and read by the smoke test |
| `seedkernel-wasm/shell-core` | `bootShell`, the headless shell's node |
| `seedkernel-wasm/bundle` | `verifyBundle` on a dropped or offered bundle, `genesisHash` for the digest a consent names, and `isHostService` to tell a host service from another app's service in `requires` |
| `seedkernel-wasm/bundle-author` | Signing, in the offline builders only |
| `seedkernel-wasm/net-ws`, `net-rtc`, `socket-seam` | The page's sockets: a WebSocket to the relay and WebRTC to peers, combined as `transport.channels`. The headless shell takes `net-ws` alone |
| `seedkernel-wasm/fs-memory` | `MemoryFs`, the headless shell's store by default |
| `seedkernel-wasm/fs-node` | `NodeFs`, a store on disk, which a headless node is given to keep its apps' data across restarts |
| `seedkernel-wasm/op-frame` | `writeOp` and `OpArgs`, for calls into an app's guest and into the transport |
| `seedkernel-wasm/fs-idb`, `seedkernel-wasm/fs-memory` | The page's store: files in IndexedDB, their names and sizes held in memory and their bytes read when asked for, or memory alone where the browser keeps nothing |
| `seedkernel-wasm/subkeys` | `deriveNodeKey` and `deriveHybridKey`: the node booted from a seed an app gave, and the public keys a view asks of seeds |
| `seedkernel-wasm/transport-bundle` | `transportBundleBytes`, in the headless shell, and the smoke and browser tests |

What the shell builds on them:

- **It drives the shipped transport by its ops**, through `Shell.call` on `_net`: `relay` to
  register, `tell` for what its room client says to the relay, `contact` for this node's
  contact secret, `secrets` for its rooms' secrets, `addr` for each peer it links to, `dial`
  to call one and hear whether it linked, `forget` for one it drops, and `ice` for the STUN a
  call's own connections ask. It follows the relay and its links through `onStatus`. The relay
  is seedrelay, which the shell meets rooms on with seedrelay's own room client.
- **Its own claims are pinned.** `offer/v1`, `shell/v1` and `call/v1` belong to the shell
  boot bundle, which `admit` allows only from the author and app the page was built with. Every other bundle goes through the consent gate.
- **Both directions cross an app's guest.** A peer's frame reaches the page as the app
  guest's answer, read off its load's `onInbound`; the page's own frames, Offers, what it
  tells a peer's page and a call's signals leave through the app it pinned.
- **Guest source spells `_net` and the transport's `send` op by hand**
  (`assembly/guest-lib/net.js`), since a guest imports nothing. The smoke test runs them
  against the shipped transport.

The page's CSP has no `'unsafe-eval'`: the page imports the host and takes only the host
blob's engine, crypto and transport, rather than evaluating the blob's script. It allows
`'unsafe-inline'` because app views run in sandboxed `blob:` iframes that inherit the page's
policy. The sandbox keeps a view from the page, and the policy each view is loaded under
(`browser/view-guard.js`) keeps it from the network. The browser JS entry points are
declared in two places, the imports at the top of `shell.js` and `peers.js` and the import
map in `shell.html`, and nothing else in this repo reaches into `node_modules`. So a seedkernel
change that breaks the shell broke a public export, which is the point of the shell living
out here.
