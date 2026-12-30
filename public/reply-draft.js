/* Admin: auto-drafted, editable replies to enquiries that learn from edits.
   Each enquiry card carries <div class="rdraft" data-rkind data-rid>. This wires a
   "Prepare a reply" button that asks the server to draft a reply (from our own facts),
   lets the owner edit it, and sends it. Self-contained, no dependencies. */
(function () {
  if (window.__rdraftInit) return;
  window.__rdraftInit = true;

  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }

  function wire(node) {
    if (node.__wired) return;
    node.__wired = true;
    var kind = node.getAttribute('data-rkind'), id = node.getAttribute('data-rid');
    if (!kind || !id) return;

    var btn = el('button', 'margin-top:10px', '\u2728 Prepare a reply');
    btn.type = 'button'; btn.className = 'btn';
    var box = el('div', 'display:none;margin-top:10px;max-width:640px');
    node.appendChild(btn); node.appendChild(box);
    var loaded = false, draftBody = '';

    btn.addEventListener('click', function () {
      if (box.style.display === 'none') {
        box.style.display = 'block';
        btn.textContent = '\u2715 Hide reply';
        if (!loaded) load();
      } else {
        box.style.display = 'none';
        btn.textContent = '\u2728 Prepare a reply';
      }
    });

    function note(t, err) {
      box.innerHTML = '';
      box.appendChild(el('p', 'margin:0;color:' + (err ? '#b00020' : '#555') + ';font-size:13.5px', t));
    }

    function load() {
      note('Preparing a reply\u2026');
      fetch('/admin/reply-draft?kind=' + encodeURIComponent(kind) + '&id=' + encodeURIComponent(id), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (!res.ok) { note((res.j && res.j.error) || 'Could not prepare a reply.', true); return; }
          loaded = true; draftBody = res.j.body || ''; render(res.j);
        })
        .catch(function () { note('Could not reach the server. Try again.', true); });
    }

    function render(j) {
      box.innerHTML = '';
      if (!j.toValid) box.appendChild(el('p', 'margin:0 0 6px;color:#b00020;font-size:13.5px', 'No email address on this enquiry \u2014 add one before sending.'));
      box.appendChild(el('div', 'font-size:13px;color:#555;margin-bottom:4px', 'To: ' + (j.to || '\u2014')));

      var subj = el('input', 'width:100%;margin:0 0 6px;padding:9px 10px;border:1px solid #cbd2dd;border-radius:8px;font:inherit');
      subj.type = 'text'; subj.value = j.subject || '';

      var ta = el('textarea', 'width:100%;padding:10px;border:1px solid #cbd2dd;border-radius:8px;font:inherit;line-height:1.5;min-height:220px;resize:vertical');
      ta.rows = 12; ta.value = j.body || '';

      var row = el('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;align-items:center');
      var send = el('button', '', '\u2709 Send reply'); send.type = 'button'; send.className = 'btn';
      var regen = el('button', '', '\u21bb Redraft'); regen.type = 'button'; regen.className = 'btn ghost';
      var status = el('span', 'font-size:13px;color:#555', '');
      row.appendChild(send); row.appendChild(regen); row.appendChild(status);

      box.appendChild(subj); box.appendChild(ta); box.appendChild(row);
      if (!j.toValid) send.disabled = true;

      // Card-payment link: insert a "Pay £X by card" line into the reply.
      var payWrap = el('div', 'margin-top:8px');
      var payBtn = el('button', '', '\uD83D\uDCB3 Add a card-payment link'); payBtn.type = 'button'; payBtn.className = 'btn ghost';
      payWrap.appendChild(payBtn); box.appendChild(payWrap);
      payBtn.addEventListener('click', function () {
        if (payWrap.__open) return; payWrap.__open = true;
        payWrap.innerHTML = '';
        var lab = el('span', 'font-size:14px;color:#555;margin-right:4px', '\u00A3');
        var amt = el('input', 'width:92px;padding:7px 9px;border:1px solid #cbd2dd;border-radius:8px;font:inherit'); amt.type = 'text'; amt.setAttribute('inputmode', 'decimal');
        amt.value = j.payAmount ? Number(j.payAmount).toFixed(2).replace(/\.00$/, '') : '';
        var ins = el('button', 'margin-left:6px', 'Insert pay button'); ins.type = 'button'; ins.className = 'btn';
        var pst = el('span', 'font-size:13px;color:#555;margin-left:8px', '');
        payWrap.appendChild(lab); payWrap.appendChild(amt); payWrap.appendChild(ins); payWrap.appendChild(pst);
        amt.focus();
        ins.addEventListener('click', function () {
          ins.disabled = true; pst.textContent = 'Creating\u2026';
          var f = new URLSearchParams(); f.set('kind', kind); f.set('id', id); f.set('amount', amt.value);
          fetch('/admin/reply-pay-link', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, credentials: 'same-origin', body: f.toString() })
            .then(function (r) { return r.json().then(function (jj) { return { ok: r.ok, j: jj }; }); })
            .then(function (res) {
              if (res.ok && res.j && res.j.line) { ta.value = ta.value.replace(/\s+$/, '') + '\n\n' + res.j.line + '\n'; pst.textContent = '\u2713 Added ' + res.j.amount + ' pay link to the reply'; ins.disabled = false; }
              else { ins.disabled = false; pst.textContent = (res.j && res.j.error) || 'Could not create the link.'; }
            })
            .catch(function () { ins.disabled = false; pst.textContent = 'Could not reach the server.'; });
        });
      });

      regen.addEventListener('click', function () { loaded = false; load(); });

      send.addEventListener('click', function () {
        send.disabled = true; regen.disabled = true; status.textContent = 'Sending\u2026';
        var form = new URLSearchParams();
        form.set('kind', kind); form.set('id', id);
        form.set('subject', subj.value); form.set('body', ta.value); form.set('draft', draftBody);
        fetch('/admin/reply-send', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, credentials: 'same-origin', body: form.toString() })
          .then(function (r) { return r.json().then(function (j2) { return { ok: r.ok, j: j2 }; }); })
          .then(function (res) {
            if (res.ok && res.j && res.j.ok) {
              box.innerHTML = '';
              box.appendChild(el('p', 'margin:0;color:#0a7a2f;font-size:13.5px', '\u2713 Reply sent to ' + (j.to || '') + '. Any changes you made are learned for next time.'));
              btn.textContent = '\u2713 Replied';
            } else {
              send.disabled = false; regen.disabled = false;
              status.textContent = (res.j && res.j.error) || 'Did not send.';
            }
          })
          .catch(function () { send.disabled = false; regen.disabled = false; status.textContent = 'Could not reach the server.'; });
      });
    }
  }

  // Contact-form messages are rendered in the admin shell (not in a module we edit), so there is no
  // server-side placeholder. Add one client-side: each message card has a reply form posting to
  // /admin/messages/<id>/reply — read the id from there and drop a .rdraft next to it.
  function injectMessages() {
    var forms = document.querySelectorAll('form[action^="/admin/messages/"][action$="/reply"]');
    for (var i = 0; i < forms.length; i++) {
      var f = forms[i];
      var m = /\/admin\/messages\/([^\/]+)\/reply/.exec(f.getAttribute('action') || '');
      if (!m) continue;
      var host = (f.closest && f.closest('details.reply')) || f.parentNode;
      if (!host || host.__rdMsg) continue;
      host.__rdMsg = true;
      var div = document.createElement('div');
      div.className = 'rdraft';
      div.setAttribute('data-rkind', 'message');
      div.setAttribute('data-rid', m[1]);
      if (host.parentNode) host.parentNode.insertBefore(div, host.nextSibling);
    }
  }

  function scan() {
    injectMessages();
    var els = document.querySelectorAll('.rdraft');
    for (var i = 0; i < els.length; i++) wire(els[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
  else scan();
})();
