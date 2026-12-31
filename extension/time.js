// Times in the drop-down and above the marks: how they are written, read and edited.

function fmt(sec) {   // 83.5 -> "1:23.5"
  if (sec == null) return "--:--";
  const t = Math.max(0, Math.round(sec * 10) / 10);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const ss = s.toFixed(1).padStart(4, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// "83", "1:23.5" or "1:02:03" -> seconds, else null. Also reads Arabic digits.
function parseTime(text) {
  const s = text.trim().replace(/[\u0660-\u0669]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[,\u066B]/g, ".");
  if (!/^(\d+:){0,2}\d+(\.\d*)?$/.test(s)) return null;
  return s.split(":").reduce((sum, x) => sum * 60 + parseFloat(x), 0);
}

// Makes a text box edit a time part by part. A click selects the hours, minutes or seconds; typing replaces
// them, ":" goes to the next part, and the up and down keys change them by one. save() is called to store it.
function timeField(input, save) {
  let first = 0, before = "";   // first: the part the user started typing in
  const parts = () => input.value.split(":");
  const current = () => input.value.slice(0, input.selectionStart).split(":").length - 1;
  function select(i) {
    const p = parts(), from = p.slice(0, i).join(":").length + (i ? 1 : 0);
    input.setSelectionRange(from, from + p[i].length);
  }
  input.addEventListener("focus", () => { before = input.value; first = 0; });
  input.addEventListener("click", () => {
    if (input.selectionStart !== input.selectionEnd || !input.value) return;   // selected by dragging
    first = current();
    select(first);
  });
  input.addEventListener("keydown", (e) => {
    const step = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (e.key === "Enter") input.blur();
    else if (e.key === "Escape") { e.preventDefault(); input.value = before; input.blur(); }
    else if (step) {
      e.preventDefault();
      const pos = parseTime(input.value), fromEnd = parts().length - 1 - current();
      if (pos == null || pos + step * 60 ** fromEnd < 0) return;
      input.value = fmt(pos + step * 60 ** fromEnd);
      save();
      before = input.value;
      select(Math.max(0, parts().length - 1 - fromEnd));
    } else if (e.key === ":" && !(input.selectionStart === 0 && input.selectionEnd === input.value.length)) {
      e.preventDefault();
      const i = current();
      if (i < parts().length - 1) { select(i + 1); return; }
      input.value = parts().slice(Math.min(first, i)).join(":") + ":";   // a whole new time: forget the parts before it
      first = 0;
    }
  });
  input.addEventListener("paste", (e) => {   // a pasted time replaces everything
    const text = e.clipboardData.getData("text").trim();
    if (!text.includes(":")) return;
    e.preventDefault();
    input.value = text;
  });
  input.addEventListener("blur", save);
}
