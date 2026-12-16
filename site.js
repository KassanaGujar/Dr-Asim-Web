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
