// First page after ClipCut is added to the browser: says whether the helper on the PC answers.
chrome.runtime.sendMessage({ type: "get_settings" }, (answer) => {
  const p = document.getElementById("helper");
  const bad = chrome.runtime.lastError ? "The helper isn't answering. Run ClipCut Setup again." : answer.error;
  const missing = bad ? [] : Object.keys(answer.tools || {}).filter((n) => !answer.tools[n]);
  p.className = bad || missing.length ? "err" : "ok";
  p.textContent = bad || (missing.length ? `Missing: ${missing.join(", ")}. Run ClipCut Setup again.`
                                         : "The helper on your PC is connected. You're ready to go.");
});
