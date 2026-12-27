/* api-bridge.js — menyambungkan UI prototipe ke microservices LEWAT API GATEWAY (same-origin /api/*).
   Tampilan tidak diubah; file ini hanya menambahkan pemanggilan API pada aksi yang sudah ada.
   Matikan toast: tambahkan ?toast=0 pada URL. */
(function () {
  if (window.AKP) return;
  const ACC = { user: ['pemohon@kai.example', 'pemohon123'], reviewer: ['reviewer@kai.example', 'reviewer123'],
    validator: ['validator@kai.example', 'validator123'], admin: ['admin@kai.example', 'admin123'] };
  const quiet = /[?&]toast=0/.test(location.search + (window.parent !== window ? '' : ''));
  const AKP = (window.AKP = { calls: [] });
  const role = () => { if (typeof window.AKP_ROLE === 'function') return window.AKP_ROLE(); try { const s = document.getElementById('accountSwitcher') || window.parent.document.getElementById('accountSwitcher'); return (s && s.value) || 'user'; } catch (e) { return 'user'; } };
  const loginInFlight = {}; // panggilan bersamaan memakai satu login yang sama (hemat batas login gateway)
  function token(r, force) {
    const k = 'akp_tok_' + r; if (!force && sessionStorage[k]) return Promise.resolve(sessionStorage[k]);
    if (!force && loginInFlight[r]) return loginInFlight[r];
    return (loginInFlight[r] = (async () => {
      const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ACC[r][0], password: ACC[r][1] }) });
      if (!res.ok) throw new Error('Login gateway gagal'); return (sessionStorage[k] = (await res.json()).token);
    })().finally(() => { delete loginInFlight[r]; }));
  }
  // Satu-satunya jalur ke backend: SELALU lewat API Gateway
  AKP.call = async function (method, path, body) {
    const r = role(); let t0 = performance.now(), res, data;
    for (let i = 0; i < 2; i++) {
      try {
        res = await fetch(path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (await token(r, i === 1)) }, body: body ? JSON.stringify(body) : undefined });
        if (res.status === 401 && i === 0) continue; data = await res.json().catch(() => null); break;
      } catch (e) { return { status: 0, data: { error: 'Gateway tidak dapat dihubungi. Jalankan "npm start" dan buka lewat http://localhost:8080' } }; }
    }
    AKP.calls.push(`${method} ${path} -> ${res.status} (${Math.round(performance.now() - t0)}ms) cid=${res.headers.get('x-correlation-id')}`);
    console.info('[gateway]', AKP.calls[AKP.calls.length - 1]);
    return { status: res.status, data };
  };
  AKP.toast = function (msg, bad) {
    if (quiet || window !== window.top && window.parent.AKP) return window.parent !== window && window.parent.AKP ? window.parent.AKP.toast(msg, bad) : 0;
    let box = document.getElementById('akpToasts');
    if (!box) { box = document.createElement('div'); box.id = 'akpToasts'; box.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:99999;display:flex;flex-direction:column;gap:6px;max-width:360px;font:12px/1.4 system-ui,sans-serif'; document.body.appendChild(box); }
    const d = document.createElement('div'); d.textContent = msg;
    d.style.cssText = `background:${bad ? '#8b1d1d' : '#183451'};color:#fff;padding:8px 11px;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.25)`;
    box.appendChild(d); setTimeout(() => d.remove(), 6000);
  };
  const ready = (fn) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn) : fn());

  // ---------- Shell (index.html): pengajuan, review, validasi, notifikasi asinkron ----------
  ready(function () {
    const gpuForm = document.getElementById('gpuForm'), submitBtn = document.getElementById('submitGpuApplicationBtn');
    if (gpuForm && submitBtn) {
      const PKG = { 'pkg-starter': 1, 'pkg-standard': 2, 'pkg-pro': 3, 'pkg-enterprise': 4 };
      // SINKRON: request-service memvalidasi ke identity, gpu & catalog sebelum menerima pengajuan
      submitBtn.addEventListener('click', async () => {
        if (Array.from(gpuForm.elements).some((f) => f.willValidate && !f.checkValidity())) return; // UI sudah menampilkan error field
        const f = gpuForm.elements, notice = document.getElementById('submitSuccessNotice');
        const pkg = (gpuForm.querySelector('input[name="paket_gpu"]:checked') || {}).value;
        const r = await AKP.call('POST', '/api/requests', {
          title: (f.nama_proyek.value || '').trim() || 'Pengajuan GPU Baru', purpose: (f.deskripsi_proyek.value || '').trim() || '-',
          gpu: PKG[pkg] || 1, hours: 192, dataset_ids: (typeof selectedGpuDatasetIds !== 'undefined' ? selectedGpuDatasetIds : []) });
        if (r.status === 201) { if (notice) notice.textContent += ` · Tercatat di request-service (${r.data.id}, status ${r.data.status}).`; AKP.toast(`request-service: ${r.data.id} → ${r.data.status}`); }
        else { if (notice) notice.textContent = `Pengajuan ditolak layanan: ${r.data && r.data.error}`; AKP.toast(`Ditolak (${r.status}): ${r.data && r.data.error}`, true); }
      });
    }
    // Review & validasi: kartu 002/003 di UI dipetakan ke pengajuan demo di request-service
    if (typeof updateApplicationReview === 'function' && typeof applicationReviewStates !== 'undefined') {
      const MAP = { '002': 'req_demo_002', '003': 'req_demo_003' }, sent = {}, orig = window.updateApplicationReview;
      Object.entries(applicationReviewStates).forEach(([id, s]) => (sent[id] = { d: s.decision, v: s.validation }));
      window.updateApplicationReview = function (id) {
        orig.apply(this, arguments);
        const s = applicationReviewStates[id], p = sent[id] || (sent[id] = { d: 'pending', v: 'blocked' }), rid = MAP[id];
        if (!s || !rid) return;
        const act = async (kind, decision, note) => {
          const r = await AKP.call('POST', `/api/requests/${rid}/${kind}`, { decision, note: note || '' });
          r.status === 200 ? AKP.toast(`request-service: ${rid} → ${r.data.status}`) : AKP.toast(`Ditolak (${r.status}): ${r.data && r.data.error}`, true);
        };
        if (s.decision !== p.d && s.decision !== 'pending') act('review', s.decision === 'accepted' ? 'approve' : 'reject', s.note);
        if (s.validation !== p.v && (s.validation === 'accepted' || s.validation === 'rejected')) act('validate', s.validation === 'accepted' ? 'approve' : 'reject', s.validationNote);
        p.d = s.decision; p.v = s.validation;
      };
    }
    // ASINKRON: hasil event (alokasi GPU, kredensial, reservasi, dsb.) muncul sebagai toast
    if (window === window.top && document.getElementById('accountSwitcher')) {
      let seen = null;
      setInterval(async () => {
        const r = await AKP.call('GET', '/api/notifications'); if (r.status !== 200 || !Array.isArray(r.data)) return;
        const ids = new Set(r.data.map((n) => n.id));
        if (seen) r.data.filter((n) => !seen.has(n.id)).reverse().forEach((n) => AKP.toast(`🔔 ${n.title}${n.body ? ' — ' + n.body : ''}`));
        seen = ids;
      }, 3000);
      document.getElementById('accountSwitcher').addEventListener('change', () => { seen = null; });
    }
  });

  // ---------- Portal GPU: reservasi lewat gpu-service (kapasitas & kuota dicek di backend) ----------
  ready(function () {
    const btn = document.getElementById('save'); if (!btn || !document.getElementById('start') || !document.getElementById('finish')) return;
    let bypass = false;
    btn.addEventListener('click', async (e) => {
      if (bypass || (typeof editing !== 'undefined' && editing)) return;
      const start = document.getElementById('start').value, fin = document.getElementById('finish').value;
      const days = start && fin ? Math.round((new Date(fin + 'T12:00:00') - new Date(start + 'T12:00:00')) / 864e5) + 1 : 0;
      if (days < 1 || days > 30) return; // biarkan validasi lokal menampilkan pesannya
      e.stopImmediatePropagation(); e.preventDefault();
      const r = await AKP.call('POST', '/api/gpu/reservations', { start, days, gpu: 1 });
      if (r.status === 201) { AKP.toast(`gpu-service: reservasi ${r.data.id} (${r.data.hours} jam) → event gpu.reservation.created`); bypass = true; btn.click(); bypass = false; }
      else if (typeof message === 'function') message('Ditolak gpu-service: ' + ((r.data && r.data.error) || r.status), true);
    }, true);
    const rows = document.getElementById('uRows');
    if (rows) rows.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-delete]'); if (!b || typeof data === 'undefined') return;
      const loc = data.find((x) => x.id === b.dataset.delete); if (!loc) return;
      const list = await AKP.call('GET', '/api/gpu/reservations');
      const m = Array.isArray(list.data) && list.data.find((x) => x.status === 'ACTIVE' && x.start === loc.start && x.days === loc.days);
      if (m) AKP.call('DELETE', '/api/gpu/reservations/' + m.id);
    }, true);
  });
})();
