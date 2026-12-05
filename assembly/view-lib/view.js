// What the views of persona, circles and forum share, put in front of each view's own
// script, after app.js (which gives `app`): text to bytes and back, the DOM helpers, a call
// of the guest in JSON, the notice line each view shows errors in, and a persona's picture.
const enc = new TextEncoder(), dec = new TextDecoder();
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const k of kids) e.append(k);
  return e;
};
/** The start of a key or id in hex, for showing it. */
const short = (h, n = 8) => (h ? h.slice(0, n) : "?");
/** Call the guest with a JSON request: its JSON answer, `{ ok, error?, ... }`. */
const call = async (request) => JSON.parse(dec.decode(await app.call(enc.encode(JSON.stringify(request)))));
const notice = (text) => { $("notice").textContent = text ?? ""; };
const run = (fn) => fn().catch((e) => notice(String(e.message || e)));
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
 *  it fits, or null if even the smallest does not. As chat makes its images. */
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

/** An object URL for JPEG bytes given in hex, made once per picture. */
const pictureUrls = new Map();
function pictureUrl(hex) {
  if (!hex) return null;
  let url = pictureUrls.get(hex);
  if (!url) {
    url = URL.createObjectURL(new Blob([fromHex(hex)], { type: "image/jpeg" }));
    pictureUrls.set(hex, url);
  }
  return url;
}

/** A small round picture of a persona, or nothing when it has none. */
const avatar = (hex, cls = "avatar-sm") => (hex ? el("img", { className: cls, src: pictureUrl(hex), alt: "" }) : "");

/** The header's line saying who this node is: its persona's nick and picture, or, with no
 *  nick, the start of its id and where a nick comes from. */
function drawWho(id, profile) {
  if (!id) { $("who").textContent = ""; return; }
  const who = profile?.nick
    ? `you are ${profile.nick}`
    : `you are ${short(id)} · no nick: set one in the Persona app`;
  $("who").replaceChildren(avatar(profile?.picture), who);
}
