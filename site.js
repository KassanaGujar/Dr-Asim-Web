/* Publications page: the search box filters the complete list (works in the static page and in the sheet's cloned copy). Groups with matches open. */
document.addEventListener('input', function (e) {
  var inp = e.target; if (!inp.matches || !inp.matches('[data-pubsearch]')) return;
  var page = inp.closest('.doc-page') || inp.closest('.doc') || document, term = inp.value.trim().toLowerCase();
  var groups = page.querySelectorAll('[data-pubs] details'), shown = 0, total = 0;
  groups.forEach(function (g) {
    var n = 0;
    g.querySelectorAll('li').forEach(function (li) { total++; var ok = !term || li.textContent.toLowerCase().indexOf(term) >= 0; li.hidden = !ok; if (ok) n++; });
    g.hidden = n === 0; shown += n;
    g.open = !!term && n > 0;
  });
  var c = page.querySelector('[data-pubcount]'), none = page.querySelector('[data-pubnone]');
  if (c) c.textContent = term ? (shown + ' of ' + total + ' match "' + inp.value.trim() + '"') : '';
  if (none) none.hidden = !(term && shown === 0);
});
/* Site boot. The head script in index.html has already chosen the mode (html.live or html.static).
   static: nothing to load (the page is plain HTML/CSS: still frames + all text).
   live: the Monet hero first; once its painting is on screen and the browser is idle, the journey scripts load. */
(function () {
  var d = document.documentElement;
  if (!d.classList.contains('live')) return;
  window.JOURNEY_EMBED = true;
  window.HERO_CONTENT_URL = 'content/site-content.json';
  function load(src, optional) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = src; s.async = false;
      s.onload = res; s.onerror = function () { optional ? res() : rej(new Error(src)); };
      document.body.appendChild(s);
    });
  }
  load('hero/hero.js').then(function () { return window.HeroIntro && window.HeroIntro.ready; }).catch(function () {}).then(function () {
    if (window.SitePre && window.SitePre.active()) return;   // behind the entry preloader: start the journey right away
    return new Promise(function (r) { 'requestIdleCallback' in window ? requestIdleCallback(r, { timeout: 1200 }) : setTimeout(r, 300); });
  }).then(function () {
    return Promise.all([load('journey/gl.js'), load('journey/butterflies.js', true), load('journey/journey.js')]);
  }).catch(function (e) { console.error('journey failed to load', e); d.className = 'static'; });
})();
