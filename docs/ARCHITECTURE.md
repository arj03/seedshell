# seedshell: architecture

How the shell is put together: how a message travels, what the shell trusts an app with and
enforces, what each file is, and the seedkernel surface it stands on. The
[README](../README.md) says how to run it.

## How a message travels

Ann types a line in chat, in a room Bob is in:

```
Ann   view ──▶ shell ──▶ guest ──▶ transport ──┐
                                               │  WebRTC, or the relay until that is up
Bob   view ◀── shell ◀── guest ◀── transport ◀─┘
```

1. Chat's **view** runs in a sandboxed iframe, and can only post messages to the shell.
2. The **shell** is the page. It hands the line, unread, to chat's **guest**, which seedkernel
   runs confined.
3. The guest decides whom it is for, the room's linked members, and sends it under the protocol
   chat claims.
4. The **transport**, seedkernel's own, encrypts it for each of them.
5. On Bob's node it goes to the app that claims that protocol. His guest checks that Ann is in
   the room, and answers with what to draw, which his shell hands to his view.

So the shell never reads what an app says. What the shell itself tells a peer's page (a contact
added, a call's signals, an offered app) goes the same way, through a small app of its own.

## Trust model

**An app is trusted code, as a browser extension is.** Installing one is the decision, and the
row on the Apps tab is the permission prompt: who wrote it, the protocols and services it
**serves** and what it **reaches**, all read off its signed manifest. Dropping a file, or
clicking install on an Offer, says you trust that author with what the row lists. The shell
does not try to contain an app that misuses what it was granted; it keeps the row true, and it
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

Its view is part of the app and is granted nothing of its own. Every app with a `shell` entry
is also told the context: this node's rooms (with the ids that join them), the linked peers,
the contacts and each peer's nick, as the app that serves `names` gives them. A bundle without
one, such as a storage service, is installed and runs, but the shell never calls it and it has
no view.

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
  network through its view either. Chrome and Edge, from version 152, hold a view to all of
  that. Other browsers leave one leak: they look up or connect to a host a view names, so it
  can tell a server a little at a time, and hears nothing back.
- The doors a view has to the shell are held to what the row already says: it may make a
  contact only of a peer the node knows, and the call bar says who a call would ring, since the
  camera and microphone go there. A view may ask, from a click, that a link be opened, and the
  shell shows the user the whole address first, since the app chose it and the site is sent it.
  A view may also ask, from a click, that the browser restart as the node a seed of its own
  gives (`boot`). The key is who the node is to every peer and app, so the shell asks the user
  every time, says which app asked and what key it would be, and the Network tab says where the
  key came from.
- Each claim has one owner on a node, and the shell's own, `offer/v1`, `shell/v1` and
  `call/v1`, are held by the app it pinned at boot. An app sends only under the protocol ids it
  claims, so it cannot write another app's messages, or the shell's own, as you (seedkernel
  §12.10); an app that needs a second id claims it.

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

The transport's handshake runs end to end through the relay, so a relay can never read the
traffic or impersonate a peer. It does see which keys use it, which of them are in the same
room, by a hash of the room's name, who links to whom and how much they send, and it can refuse
to forward. WebRTC signaling rides the peers' own authenticated link, so no relay or room
member sees SDP or candidates.

## What's here

Each file's opening comment says more.

**The page** (`browser/`)

| File | What it is |
| --- | --- |
| `shell.html`, `shell.css`, `shell.js` | The page: the node's identity and store, the Apps, Network and App tabs, the consent gate, offers, and an iframe for each app's view. |
| `peers.js` | Whom a node is linked to, and why: the relay, rooms and contacts. The headless shell uses it too. |
| `app-api.js` | The contract between the shell and any app. The shell gates every bundle by it, and the builder refuses to sign what it would refuse. |
| `shell-app.js` | How one page talks to another, through the shell app: notices, call signals and offers. |
| `view-guard.js` | Keeps a view off the network. See [The view](APPS.md#3-the-view-uihtml). |
| `view-worker.js` | The service worker that serves the one page views are opened from, whose header allows them no connection. |
| `media-rtc.js` | Calls: a peer connection for each peer in one. |
| `host-blob.js` | Fetches and unpacks the vendored host blob while the rest of the page loads. |
| `bytes.js` | Bytes as hex and in JSON: one copy for the page, Node, every guest and every view. |

**The apps** (`assembly/`)

| Directory | What it is |
| --- | --- |
| `hello-app/` | The least an app can be, and the one to copy. |
| `notes-app/` | The step after hello: a guest of its own, which keeps data. |
| `chat-app/` | The reference for an app with a guest of its own. See [Chat](APPS.md#chat-the-reference-app). |
| `jam-app/`, `radio-app/` | Jam, and the radio, which runs jam's `room.js` with a library and no view. See [JAM](JAM.md). |
| `persona-app/`, `circles-app/`, `forum-app/` | See [SOCIAL](SOCIAL.md#how-they-fit-together). |
| `keeper-app/` | The [keeper](SOCIAL.md#keeper-mode) for a node run by seedkernel's own command line, which has no shell to tell those three who is linked. |
| `threadstore/`, `blobstore/` | The two stores those three keep their data in, a guest file each. See [THREADSTORE](THREADSTORE.md) and [BLOBSTORE](BLOBSTORE.md). |
| `shell-app/` | The shell's own app, which the page loads at boot by its pin. |
| `guest-lib/` | Shared guest source: the prelude the builder puts in front of every app's guest (`net.js`, `base.js`, `context.js`), the room pipe for an app that names no guest, and persona's part in the apps on threadstore, and how those pass news on. |
| `view-lib/` | Shared view source: the door to the shell (`app.js`), what the views have in common (`view.js`, `view.css`), and the emoji picker. |

**Nodes with no page** (`node/`)

| File | What it is |
| --- | --- |
| `shell.mjs` | The headless shell. `hostApp` hosts one app with a head, `hostNode` several with none. |
| `radio.mjs` | Starts [a radio](JAM.md#the-radio), on the headless shell. |

**Building and releasing** (`scripts/`)

| File | What it does |
| --- | --- |
| `build-app-bundle.mjs` | Signs every app under `assembly/`, or those named, into `bundle/`. A bundle's version is the time it was built, and seedkernel only takes a higher one. |
| `app-source.mjs`, `author.mjs` | For the builder: reads an app's directory, and the author key. |
| `vendor.mjs` | Copies seedkernel's built host and seedrelay's room client into `browser/vendor/`. It refuses a stale seedkernel build. |
| `clean.mjs` | Deletes `browser/vendor/`, for when a rebuild isn't taking. |
| `package.mjs` | Writes the page as a zip, and each app a page installs, to `release/`. |
| `release.mjs` | Cuts a release: refuses unless this checkout and its siblings are clean, builds, runs every test, packages, tags, and opens a draft on GitHub. |

**Tests**

| Files | What they test |
| --- | --- |
| `scripts/smoke.mjs` | Two nodes with no page, on the real transport: chat, jam, hello, the radio and the shell app. Run it after a seedkernel update. |
| `test/`, `assembly/*/test/` | `npm test`: persona, circles, forum and the keeper in real seedkernel hosts, and their rules and the two stores by themselves. |
| `scripts/e2e.mjs` | The page and every app's view, in a headless Chrome, Edge or Chromium. |
| `scripts/leaks.mjs` | Every way we know for a view to reach a server (`leak-ways.mjs`), tried from a view and from a page nothing holds, in the same browsers. |
| `scripts/bench-threadstore.mjs` | What threadstore costs as it grows. Run by hand. |

What the shell reads of an app (its name, version, description and view) rides in the
bundle's **signed manifest**, under `guest.config.shell`. That entry is **this shell's
convention, not a runtime contract**: the host hands `guest.config` to the guest and
reads none of it. Nothing is read out of a module, so an app needs none.

## Generated and local files (all gitignored)

| Path | What it is |
| --- | --- |
| `bundle/` | Signed bundles: `chat.skb`, `circles.skb`, `forum.skb`, `hello.skb`, `jam.skb`, `keeper.skb`, `notes.skb`, `persona.skb`, `radio.skb`, `shell.skb`. |
| `browser/vendor/` | The vendored runtime the page loads. |
| `browser/shell-bundle.js` | The boot bundle embedded as a JS module, since the page is served from `browser/` and `bundle/` is not. |
| `release/` | What `npm run package` writes: the page as a zip, and the apps. |
| `author.key` | The author signing key, minted on the first build. **Back it up:** the [README](../README.md#quick-start) says why. |
| `radio.key`, `keeper.key` | A radio's and a keeper's node key, minted the first time one is started, so it is the same peer the next time. |
| `keeper-data/` | What a [keeper](SOCIAL.md#keeper-mode) keeps, started here with that `--dir`. |

## Section references in the source

Comments across this repo cite seedkernel sections as bare `§N` (e.g. `§12.4`). Seedkernel
numbers them globally across its docs, and [its
README](https://github.com/arj03/seedkernel/blob/main/README.md#the-rest-of-the-spec) says
which file holds each.

## The seedkernel surface the shell uses

The shell reaches seedkernel only through published entry points of `seedkernel-wasm`. What
each one is and does is seedkernel's to document, in its
[CLIENT](https://github.com/arj03/seedkernel/blob/main/docs/CLIENT.md) guide; this is what the
shell uses them for:

| Import | Used for |
| --- | --- |
| `seedkernel-wasm` | `loadCrypto`, in the bundle builder, the radio and the tests |
| `seedkernel-wasm/platform-web` | `browserPlatform`, the page's platform over the host blob |
| `seedkernel-wasm/platform` | `platformHost`, the host the page's node is stood up by |
| `seedkernel-wasm/host-web.skb` | The host blob without its script, vendored gzipped beside the page and read by the smoke test |
| `seedkernel-wasm/shell-core` | `bootShell`, the headless shell's node |
| `seedkernel-wasm/bundle` | `verifyBundle` on a dropped or offered bundle, `genesisHash` for the digest a consent names, and `isHostService` to tell a host service from another app's service in `requires` |
| `seedkernel-wasm/bundle-author` | Signing, in the offline builders only |
| `seedkernel-wasm/net-ws`, `net-rtc`, `socket-seam` | The page's sockets: a WebSocket to the relay and WebRTC to peers, combined as `transport.channels`. The headless shell takes `net-ws` alone |
| `seedkernel-wasm/fs-node` | `NodeFs`, a store on disk, which a headless node is given to keep its apps' data across restarts |
| `seedkernel-wasm/op-frame` | `writeOp` and `OpArgs`, for calls into an app's guest and into the transport |
| `seedkernel-wasm/fs-idb` | The page's store, in IndexedDB |
| `seedkernel-wasm/fs-memory` | A store in memory: the headless shell's by default, and the page's where the browser keeps nothing |
| `seedkernel-wasm/subkeys` | `deriveNodeKey` and `deriveHybridKey`: the node booted from a seed an app gave, and the public keys a view asks of seeds |
| `seedkernel-wasm/identity` | `identityService` and `appSignScope`: the signature a view asks by a seed's key, under its app's own scope |
| `seedkernel-wasm/transport-bundle` | `transportBundleBytes`, in the headless shell, and the smoke and browser tests |

What the shell builds on them:

- **It drives the shipped transport by its ops**, through `Shell.call` on `_net`: `relay` to
  register, `tell` for what its room client says to the relay, `contact` for this node's
  contact secret, `secrets` for its rooms' secrets, `addr` for each peer it links to, `dial`
  to call one and hear whether it linked, `forget` for one it drops, and `ice` for the STUN a
  call's own connections ask. It follows the relay and its links through `onStatus`. The relay
  is seedrelay, which the shell meets rooms on with seedrelay's own room client.
- **Its own claims are pinned.** `offer/v1`, `shell/v1` and `call/v1` belong to the shell boot
  bundle, which `admit` allows only from the author and app the page was built with. Every
  other bundle goes through the consent gate.
- **Guest source spells `_net` and the transport's `send` op by hand**
  (`assembly/guest-lib/net.js`), since a guest imports nothing. The smoke test runs them
  against the shipped transport.

The page's CSP has no `'unsafe-eval'`: the page imports the host and takes only the host
blob's engine, crypto and transport, rather than evaluating the blob's script. It allows
`'unsafe-inline'` because app views run in sandboxed `blob:` iframes that inherit the page's
policy in a browser with no service workers. The sandbox keeps a view from the page, and what
each view is loaded under (`browser/view-guard.js`) keeps it from the network. The browser JS
entry points are declared in two places, the imports at the top of `shell.js` and `peers.js`
and the import map in `shell.html`, and nothing else in this repo reaches into
`node_modules`. So a seedkernel change that breaks the shell broke a public export, which is the point of the shell living
out here.
