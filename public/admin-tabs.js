/* Admin: minimise all / expand all the collapsible blocks, and remember which are minimised.
   The admin shell force-opens every block on each load; this lets the owner collapse them
   (one at a time by tapping a heading, or all at once with the button) and keeps them that way
   across visits. Self-contained, no dependencies. */
(function () {
  if (window.__adminTabs) return;
  window.__adminTabs = true;
  var KEY = 'diy-admin-tabs';
  var btn;

  function blocks() { return Array.prototype.slice.call(document.querySelectorAll('details.codes')); }
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} }
  function anyOpen() { return blocks().some(function (d) { return d.open; }); }

  function updateBtn() {
    if (btn) btn.textContent = anyOpen() ? '\u2212 Minimise all' : '+ Expand all';
  }

  function restore() {
    var state = load();
    blocks().forEach(function (d) {
      if (!d.id) return;
      if (state[d.id] === 'closed') d.open = false;
      else if (state[d.id] === 'open') d.open = true;
      if (!d.__tabTracked) {
        d.__tabTracked = true;
        d.addEventListener('toggle', function () {
          var s = load(); s[d.id] = d.open ? 'open' : 'closed'; save(s); updateBtn();
        });
      }
    });
  }

  function addControl() {
    var main = document.querySelector('main');
    if (!main || document.getElementById('tabCtl')) return;
    var bar = document.createElement('div');
    bar.id = 'tabCtl';
    bar.style.cssText = 'display:flex;justify-content:flex-end;margin:0 0 10px';
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.style.cssText = 'font:inherit;font-size:13px;font-weight:600;padding:7px 14px;border-radius:999px;border:1px solid #CDD4DF;background:#fff;color:#13203A;cursor:pointer';
    btn.addEventListener('click', function () {
      var open = !anyOpen(); // none open -> expand all; otherwise minimise all
      var s = load();
      blocks().forEach(function (d) { if (d.id) { d.open = open; s[d.id] = open ? 'open' : 'closed'; } });
      save(s); updateBtn();
    });
    bar.appendChild(btn);
    main.insertBefore(bar, main.firstChild);
    updateBtn();
  }

  function init() { restore(); addControl(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
