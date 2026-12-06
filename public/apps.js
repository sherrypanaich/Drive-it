// apps.js: the "Your apps" button. Opens Split it, Budget it, Home it or Drive it from inside the others.
// The same file is in all four apps. A page adds a button with a data-apps attribute (kept hidden until
// another app is set up, see links.js) and loads this file. Home it's big screen adds data-apps-frame to
// <html>: there the other app opens inside the screen with a Back button, because a full-screen window
// has no tabs to go back with. Any element with data-open-app="split" (or budget, home) opens that app too.
(function(){
  'use strict';
  if (window.AppLinks) return;
  var APPS = [], HERE = '', loaded = null, pop = null, frame = null, lastBtn = null;
  var ICON = {
    split: '<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/><path d="M12 8v12"/>',
    budget: '<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2c-.5-.9-1.6-1.4-2.8-1.4-1.6 0-2.8.8-2.8 2.1 0 2.9 5.8 1.5 5.8 4.3 0 1.3-1.3 2.1-3 2.1-1.3 0-2.4-.6-2.9-1.5M12 6.3v1.5M12 16.4v1.4"/>',
    home: '<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/>',
    drive: '<path d="M5 12l2-5.5h10L19 12"/><rect x="3" y="12" width="18" height="5" rx="1.5"/><circle cx="7.5" cy="17.5" r="1.5"/><circle cx="16.5" cy="17.5" r="1.5"/>',
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>'
  };
  var svg = function(k){ return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON[k] || ICON.grid) + '</svg>'; };
  var esc = function(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); };
  var loop = function(h){ return /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(h); };
  // Two addresses are the same site when the browser shares sign-ins between them inside a frame
  function sameSite(u){
    try { var a = new URL(u, location.href).hostname, b = location.hostname; if (a === b || (loop(a) && loop(b))) return true;
      var tail = function(h){ return h.split('.').slice(-2).join('.'); }; return /\./.test(a) && tail(a) === tail(b); } catch(e){ return false; }
  }
  // An address on "this computer" only works from this computer
  function reachable(u){ try { return !loop(new URL(u).hostname) || loop(location.hostname); } catch(e){ return false; } }

  var css = '[data-apps]{display:none!important}html.has-apps [data-apps]{display:inline-flex!important;align-items:center;justify-content:center}'
    + '.al-pop{position:fixed;z-index:2147483000;min-width:240px;max-width:calc(100vw - 24px);background:Canvas;color:CanvasText;border:2.5px solid currentColor;border-radius:16px;box-shadow:4px 4px 0 currentColor;padding:8px;font:inherit}'
    + '.al-pop h2{font-size:.78rem;letter-spacing:.08em;text-transform:uppercase;margin:4px 8px 6px;opacity:.7}'
    + '.al-pop button{display:flex;gap:12px;align-items:center;width:100%;text-align:left;background:none;color:inherit;border:0;border-radius:12px;padding:10px;font:inherit;cursor:pointer;min-height:52px}'
    + '.al-pop button:hover,.al-pop button:focus-visible{background:color-mix(in srgb,currentColor 10%,transparent);outline:none}'
    + '.al-pop i{width:38px;height:38px;border-radius:11px;display:grid;place-items:center;border:2px solid currentColor;flex:none;font-style:normal}'
    + '.al-pop b{display:block;font-weight:800}.al-pop small{display:block;opacity:.7}'
    + '.al-frame{position:fixed;inset:0;z-index:2147483001;display:flex;flex-direction:column;background:Canvas;color:CanvasText}'
    + '.al-bar{display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:2.5px solid currentColor}'
    + '.al-bar button{font:inherit;font-weight:800;font-size:1.1rem;min-height:48px;padding:0 18px;border-radius:999px;border:2.5px solid currentColor;background:Canvas;color:inherit;box-shadow:3px 3px 0 currentColor;cursor:pointer}'
    + '.al-bar span{font-weight:800;opacity:.8}.al-frame iframe{flex:1;border:0;width:100%;background:#fff}';
  var st = document.createElement('style'); st.textContent = css; (document.head || document.documentElement).appendChild(st);

  function load(){
    if (loaded) return loaded;
    loaded = fetch('api/apps', { credentials: 'same-origin' }).then(function(r){ return r.ok ? r.json() : { apps: [] }; }).catch(function(){ return { apps: [] }; }).then(function(j){
      HERE = j.here || ''; APPS = (j.apps || []).filter(function(a){ return !a.here && a.url && reachable(a.url); });
      document.documentElement.classList.toggle('has-apps', APPS.length > 0);
      return APPS;
    });
    return loaded;
  }
  function close(){ if (pop){ pop.remove(); pop = null; if (lastBtn) lastBtn.setAttribute('aria-expanded', 'false'); } }
  function show(btn){
    if (pop){ close(); return; }
    lastBtn = btn; btn.setAttribute('aria-expanded', 'true');
    pop = document.createElement('div'); pop.className = 'al-pop'; pop.setAttribute('role', 'menu');
    pop.innerHTML = '<h2>Your apps</h2>' + APPS.map(function(a){ return '<button type="button" role="menuitem" data-app="' + esc(a.id) + '"><i>' + svg(a.id) + '</i><span><b>' + esc(a.name) + '</b><small>' + esc(a.what) + '</small></span></button>'; }).join('');
    document.body.appendChild(pop);
    var r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.right - w)) + 'px';
    pop.style.top = (r.bottom + 8 + h < innerHeight ? r.bottom + 8 : Math.max(12, r.top - h - 8)) + 'px';
    var first = pop.querySelector('button'); if (first) first.focus();
  }
  function showFrame(url, name){
    if (frame) frame.remove();
    var back = HERE === 'home' ? 'Home it' : 'back';
    frame = document.createElement('div'); frame.className = 'al-frame'; frame.setAttribute('role', 'dialog'); frame.setAttribute('aria-label', name);
    frame.innerHTML = '<div class="al-bar"><button type="button" data-al-back>‹ Back to ' + esc(back) + '</button><span>' + esc(name) + '</span></div><iframe title="' + esc(name) + '" referrerpolicy="same-origin"></iframe>';
    frame.querySelector('iframe').src = url;
    document.body.appendChild(frame);
    frame.querySelector('[data-al-back]').focus();
  }
  function closeFrame(){ if (frame){ frame.remove(); frame = null; } }
  // Open another app. Asks this app first, which signs you in there when it holds a linked-apps key.
  function open(id){
    close();
    return load().then(function(){
      var a = APPS.filter(function(x){ return x.id === id; })[0]; if (!a) return false;
      var inFrame = document.documentElement.hasAttribute('data-apps-frame');
      var win = inFrame ? null : window.open('', '_blank');   // opened now, while the tap still counts, so it isn't blocked
      return fetch('api/apps/open', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id }) })
        .then(function(r){ return r.ok ? r.json() : {}; }).catch(function(){ return {}; })
        .then(function(j){
          var url = j && /^https?:\/\//.test(j.url || '') ? j.url : a.url;
          if (inFrame && sameSite(url)) showFrame(url, a.name);
          else if (win){ try { win.opener = null; } catch(e){} win.location.href = url; }
          else location.assign(url);
          return true;
        });
    });
  }

  document.addEventListener('click', function(e){
    var t = e.target.closest ? e.target : e.target.parentElement; if (!t) return;
    var b = t.closest('[data-apps]'); if (b){ e.preventDefault(); load().then(function(){ if (APPS.length) show(b); }); return; }
    var o = t.closest('.al-pop [data-app]'); if (o){ e.preventDefault(); open(o.getAttribute('data-app')); return; }
    // Any other button or link with data-open-app="split" (Home it's money cards) opens through here when that app is set up
    var d = t.closest('[data-open-app]'), did = d && d.getAttribute('data-open-app');
    if (d && APPS.some(function(a){ return a.id === did; })){ e.preventDefault(); e.stopPropagation(); open(did); return; }
    if (t.closest('[data-al-back]')){ e.preventDefault(); closeFrame(); return; }
    if (pop && !t.closest('.al-pop')) close();
  }, true);
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape'){ if (pop) close(); else closeFrame(); } });
  window.addEventListener('resize', close);

  window.AppLinks = { load: load, open: open, close: closeFrame, list: function(){ return APPS.slice(); }, icon: svg };
  load();
})();
