// The emoji picker, for a view with text to write or reactions to give. It is put in front of
// the view's own script after view.js (which gives `el`), with emoji.css beside it, and makes
// its own place in the page.
//
//   openPicker(anchor, onPick)     open it at an element: onPick(emoji) once one is picked
//   emojiButton(button, field)     have a button put one where the cursor is in a field
//   addEmoji(...emoji)             more to pick from, after those every app has
//   onlyEmoji(text)                whether a text is a few emoji and nothing else

const picker = el("div", { id: "picker", hidden: true });
document.body.append(picker);
/** What hears the emoji picked, while the picker is open. */
let picked = null;

function addEmoji(...emoji) {
  for (const one of emoji) {
    const b = el("button", { type: "button", textContent: one });
    b.addEventListener("click", () => {
      const done = picked;
      closePicker();
      done?.(one);
    });
    picker.append(b);
  }
}
addEmoji("👍", "❤️", "😂", "🎉", "🔥", "👀", "😍", "🤩", "😎", "🥳", "😭", "😮", "🙏", "👏", "💯", "✨",
  "😀", "😊", "😉", "🙂", "🤗", "🤔", "😅", "🙃", "😇", "🥲", "😴", "😡", "💔", "💜", "🧡", "💚",
  "⭐", "🌈", "☕", "🍕", "🍻", "🚀", "👎", "🤝", "🙌", "💡", "📌", "✅", "❓", "❗", "🎶", "📷");

/** Open the picker above `anchor`, or under it where there is no room, inside the page. */
function openPicker(anchor, onPick) {
  picked = onPick;
  picker.hidden = false;
  const a = anchor.getBoundingClientRect(), p = picker.getBoundingClientRect();
  const left = Math.max(6, Math.min(a.left, window.innerWidth - p.width - 6));
  const above = a.top - p.height - 6;
  const top = above >= 6 ? above : Math.min(a.bottom + 6, window.innerHeight - p.height - 6);
  picker.style.left = `${left}px`;
  picker.style.top = `${Math.max(6, top)}px`;
}
function closePicker() {
  picker.hidden = true;
  picked = null;
}
document.addEventListener("pointerdown", (e) => {
  if (!picker.hidden && !picker.contains(e.target)) closePicker();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closePicker();
});

function emojiButton(button, field) {
  button.addEventListener("click", () => openPicker(button, (emoji) => {
    field.setRangeText(emoji, field.selectionStart, field.selectionEnd, "end");
    field.focus();
  }));
}

/** Views draw such a text large. */
const onlyEmoji = (text) => text.length <= 12
  && /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\s)+$/u.test(text)
  && /\p{Extended_Pictographic}/u.test(text);
