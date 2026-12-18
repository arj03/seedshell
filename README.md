# seedshell: an app shell, and its apps, for [seedkernel](https://github.com/arj03/seedkernel)

seedshell is a browser page that hosts seedkernel apps. The **shell** owns what is the
same for every app: this node's identity, the relay, rooms, peers and contacts,
installing and offering apps, and calls. It knows nothing about what any app does.

An **app** is a signed bundle (`.skb`) that carries everything of its own: a confined JS
**guest** that is its behaviour, an HTML **view** the shell runs in a sandboxed iframe,
and any pure WASM modules the guest drives. The shell passes bytes between a view and its
guest and reads none of them, so a new version of an app is a new bundle, and the shell
does not change. The apps here:

| App | What it is |
| --- | --- |
| **Chat** | Text and images, in rooms and in direct chats. |
| **Jam** | A room's chat with emoji reactions, and a playlist the room keeps and plays together: FLAC and Ogg Vorbis files streamed from peer to peer as they are. |
| **Hello** | The least an app can be, an `app.json` and a page, and the one to copy. |
| **Notes** | The step after hello: a guest of its own that keeps each room's notes. |
| **Radio** | A jam room member with no page, run from a console with a directory of music behind it. |
| **Persona** | A name that outlives keys: made from a recovery phrase and restored with it by a linked peer or keeper that holds its history, with a nick and a small picture, which is what the shell and every app call it. It serves the `names` the other apps read. |
| **Circles** | Shared members, joined only by asking, with Matrix's knock, kick, ban and ranks. Other apps on the node ask it who is in. |
| **Forum** | Threads in a room or a circle, with edits and deletions of your own posts, synced by thread and served only to the space's members. |
| **Keeper** | A circles member with no page, run from a console, that keeps every member's posts, circles and persona on disk, for whoever loses theirs. |

Peers meet on a [seedrelay](https://github.com/arj03/seedrelay) and move to WebRTC when
they can. The shell lives outside the seedkernel repo because an app is a consumer of the
runtime, not part of it: it reaches seedkernel only through the published entry points of
`seedkernel-wasm` (seedkernel's
[CLIENT](https://github.com/arj03/seedkernel/blob/main/docs/CLIENT.md) guide).

More in [docs/](docs/): [APPS](docs/APPS.md) (writing an app, and chat's wire),
[JAM](docs/JAM.md) (jam and the radio), [SOCIAL](docs/SOCIAL.md) (persona, circles, forum
and the keeper, as built) and [ARCHITECTURE](docs/ARCHITECTURE.md) (trust model, files, and
the seedkernel surface). Persona, circles and forum have a design each, which says why they
have their shape: [PERSONA](docs/PERSONA.md), [CIRCLES](docs/CIRCLES.md),
[FORUM](docs/FORUM.md), and the two stores circles and forum keep their data in,
[THREADSTORE](docs/THREADSTORE.md) and [BLOBSTORE](docs/BLOBSTORE.md).

## Quick start

It needs Node ≥ 22 and checkouts of seedkernel and seedrelay beside this one, which it
uses as `file:` dependencies (`../seedkernel/WASM`, `../seedrelay`).

```sh
cd ../seedkernel/WASM && npm install && npm run build
cd ../../seedshell && npm install && npm run build
npm run relay        # the relay; prints its URL
npm run serve        # in another terminal: http://localhost:3000/shell.html
```

Open the page in two browsers (a browser is one node: another profile, or a private window,
is a second), join the same room on the **Network** tab in both, and drop `bundle/chat.skb`
(or `jam.skb`, or `hello.skb`) on the **Apps** tab of each. Persona, circles and forum go in
that order, `persona.skb` first: an app is installed only once the apps it needs are.

| Script | What it does |
| --- | --- |
| `npm run build` | Signs every app under `assembly/` into `bundle/<app>.skb`, and the shell's boot bundle, then vendors the runtime. |
| `npm run build:apps` | Signs the apps only. `npm run build:apps -- assembly/jam-app` signs just one. |
| `npm run vendor` | Copies the built seedkernel host, its host blob and seedrelay's room client into `browser/vendor/`. |
| `npm run relay` | Starts a seedrelay on port 8080, with STUN on UDP 3478 and 3479. |
| `npm run serve` | Re-vendors, then serves `browser/` on port 3000 with caching off. |
| `npm run radio -- <dir>` | Starts a [radio](#the-radio) on a directory of music. |
| `npm run keeper -- …` | Starts a [keeper](#a-keeper-for-your-circles) for circles. |
| `npm run smoke` | Headless test: two shells, the real apps, an upgrade in place, offers and call signals. Run it after every seedkernel update. |
| `npm test` | Threadstore's and blobstore's rules and goal posts, persona, circles and forum in real seedkernel hosts, and a keeper with members on a real relay. Run it after a change to those apps' guests. |
| `npm run e2e` | The page in a real headless Chrome, Edge or Chromium, tabs and a relay, the radio and a keeper. Run it after a change to the shell or an app's view. |
| `npm run clean` | Deletes `browser/vendor/`. |
| `npm run package` | Writes the current build to `release/`: the page as `seedshell-<version>.zip`, and each app a page installs as its own `.skb`. |
| `npm run release` | Builds from clean checkouts, runs every test, packages, tags `v<version>` and opens a draft GitHub release. |

The first build mints the author key `author.key`. **Back it up.** Bundles signed under a
new key are a different author, so peers can no longer upgrade in one click from your
earlier ones.

## Deploying

The page is static files, with the seedkernel runtime vendored in. Unzip
`seedshell-<version>.zip` from a
[release](https://github.com/arj03/seedshell/releases/latest), or the one `npm run
package` writes, on any web server, and open `seedshell/` over HTTPS. Its users also need a [seedrelay](https://github.com/arj03/seedrelay) they can reach over `wss://`.
The release carries the apps as their own files: download one and drop it on the **Apps**
tab.

The page pins the shell's boot bundle to the author who built it, and a release ships
the `host-web.skb` that seedkernel published: `npm run release` downloads it from
seedkernel's release and vendors it in place of the one a checkout signs.

## Using the shell

**One node per browser.** The browser mints an Ed25519 identity on its first start and
keeps it in `localStorage`, so it is the same peer after a reload or a restart. What the node
keeps (its apps, their data, its rooms, contacts and relay) is in IndexedDB, one store per
node key. One tab runs the node at a time: another tab says it is open elsewhere and offers
**Use it here**, which moves it. For a second peer on one machine, use another browser
profile or a private window.

**Nicks are an app's.** The shell has none of its own. An installed app that serves
`names`, such as [Persona](#persona-circles-and-forum), says what this node and its peers
are called, and the shell hands that to every app in the context. Without one, every peer
is the start of its key.

**A key from a seed.** An app may ask to restart the browser as the node a seed of its own
gives, as a persona app does to make it one epoch of a persona, a name that outlives keys,
restored from a recovery phrase on a new device with a peer or keeper that holds its history.
The shell asks you first, keeps the seed on the device, and *My key* on the **Network** tab
says where the key came from, with a way back to the browser's own, which forgets the seed
and what was kept for it.

**What is kept.** *Kept in this browser* on the **Network** tab says whether the browser
promised to keep the page's storage (with a button to ask it), how much it holds, and how
much each app keeps. Removing an app deletes what it kept.

**Apps.** Drop a `.skb` on the **Apps** tab to install it, or a newer one of an installed
app to upgrade it. The row is the permission prompt: who wrote the app, the protocols and
services it **serves** and what it **reaches** (the network, signing in its own name, a
keyspace of its own, a timer, or another app's service), read off its signed manifest. A
bundle reaching for the node's sockets or host is refused, and so is one reaching another
app's service until an app serving it is installed; an app another stands on is not removed
until that one is. **Open** puts an app's view in
front; a bundle that only serves other apps has none. A node holds six apps beside the shell's own two bundles. What an app
stores lasts until the tab is reloaded.

**Offers.** Peers hand each other bundles. An offer shows the same row, is verified
against its author's signature, and installs on one click. It waits only as long as the
page.

**Rooms.** **Connect** puts the node on the relay in the URL field; **Join** joins a room
(`global` if none is typed), connecting first if needed. Anyone with a room's name can
join it, so **Random** gives a name an ending nobody can guess. Each room has a **Copy
link** (`…/shell.html#room=<name>`) and a **Leave**. The relay sees a hash of each name,
never the name.

**Contacts.** A contact is a peer you link to by key, room or not: **Add peer** beside a
room-mate, or under the Peers list with a contact link. A peer that adds you by your
contact link is added back, since you gave it your secret; one you only share a room with,
or any that adds an open node, is shown under Peers on the Network tab, and is your contact
only once you press **Add back** there. **Remove peer**
undoes it at both ends. The node's **contact secret** gates who may call it: a caller who
shares no room with you must present it, and a wrong one is refused silently. **Copy contact link** gives
`…#pk=<key>&s=<secret>`. Emptying the field makes the node public. Links carry what they
share in the URL fragment, which browsers never send.

**Relay secrets.** A relay takes only nodes that hold its secret, which the URL it prints
carries: `ws://<relay key>.<secret>@host:port`. Paste the whole URL, or put the secret in
**Relay secret**. Get it from whoever runs the relay. The relay forwards only ciphertext.

**Calls.** The call bar on the **App** tab is the shell's: **Start call** rings the
conversation open in the app (a room's linked members, or one peer), and the bar names
who that is. A peer receives nothing until it presses **Accept call**. **Mute** and **Stop
video** work separately. The page holds the media, since a sandboxed view cannot be
granted a camera or microphone.

**Direct or relayed.** The Peers list shows each peer as `direct` once its link moved to
WebRTC, or `via relay`. The peer pill in the top bar turns green once every link is
direct.

**Other devices.** `localhost` is a secure context, so plain HTTP is enough on one
machine. Another device needs the page over HTTPS and a relay it can reach (`wss://`).

## Persona, circles and forum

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
next key, which it committed to when it was made, after which the old one counts for nothing.
The new node fetches the log from the witness and signs its record. The forum gets your own
posts back from the members who hold them, thread by thread, and fetches your part of a
thread before you write in it again. Write in a thread only while someone who has your posts
there is linked: if nobody linked has them, what you write now takes their place.

**Circles.** Nobody is put in a circle: everyone asks. **Create** a circle, and give its
**code** (shown on the circle) to whoever should join, by any channel. They paste it under
**Join a circle** and **Ask to join**; their request reaches the members they are linked to,
and any member can **Accept** it. The one let in is told by a push and reads the circle from
then on. Removing works by rank, as Matrix's power levels: the owner names admins (**Make
admin**), an admin removes members and the owner anyone. **Kick** puts someone out until they
ask again and a member accepts; **Ban** keeps them out until the ban is lifted (**Unban**) by
whoever banned them or by the owner. [CIRCLES](docs/CIRCLES.md) says why, and how close this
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

## Trust model

**An app is trusted code, as a browser extension is.** Installing it is the decision. The
shell keeps the consent row true: an app cannot reach the node's keys or the sockets, it
signs only in its own scope, its view can make no request of its own, and it sends only under the protocols it
claims. It does not contain an app that misuses what it was granted, so install apps from
authors you trust. **Peers are strangers**: what one sends is attributed to its
authenticated key and nothing more. The full model is in
[ARCHITECTURE](docs/ARCHITECTURE.md#trust-model).

## Writing an app

Copy `assembly/hello-app/`, give the copy its own label in `app.json`, and run
`npm run build`:

```json
{ "app": "hello", "api": 3, "ui": "ui.html" }
```

Every directory under `assembly/` with an `app.json` is signed into `bundle/<app>.skb`.
Hello names no guest, so it gets the room pipe, and its view talks to the room through
one object, `app`: `onContext`, `cast`, `onFrame`, `ready()`. Notes is the next step, a guest
that keeps data, and chat the reference for an app with a guest of its own. [APPS](docs/APPS.md) has the whole contract.

## The radio

A jam room member with no page, with a directory of FLAC and Ogg Vorbis files for the
room to play from. A room it is in keeps its chat and list after the last tab closes.

```sh
npm run radio -- ~/Music --relay ws://<relay key>.<secret>@localhost:8080
                 [--room <name>] [--relay-secret <secret>] [--key <file>]
```

The room is `global` unless named. Its key is kept in `radio.key`, so it is the same peer
next time. Node has no WebRTC, so its links stay on the relay. How it works is in
[JAM](docs/JAM.md#the-radio).

## A keeper for your circles

A browser keeps what its apps hold, but it can be cleared, lost or offline, and a member's
posts can then come back only from the members online. A **keeper** is a member that always
is: a node with no page that joins circles like any member and keeps every member's data
whole, on disk: their forum posts in the circle's space and the images those show, every lane
of the circle, and every member's persona log and profile. It joins as anyone does, by
asking, and writes nothing but its own persona's record.

```sh
npm run keeper -- --relay ws://<relay key>.<secret>@localhost:8080 --room <room> --join <circle code>
                  [--join <another code>]... [--relay-secret <secret>] [--dir keeper-data]
                  [--key keeper.key] [--nick keeper] [--every 60]
```

It runs `bundle/persona.skb`, `circles.skb` and `forum.skb`, so build first. The room is only
where the keeper meets members on the relay; it keeps nothing of a room. It stores in
`--dir`. It is a persona of its own key, as a browser with no phrase is: `--key` keeps the
key, minted on its first start, so after a restart it is the same peer and persona, holding
the same data: back up both. `--nick` is its nick, which members see it by. It catches up on
everything when it starts and every `--every` seconds, printing what it holds:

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
may read, and they answer only with its own. How it works is in
[SOCIAL](docs/SOCIAL.md#keeper-mode).

## Troubleshooting

- **The shell fails in ways that look like seedkernel bugs after a rebuild.** A stale
  cache. Hard-reload; `npm run serve` turns caching off. If a rebuild still doesn't take,
  `npm run clean && npm run build`.
- **`npm run vendor` refuses with a staleness error.** Rerun `npm run build` in
  `../seedkernel/WASM`.
- **`seedkernel-wasm not found`.** The sibling checkouts are missing or misnamed.
- **`npm run smoke` can't find the boot bundle.** Run `npm run build` first.
- **`npm run e2e` finds no browser.** Set `E2E_BROWSER` to the path of Chrome, Edge or
  Chromium.
- **Peers never appear.** Both tabs need the same relay URL and the same room.
- **The relay reads as unreachable, but it is running.** It is private: enter its secret
  in **Relay secret**.
- **A contact shows `no answer`.** It is offline, on another relay, or wants a contact
  secret this node didn't present. Enter its secret on its row and **Connect**.
- **A dropped `.skb` is refused, or an offer never shows.** The notice says why, and the
  App tab's **Diagnostics** for an offer: it failed verification, or it is not an app this
  shell runs (another contract version, or it reaches a host service no app is granted).
- **`this node already holds its 8 app slots`.** Remove an app to install another.
- **A button in a view does nothing, or a font or image is missing.** Views run with no
  network and no inline handlers; see [The view](docs/APPS.md#3-the-view-uihtml).
- **Jam shows what is playing, with no sound.** Press **Tune in**.
- **A track in jam says `nobody here has it`.** Whoever held its audio has left. Remove it
  and add the file again, or start a radio with the file in its directory.
- **The forum shows no circles.** Install Circles, and be in a circle: ask to join with its
  code, and have a member you are linked to accept.
- **Nobody sees my request to join.** It reaches only the members you are linked to now or
  link to later: join a room with one of them. A member who holds you in already drops it.
- **A circle member shows `key not known yet`.** A member's persona comes from a linked peer
  that has its log; link to the member, or to whoever let them in.
- **Persona says the log is not here yet.** A new device needs the persona's log from a
  peer that holds it: join a room with someone who has met the persona.
- **Persona says this key no longer counts.** The persona has moved on to another device's
  key. Link to a peer that holds the log, restore from the phrase and move it here again, or
  forget it on this device.
- **Using a persona does not restart the browser.** The shell asks before it restarts:
  look for its dialog. When it does not restart, the Persona view says why.
- **A cleared browser does not get its circle back from the keeper.** Its Circles app asks
  each peer it links to which circles it is in: check both are in the same room on the same
  relay, that the browser has the same key as before (a persona's, or its own), and that the
  keeper asked to join the circle (`--join`) and a member accepted it (it prints
  `holds 1 circle(s)` and up once it is in).
