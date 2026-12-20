// Applied before first paint so there is no flash of the wrong theme.
(function () {
  var choice = 'system';
  try { choice = localStorage.getItem('ojana.theme') || 'system'; } catch (e) {}
  var dark = choice === 'dark' || (choice === 'system' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
