// What the views of chat, persona, circles and forum share, put in front of each view's own
// script, after app.js (which gives `app`): the DOM helpers, the notice line a view shows
// errors in, pictures made small enough to send, and a persona's picture.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const k of kids) e.append(k);
  return e;
};
/** The start of a key or id in hex, for showing it. */
const short = (h, n = 8) => (h ? h.slice(0, n) : "?");
const notice = (text) => { $("notice").textContent = text ?? ""; };
const run = (fn) => fn().catch((e) => notice(String(e.message || e)));
/** Call `fn` each time the view is shown: the shell hides the views not in front, and never
 *  loads one again. */
const onShown = (fn) => new IntersectionObserver((seen) => {
  if (seen.at(-1).isIntersecting) fn();
}).observe(document.body);
/** Put `text` on the clipboard, from a click. A sandboxed view has no clipboard API, but it
 *  may still copy a selection. */
function copyText(text) {
  const box = el("textarea", { value: text, readOnly: true });
  document.body.append(box);
  box.select();
  const copied = document.execCommand("copy");
  box.remove();
  notice(copied ? "Copied." : "Copy failed: select the text and copy it yourself.");
}

/** A picked image file as JPEG bytes of at most `maxBytes`, its longer side at most `side`
 *  pixels, or cropped to a centred square of `side` with `square`: smaller and rougher until
 *  it fits, or null if even the smallest does not. */
async function encodeJpeg(file, { side, maxBytes, square = false, minSide = Math.min(side, 48) }) {
  const bitmap = await createImageBitmap(file);
  const longer = Math.max(bitmap.width, bitmap.height), shorter = Math.min(bitmap.width, bitmap.height);
  for (let s = Math.min(square ? shorter : longer, side); ; s = Math.round(s * 0.75)) {
    const canvas = document.createElement("canvas");
    if (square) { canvas.width = canvas.height = Math.max(1, s); }
    else {
      canvas.width = Math.max(1, Math.round(bitmap.width * s / longer));
      canvas.height = Math.max(1, Math.round(bitmap.height * s / longer));
    }
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    if (square) {
      const sx = (bitmap.width - shorter) / 2, sy = (bitmap.height - shorter) / 2;
      ctx.drawImage(bitmap, sx, sy, shorter, shorter, 0, 0, canvas.width, canvas.height);
    } else ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const q of [0.9, 0.8, 0.7, 0.6, 0.5]) {
      const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", q));
      if (blob && blob.size <= maxBytes) return new Uint8Array(await blob.arrayBuffer());
    }
    if (s <= minSide) return null;
  }
}

/** An object URL for JPEG bytes. */
const jpegUrl = (jpeg) => URL.createObjectURL(new Blob([jpeg], { type: "image/jpeg" }));
/** The same, made once per `key`, which names those bytes for good; null for none. */
const pictureUrls = new Map();
function pictureUrl(key, jpeg) {
  if (!jpeg?.length) return null;
  if (!pictureUrls.has(key)) pictureUrls.set(key, jpegUrl(jpeg));
  return pictureUrls.get(key);
}

/** A small round picture of a persona's profile, or nothing when it has none. */
const avatar = (profile, cls = "avatar-sm") => (profile?.picture
  ? el("img", { className: cls, src: pictureUrl(profile.hash, profile.picture), alt: "" }) : "");

/** The header's line saying who this node is: its persona's nick and picture, or, with no
 *  nick, the start of its id and where a nick comes from. */
function drawWho(id, profile) {
  if (!id) { $("who").textContent = ""; return; }
  const who = profile?.nick
    ? `you are ${profile.nick}`
    : `you are ${short(id)} · no nick: set one in the Persona app`;
  $("who").replaceChildren(avatar(profile), who);
}
