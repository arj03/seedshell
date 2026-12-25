# Forum: threads in a room or a circle

Forum is threads of posts in a **space**: a seedshell room or a circle. Each member's posts in
a thread are a threadstore lane of their own, signed by its author and served by any member
holding it, so a thread needs no server and no member online but one that holds it. A post's
text, and an image it shows, are blobs, fetched when they are shown.

## The model

- A **space** is a threadstore context, so one author's posts in two spaces never share a
  signature, and each space's are served only to its own readers:

  | Space | Context | Read by |
  | --- | --- | --- |
  | Room | `[1][room id 32]` | the room's members, as the context says |
  | Circle | `[2][circle id 32]` | the circle's members, as the circles service says |

- A **thread** is the lanes with its id: one per member who wrote in it, and one more for each
  new key a member's persona has signed with since. Its id is the id of its first post.
- A **post** is never changed. An **edit** is a post linking the one whose text it replaces,
  and a **deletion** one linking the post it takes away. Only a post's own author's edits and
  deletions count; the newest edit is shown, by time, then id, and a deletion stands over every
  edit. An edit's time is past that of the one before it, as another device's clock may be
  ahead.
- A post names its **body** by hash and length. The body is a blob of the space, fetched with
  the posts and kept for as long as the post is. An **image** is another blob, which the body
  names, fetched only when it is shown.
- **In a circle, only members' posts are taken,** besides this node's own. In a room, every
  author's are.

A thread is drawn from every member's lane of it, oldest first (by time, then id), each post
with the post it answers. The list of a space's threads is newest first, each titled by the
first line of its start's text; a thread whose start is not held is left out. It shows the
newest 30 threads held, and a page more each time older threads are asked for, so what it
costs grows with the page, not with the space: each author's log names their threads newest
first, so the list reads their lanes in that order, merged by time, until the page is full.

## Posts

```
kind     5 starts a thread: its body is the title, a newline, and the text
         0 replies; its parent is the link (author id ‖ post id) of the post it answers
         1 edits, and 2 deletes, a post of the same author, linked as its parent;
           an edit's body is the post's new text (a start's, its title and text)

body     the text, UTF-8, with no zero byte
         and, when the post shows an image: [0][1][image hash 32][size u32][thumbnail]
```

- **An image is a JPEG of at most 256 KB,** named by its hash. The thumbnail in the body is a
  JPEG of at most 8 KB, or nothing, so every holder of the post shows it before the image
  comes, or when nobody who has the image is online.
- **An edit keeps the post's image** unless it names another, or none.

## Reading

A space is read by thread. On opening it, and on linking to a member of it, a node catches
up from the members linked:

1. **The end of each member's log,** its last 256 updates, which names their newest threads.
2. **The threads to take:** those the view asks for, and of those the logs show something new
   in, each member's 10 newest, those held already, and every thread of an author kept here,
   this node among them. With nothing new, nothing is asked. An author kept here has its log
   read back to its start, so that a node that lost its own posts gets them back.
3. **The bodies** those posts name that are missing, from the same members, 30 at a time. A body of
   a post deleted, or of an edit of one, is not asked for. One still missing from before is asked
   of each member as the space, or its thread, is read from it.

Each member is read from by itself, a few threads or bodies at a time until there is no more
(APPS.md, What an app reads from its peers), and the view draws again as they come. A thread is
always read with the logs, as a log says when each post was signed, and so which of them count once
a device is retired.

**A thread is read from its newest posts.** Of each member's lane not held yet the newest 30
posts are taken, and the thread's start, whose first line is its title: until that is held, lanes
are read back towards it, and then its author's, which may have changed it. Where that was cut off,
listing the thread goes on with it. A thread opens at its start and its newest 30 posts held, and
says how many older ones are not here. **Asked for older posts,** it shows 30 more of those held,
and once those run out takes 30 more of each member's lane. A reply to a post not shown says that
it answers an older one. This node's own lanes, and those of an author kept here, are held from
their start.

A thread is synced when opened, and before this node writes in it. **Asked for older
threads,** the list shows a page more of those held, and once those run out the node takes
each member's 10 newest it does not hold, reading back 256 more updates first of a member's
log whose part held names fewer, until it is held from its start.
**Asked to show all,** it takes the whole space instead, every log and lane from its start,
until it restarts. A thread once held stays held. **Unread** is the count of posts the logs
held show in lanes not held. **There are older threads** while more are held than the list
shows, the logs held show a thread not held, or a log is held from past its start.

**A push brings its thread:** a member that writes pushes the thread to the space's members
linked, and each reads it from the sender, with the logs. So whoever has a thread also has the log
that names it, and can hand both to a newcomer.

## Writing

A post extends this node's lane, so the node syncs first: a new thread, this node's history
in the space; a reply, edit or deletion, that thread. So a node that lost its posts writes
after them, not over them. Then it keeps the body for good, publishes, and pushes the thread
to the members linked.

**Deleting** lets go of the text of the post and of its edits, and the image it shows, here and
on every holder as the deletion arrives (What is held for good).

## Images

The view asks for an image when it scrolls into view. The node fetches it from the members
linked, the post's author first, and blobstore checks it against the hash the signed post
names. It comes into the blobstore's cache of the 20 MB kept last, which counts as no copy,
unless it is to be held for good.

## What is held for good

Which texts and images of a space a node holds for good follows from the posts it holds and
whose posts it keeps, its own always among them (Keeping):

- **the text of every post and edit,** but of a post deleted and its edits;
- **the image each post of those it keeps shows,** as last edited, but of a post deleted. Where
  the newest edit's text is not here, it is the image the post had.

The rest goes to the blobstore's cache, unless another post of the space has the same bytes
held. So an image that an edit takes the place of goes there, and so do a member's images once
this node stops keeping their posts.

**What a deletion or a cut takes away stays in the cache,** as either may be a thief's
(PERSONA.md, Keeping what a removal drops). Once the post counts again, its text and image are
held for good again. A log that counts for nothing is kept for 30 days, as it may count again,
and what its posts have a node hold is held as long.

It is worked out in a thread as posts come to it or are written there, and in the whole space
each time that is caught up on, as other posts may count since.

The rule is a file of its own, `assembly/forum-app/rule.js`, which goes by the posts alone: it
asks nobody and waits for nothing. `test/forum-rule.test.mjs` holds that file against the rule
above, written out a second time: on every history of a few posts, in every order, and on long
ones at random. And it checks what the forum then holds, on a real blobstore.

## Keeping

**A member can keep another member's posts** in a space (`keepWhole`): every thread with a
post of theirs is taken from then on, with every image they show, held for good.
It is that member's backup on this node.

**A keeper** is a node that keeps every circle space it is in: once `keep` is called, it takes
every log, lane and image of each, keeps them current as members push and link, and serves them
back to a member whose node lost them. It writes nothing, and takes nothing of a room: a room
is only where it meets members.

## Who keeps what

The view shows, for the space, who keeps whose posts (`copies`). Each linked member is asked
what it holds of the space (threadstore's `LIST`): each lane, by author, key and thread, with
where it starts and ends.

- **A member keeps an author's posts** when it has every lane of that author this node knows
  of, from its first post. One with only some of their threads, or only a lane's end, is no
  copy.
- **A claim is checked.** A list is unsigned, so a member that claims all of this node's own
  posts is asked for the body of one of them, picked at random, as a blob (`proves`).
- **Each answer is a receipt** kept with its time, so a member offline still shows, as of when
  it last answered. A receipt goes after 30 days, or once its member leaves the circle.

For each author the view shows how many posts are known of and how many are here, and for
each holder whose posts it keeps and whether it has the newest.

## Requests

Under the `forum` protocol, forum speaks only threadstore's requests (`READ`, `LIST`, `OLDER`,
`PUSH`) and blobstore's (`BLOBS`), with the space as the context, as `{ threadstore: frame }`
and `{ blobs: frame }`. Who may read is the space's, judged on the key the transport
authenticated.

## Storage

In the app's own `fs` scope, beside threadstore's keys (`t.`, `d.`) and
blobstore's (`x.`, `xc.`, `xu.`):

| Key | |
| --- | --- |
| `keeper` | present on a keeper, once `keep` is called |
| `kw.<context>.<author>` | this node keeps that author's posts in the space |
| `hold.<context>.<peer key>` | `{ at, lanes: [{ author, ref, thread, start, end }], proved }`: what a member last said it holds |

## The view's calls

| Call | What it does |
| --- | --- |
| `spaces` | the rooms and circles this node is in |
| `catchUp(space, thread?)` | has what is new in the space, or in a thread if one is named, read from each member linked. It waits for none of them: the view draws what is held, and again at each `{ type: "changed", space }` the guest renders as something came |
| `open(space, count)` | answers the newest `count` threads held, or a page of 30, newest first, with the count to ask again from (a thread whose start is not held takes a place unshown); how many posts are unread; and whether there are older threads, held or to take |
| `older(space, count)` | as `open` with a page more than `count`, and once those held run out a page of older threads is read |
| `all(space, count)` | as `open`, and takes the whole space from now on |
| `thread(space, thread, count)` | the thread's start and its newest `count` posts, or 30, as shown, with that count; whether there are older ones; and how many are not here |
| `olderPosts(space, thread, count)` | as `thread` with 30 more than `count`, and once those held run out older posts are read |
| `image(space, thread, hash)` | the image a post of the thread shows: held, or fetched |
| `start`, `reply`, `edit`, `delete` | write, as under Writing; only this node's own posts can be edited or deleted |
| `profiles(ids)` | the authors' nicks and pictures, from the persona service |
| `copies(space)` | who keeps what |
| `keepWhole(space, author, on)` | keep a member's posts, or stop |
| `keep` | a keeper's call, made by its script and never by the view |

## On seedkernel and seedshell

| Need | seedkernel / seedshell |
| --- | --- |
| Lanes | threadstore's driver, under the forum's scope and protocol |
| Bodies and images | blobstore's driver, under the same |
| Names | the `persona` service, through the names threadstore reads |
| Circle spaces | the `circles` service: `circles`, `members`, `isMember`, `version` |
| Room spaces | the rooms and linked peers in the app's context |
| Hashes | `crypto/sha256` |
| Storage | `fs/*`, scoped to the app |

The bundle needs `_net`, `identity`, `fs`, `persona` and `circles`.

## Open questions

- **No body is pushed.** A reader fetches the bodies of the posts it took after the sync, in a
  second round trip: with threadstore's first read of a thread, two in all.
- **A thread's start can cost more than its newest posts.** It is found by reading back the lanes
  held from past their first post, one after another, so a newcomer to a long thread may read
  several whole, at 109 bytes a post and without their text.
- **A lane older than the log held goes unseen until its thread is opened.** A thread held is
  asked for only when a log shows something new in it, so a member's lane in it whose update
  is before where that member's log held starts is taken when the thread is opened, or the
  log is paged back past it.
- **Nothing says who holds a blob.** A body or image is asked of the members linked, who may
  not have it.
