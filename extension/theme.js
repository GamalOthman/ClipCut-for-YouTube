// Applies the theme chosen in Settings. Runs before the page shows, so it reads the copy in localStorage
// first; chrome.storage has the real one, which the YouTube page reads too.
(() => {
  const apply = (name) => { document.documentElement.dataset.theme = localStorage.theme = name; };
  apply(localStorage.theme || "classic");
  chrome.storage.local.get({ theme: "classic" }, (d) => apply(d.theme));
  chrome.storage.onChanged.addListener((c) => { if (c.theme) apply(c.theme.newValue || "classic"); });
})();
