# Forum: threads in a room or a circle

Forum is a proof of concept: a small app to show [persona](PERSONA.md) and
[circles](CIRCLES.md) at work. It has threads of posts in a **space**, which is a seedshell
room or a circle. There is no server: any member who has a thread can give it to another.

## What it shows

Ann, Bob and Carol are in the circle "garden". Ann starts a thread there on her laptop, and Bob
replies.

- **Devices are one person.** Ann replies from her phone. The others see one Ann, with her nick
  and picture, as persona says whose key signed each post.
- **A stolen device is undone.** Ann's phone is stolen, and she retires it from the first post
  that is not hers. That and all after it is gone for everyone, and what she wrote before
  stays.
- **The circle says who is in.** Ann kicks Carol. The others take no new posts of hers and
  serve her none, as circles tells the forum who the members are. The posts of hers they have
  stay.
- **What one loses, another has.** Bob's browser is cleared. Circles gets him the circle back
  from any member linked, and the forum his posts and the threads.

A **room** works the same without circles: whoever has its name can read and post there.

## The model

- A space is a [threadstore](THREADSTORE.md) context, so one author's posts in two spaces never
  share a signature, and each space's are served only to its own readers:

| Space | Context | Read by | Posts taken |
| --- | --- | --- | --- |
| Room | `[1][room id 32]` | the room's members, as the context says | everyone's |
| Circle | `[2][circle id 32]` | the circle's members, as circles says | the members', and this node's own |

- A **thread** is the lanes with its id, one for each device that wrote in it. Its id is the id
  of its first post. It is drawn oldest first (by time, then id), each post with the one it
  answers.
- A **post** is never changed. An **edit** is a post linking the one whose text it replaces,
  and a **deletion** one linking the post it takes away. Only a post's own author's edits and
  deletions count; the newest edit is shown, by time, then id, and a deletion stands over every
  edit.
- A post names its **body** by hash and length, and the body names the **image** it shows, if
  any. Both are blobs of the space ([BLOBSTORE](BLOBSTORE.md)).

```
kind     5 starts a thread: its body is the title, a newline, and the text
         0 replies; its parent is the link (author id ‖ post id) of the post it answers
         1 edits, and 2 deletes, a post of the same author, linked as its parent;
           an edit's body is the post's new text (a start's, its title and text)

body     the text, UTF-8, with no zero byte
         and, when the post shows an image: [0][1][image hash 32][size u32][thumbnail]
```

An image is a JPEG of at most 256 KB. Its thumbnail is one of at most 8 KB, or nothing, and
shows until the image comes, or while nobody who has it is online. An edit keeps the post's
image unless it names another, or none.

## Reading

A node reads a space from each member it is linked to, as it links to them or opens the space:

1. **The end of each author's log,** its last 256 updates, which names their newest threads.
2. **The newest posts,** 30 of each lane, of each author's 10 newest threads and of those held
   that have something new. Of each thread also the start, which has its title.
3. **The texts of those posts.** An image is fetched only when it is shown, from the post's
   author first.

Older threads and posts are read when the user asks for them, a page at a time, or all at once
with **Show all**. What this node's own author wrote is read back to its start, so a node that
lost its posts gets them back.

**What is new is shown as such:** the list says how many posts of others are new in a thread since
its user last saw it on this device. Opened again, it marks those and shows all of them, also
where that is more than a page, as a post may come long after it was written. The other spaces
with something new in their newest threads are marked as well.

**Where a post reaches nobody, the forum says so:** when no member is linked, or none of those
linked lets this node read the circle. It may have been removed, or they do not know yet that it
is in, or have no forum. What it writes is kept, and read by whoever lets it in again.

**News brings its thread:** a member that writes tells the members linked, each reads the
thread from it, and tells those linked to it who were not told
([SOCIAL](SOCIAL.md#passing-news-on)). **A node has its own posts before it writes,** so
that one that lost some writes after them, not over them. It reads from each member once as they
link, and hears of what that one takes later. So a post waits only for a member not read from
yet, or where the node's own log shows more in the thread than it holds.

## What is held for good

Which texts and images of a space a node holds for good follows from the posts it holds and
whose posts it keeps, its own always among them ([below](#who-keeps-what)):

- **the text of every post and edit,** but of a post deleted and its edits;
- **the image each post of those it keeps shows,** as last edited, but of a post deleted. Where
  the newest edit's text is not here, it is the image the post had.

The rest goes to the blobstore's cache of the 20 MB kept last, unless another post of the space
has the same bytes held.

**What a deletion or a cut takes away stays in the cache,** as either may be a thief's
([PERSONA](PERSONA.md#keeping-what-a-removal-drops)). Once the post counts again, its text and
image are held for good again. A log that counts for nothing is kept for 30 days, as it may
count again, and what its posts have a node hold is held as long.

The rule set is a file of its own, `assembly/forum-app/rule.js`, which goes by the posts alone.
`test/forum-rule.test.mjs` holds it to the words above, written out a second time: on every
history of a few posts, in every order, and on long ones at random.

## Who keeps what

**A member can keep another's posts** in a space: every thread they wrote in, whole, with every
image they show. A [keeper](SOCIAL.md#keeper-mode) does that for everyone in the circles it is
in, and for no room.

The view shows who keeps whose posts. It asks each member linked which lanes it holds:

- **A member keeps an author's posts** when it has every lane of theirs this node knows of,
  from its first post.
- **A claim is checked.** A member that claims all of this node's own posts is asked for the
  body of one of them, picked at random.
- **Each answer is kept with its time,** so a member offline still shows. It goes after 30
  days, or once its member leaves the circle.

## Requests and storage

The bundle needs `_net`, `identity`, `fs`, `timer`, `persona` and `circles`. Under the `forum` protocol
it speaks only threadstore's requests, blobstore's and `news`, with the space as the context. In its
`fs` scope, beside their keys, it has:

| Key | |
| --- | --- |
| `keeper` | present on a keeper, once its operator called `keep` |
| `kw.<context>.<author>` | this node keeps that author's posts in the space |
| `seen.<context>.<thread>` | `{ "<author>.<ref>": end }`: how far each lane of the thread went as its user last saw it here, for the list and the thread to show what is new |
| `hold.<context>.<peer key>` | `{ at, lanes: [{ author, ref, thread, start, end }], proved }`: what a member last said it holds |

The calls its view makes are in `assembly/forum-app/guest.js`.

## Open questions

- **No text is pushed.** A reader fetches the texts of the posts it took in a second round
  trip.
- **A long thread's start is slow to find.** It is read back to through the lanes held, one
  after another, at 109 bytes a post.
- **A lane older than the log held goes unseen** until its thread is opened, or the log is
  paged back past it.
- **Nothing says who holds a blob.** A text or image is asked of members who may not have it.
