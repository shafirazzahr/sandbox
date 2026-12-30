/* data-access-sync.js — menyambungkan data_sandbox.html ke catalog-service LEWAT API GATEWAY. Tampilan tidak diubah.
   1) Permohonan Akses Dataset: pemohon mengirim (POST) -> tabel access_requests -> admin memutuskan -> tetap ada setelah dimuat ulang (GET).
   2) Tambah Data: pengguna/admin mengajukan dataset (POST) -> tabel dataset_submissions -> Admin Validator setuju/tolak ->
      jika disetujui, dataset masuk tabel datasets (katalog) dan bisa diminta aksesnya.
   3) Kebutuhan Data: pengguna mengusulkan (POST) -> tabel data_needs -> Admin menyatakan bersedia memenuhi / ubah status / batal ->
      tertaut otomatis ke dataset yang dibuat Admin dan menjadi "Tersedia di Katalog" saat dataset disetujui Validator.
   4) Manajemen Data: Admin mengubah (POST update, menambah riwayat versi) atau menghapus (DELETE) dataset yang berasal dari database.
   Data contoh bawaan di halaman (REQ-2026-0141 dst., DS-KOM-001..021, NEED-2026-001/002) tetap data lokal dan tidak dikirim ke backend. */
(function () {
  if (!window.AKP || typeof state === 'undefined' || typeof DATASETS === 'undefined' || typeof submitAccessForm !== 'function' || typeof saveUserAddedDataset !== 'function' || typeof submitDataNeedForm !== 'function') return;
  const API = '/api/catalog/access-requests';
  // Prototipe ini memakai satu tokoh per peran; akun backend (Dewi/Adi) ditampilkan sebagai tokoh yang sama agar tampilan tidak berubah.
  const PERSONA = { applicant: 'Dr. Arif Rahman', admin: 'Nadia Kusuma, M.Kom.', validator: 'Ir. Bagus Prasetyo, M.T.' };
  const DS_API = '/api/catalog/dataset-submissions', NEED_API = '/api/catalog/data-needs';
  const ROLE_BY_PERSPECTIVE = { engineer: 'user', steward: 'admin', validator: 'validator' };
  window.AKP_ROLE = () => ROLE_BY_PERSPECTIVE[state.perspective] || 'user';

  const p2 = (n) => String(n).padStart(2, '0');
  const wib = (iso) => { if (!iso) return undefined; const d = new Date(iso); return isNaN(d) ? iso : `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())} WIB`; };
  const expiry = (iso, dur) => { const d = new Date(iso || Date.now()); d.setMonth(d.getMonth() + (parseInt(dur, 10) || 3)); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  const toUi = (x) => {
    const ds = DATASETS.find((d) => d.id === x.datasetId) || {};
    return { id: x.id, datasetId: x.datasetId, datasetTitle: x.datasetTitle || ds.title, datasetSensitivity: ds.sensitivity || '-', kbliSector: ds.kbliSector,
      requesterName: PERSONA[x.requesterRole] || x.requesterName, institution: x.institution, purposeCategory: x.purposeCategory, justification: x.justification,
      requestedDuration: x.requestedDuration, requestedTier: 'Read-Only API', gpuPackageId: x.gpuPackageId || '',
      gpuPackageLabel: x.gpuPackageLabel || 'Belum ditentukan (Opsional)', status: x.status, submittedAt: wib(x.submittedAt),
      reviewedAt: wib(x.reviewedAt), reviewedBy: x.reviewedBy ? PERSONA.admin : undefined, reviewNotes: x.reviewNotes || undefined, _db: true, _reviewedIso: x.reviewedAt };
  };
  // Kunci API di halaman ini masih tiruan (sisi klien); dibuat ulang secara deterministik agar permohonan yang sudah disetujui tetap punya kunci setelah dimuat ulang.
  function ensureCredential(req) {
    if (req.status !== 'Disetujui' || state.credentials.some((c) => c.datasetId === req.datasetId && c.issuedTo === req.requesterName)) return;
    let h = 7; for (const ch of req.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const hex = h.toString(16).padStart(8, '0'), slug = req.datasetId.toLowerCase().replace(/[^a-z0-9]/g, '');
    state.credentials.unshift({ id: `KEY-${9000 + (h % 1000)}`, datasetId: req.datasetId, datasetTitle: req.datasetTitle, kbliSector: req.kbliSector || 'KBLI 1',
      maskedToken: `djed_live_${slug}_••••••••••••${hex.slice(-4)}`, fullToken: `djed_live_${slug}_${hex}91c4e2`, scope: req.requestedTier,
      issuedTo: req.requesterName, expiresAt: expiry(req._reviewedIso, req.requestedDuration), status: 'Aktif', requestCount: 0 });
  }
  // ---- Tambah Data: bentuk objek dataset UI dibangun dari baris database (sama persis dengan yang dibuat UI saat pengajuan) ----
  function toDataset(x) {
    const isAdmin = x.ownerRole === 'admin', other = !x.mine && !isAdmin && state.perspective === 'engineer'; // dataset Public milik pengguna lain
    const actor = other ? x.ownerName : (isAdmin ? PERSONA.admin : PERSONA.applicant), up = x.upload, need = x.fulfilledNeedId, ts = wib(x.submittedAt), iso = (x.submittedAt || '').slice(0, 10);
    const chg = x.changelog || (up ? `Pengajuan awal bersama ${up.label} (${up.totalSizeLabel}).` : 'Pengajuan awal dataset.');
    const d = { id: x.id, title: x.title, shortDescription: x.shortDescription, fullDescription: x.fullDescription, domain: x.domain, kbliSector: x.kbliSector,
      ownedByCurrentAdmin: isAdmin, contributedByUser: !isAdmin && !other, submittedByAdmin: isAdmin, fulfilledNeedId: need || null, ownerRole: isAdmin ? 'Admin' : 'Pengguna', ownerName: actor,
      visibility: x.visibility, approvalStatus: x.approvalStatus, submittedAt: ts, validatedBy: x.validatedBy ? PERSONA.validator : '', validatedAt: x.validatedBy ? wib(x.validatedAt) : '',
      validationNotes: x.validationNotes || '', keywords: [String(x.domain).toLowerCase(), String(x.kbliSector).toLowerCase()], sensitivity: x.sensitivity, layer: x.layer, format: x.format,
      aiReadiness: x.layer === 'Gold' ? 'AI-Ready' : 'Perlu Pra-pemrosesan Ringan', providerOrg: isAdmin ? 'Direktorat Ekosistem Digital Nasional (DJED)' : 'Laboratorium NLP Nusantara – ITB',
      dataOwner: actor, dataSteward: actor, stewardEmail: isAdmin ? 'steward-data@djed-sandbox.go.id' : 'arif.rahman@itb-nlp.ac.id',
      originalSource: isAdmin ? (need ? `Pemenuhan Kebutuhan Data (${need}) oleh Admin` : 'Tambah Data Admin AI Data Sandbox') : 'Kontribusi Pengguna AI Data Sandbox',
      version: x.version, updatedAt: iso, updateFrequency: 'Berkala', recordCount: x.recordCount, sizeLabel: x.sizeLabel, latestUpload: up ? { ...up } : null, encoding: 'UTF-8', license: x.license,
      allowedAiTasks: ['Eksperimen & Pemodelan AI'], usageTerms: ['Mengikuti lisensi dan ketentuan tata kelola AI Data Sandbox.'], prohibitedUses: ['Penggunaan di luar ruang lingkup yang disetujui.'],
      fileName: x.preview ? x.preview.fileName : '',
      schema: x.preview ? x.preview.schema : [{ name: 'id', type: 'string', nullable: false, desc: 'Pengidentifikasi unik baris data.', rule: 'Not null', pii: false }],
      samples: x.preview ? x.preview.samples : [{ id: `${x.id}-001`, keterangan: 'Sampel simulasi awal' }],
      quality: { overallScore: 95.0, auditedAt: ts, auditor: actor, method: 'Validasi Skema & Sterilitas PII Dasar', params: [{ name: 'Kelengkapan Metadata', score: 95.0, min: 90, status: 'Lulus', evidence: 'Terverifikasi saat pengajuan' }] },
      provenance: [{ stage: `Kurasi AI (${x.layer})`, title: `${isAdmin ? 'Pengajuan Dataset Admin (' : 'Pengajuan Dataset Pengguna ('}${x.visibility})`,
        detail: (x.changelog || (up ? `Pengajuan awal bersama ${up.label} (${up.fileCount} berkas · ${up.totalSizeLabel}).` : (need ? `Pemenuhan kebutuhan data ${need}.` : 'Pengajuan awal dataset.'))) + ' Menunggu persetujuan Admin Validator.', ts, actor, ref: x.id }],
      versions: (x.versions && x.versions.length ? x.versions.map((v) => ({ version: v.version, date: v.date, author: v.authorRole === 'admin' ? PERSONA.admin : (other ? x.ownerName : PERSONA.applicant), changes: v.changes, uploadInfo: v.upload || null }))
        : [{ version: x.version, date: iso, author: actor, changes: chg, uploadInfo: up || null }]), _db: true };
    if (x.updatedAt) d.updatedAt = x.updatedAt;
    if (x.approvalStatus === 'Disetujui') d.provenance.push({ stage: 'Validasi Sandbox', title: 'Persetujuan Admin Validator (ACC)',
      detail: d.validationNotes + (!isAdmin && !other ? ' API Key pemilik data diterbitkan otomatis tanpa pengajuan akses ke Admin.' : ''), ts: d.validatedAt, actor: PERSONA.validator, ref: x.id });
    return d;
  }
  function ensureOwnerCredential(ds) { // API Key pemilik data (tiruan sisi klien) untuk dataset pengguna yang sudah disetujui
    if (ds.approvalStatus !== 'Disetujui' || !ds.contributedByUser || state.credentials.some((c) => c.datasetId === ds.id && c.issuedTo === ds.ownerName)) return;
    let h = 11; for (const ch of ds.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const hex = h.toString(16).padStart(8, '0'), slug = ds.id.toLowerCase().replace(/[^a-z0-9]/g, '');
    state.credentials.unshift({ id: `KEY-${9000 + (h % 1000)}`, datasetId: ds.id, datasetTitle: ds.title, kbliSector: ds.kbliSector || 'KBLI 1', maskedToken: `djed_live_${slug}_••••••••••••${hex.slice(-4)}`,
      fullToken: `djed_live_${slug}_${hex}91c4e2`, scope: 'Pemilik Data (API Penuh)', issuedTo: ds.ownerName, expiresAt: '2027-05-19', status: 'Aktif', requestCount: 0, autoIssuedOwner: true });
  }
  const toNeed = (x) => ({ id: x.id, title: x.title, kbliSector: x.kbliSector, preferredFormat: x.preferredFormat, urgency: x.urgency, coveragePeriod: x.coveragePeriod, description: x.description,
    justification: x.justification, requesterName: x.requesterName, requesterOrg: x.requesterOrg, providerAdminName: x.providerAdminName ? (x.providerMine ? PERSONA.admin : x.providerAdminName) : '',
    providerAdminOrg: x.providerAdminOrg || '', claimedAt: x.claimedAt ? wib(x.claimedAt) : '', status: x.status || '', submittedAt: wib(x.submittedAt), linkedDatasetId: x.linkedDatasetId || undefined, _db: true });
  // Render ulang hanya jika data dari server berubah (supaya isian formulir yang sedang diketik tidak terhapus).
  let sigReq = null, sigDs = null, sigNeed = null;
  async function hydrate() {
    const [a, d, n] = await Promise.all([AKP.call('GET', API), AKP.call('GET', DS_API), AKP.call('GET', NEED_API)]); let changed = false;
    if (d.status === 200 && Array.isArray(d.data)) {
      const sig = state.perspective + JSON.stringify(d.data);
      if (sig !== sigDs) { sigDs = sig; const fromDb = d.data.map(toDataset);
        for (let i = DATASETS.length - 1; i >= 0; i--) if (DATASETS[i]._db) DATASETS.splice(i, 1);
        DATASETS.unshift(...fromDb); fromDb.forEach(ensureOwnerCredential); changed = true; }
    }
    if (n.status === 200 && Array.isArray(n.data)) {
      const sig = JSON.stringify(n.data);
      if (sig !== sigNeed) { sigNeed = sig; state.dataNeeds = [...n.data.map(toNeed), ...state.dataNeeds.filter((x) => !x._db)]; changed = true; }
    }
    if (a.status === 200 && Array.isArray(a.data)) {
      const sig = JSON.stringify(a.data) + (changed ? 'd' : '');
      if (sig !== sigReq || changed) { sigReq = sig; const fromDb = a.data.map(toUi);
        state.requests = [...fromDb, ...state.requests.filter((x) => !x._db)]; fromDb.forEach(ensureCredential); changed = true; }
    }
    if (changed) renderAll();
    return changed;
  }
  const auditId = (base) => `AUD-${Math.floor(base + Math.random() * 900)}`;

  // ---- Pemohon mengirim permohonan ----
  const origSubmit = window.submitAccessForm;
  window.submitAccessForm = async function (e, datasetId) {
    e.preventDefault();
    if (state.perspective === 'steward') return;
    const ds = DATASETS.find((d) => d.id === datasetId); if (!ds) return;
    const gpuVal = document.getElementById('fGpu')?.value || '';
    const pkg = gpuVal ? GPU_PACKAGES.find((p) => p.id === gpuVal) : null;
    const btn = e.submitter; if (btn) btn.disabled = true; // cegah klik ganda
    const r = await AKP.call('POST', API, { dataset_id: ds.id, institution: document.getElementById('fInst').value.trim(), purpose: document.getElementById('fPurp').value,
      duration: document.getElementById('fDur').value, justification: document.getElementById('fJust').value.trim(),
      gpu_package_id: pkg ? pkg.id : '', gpu_package_label: pkg ? `${pkg.name} — ${pkg.spec}` : '' });
    if (btn) btn.disabled = false;
    if (r.status === 0) { AKP.toast('Backend tidak terhubung: permohonan hanya disimpan di halaman ini.', true); return origSubmit.call(this, e, datasetId); }
    if (r.status !== 201) { AKP.toast(`Permohonan ditolak (${r.status}): ${(r.data && r.data.error) || 'terjadi kesalahan'}`, true); return; }
    const req = toUi(r.data); state.requests.unshift(req);
    state.auditLogs.unshift({ id: auditId(88420), ts: nowWib(), action: 'Permohonan Akses', actor: PERSONA.applicant, role: 'Pengguna', datasetId: ds.id,
      detail: pkg ? `Pengajuan ${req.id} dengan ${pkg.name}.` : `Pengajuan ${req.id} (paket GPU opsional belum ditentukan).`, gateway: 'API Gateway → catalog-service' });
    closeModal(); renderAll();
    showToast(`Permohonan ${req.id} tersimpan dan dikirim untuk verifikasi Admin.`);
  };

  // ---- Admin memutuskan ----
  const origDecide = window.decideRequest;
  window.decideRequest = async function (reqId, approve) {
    const req = state.requests.find((r) => r.id === reqId); if (!req) return;
    if (req._db) {
      const note = (document.getElementById(`note-${reqId}`)?.value || '').trim();
      const r = await AKP.call('POST', `${API}/${encodeURIComponent(reqId)}/decision`, { decision: approve ? 'approve' : 'reject', note });
      if (r.status === 0) AKP.toast('Backend tidak terhubung: keputusan hanya berlaku di halaman ini.', true);
      else if (r.status !== 200) { AKP.toast(`Keputusan ditolak (${r.status}): ${(r.data && r.data.error) || 'terjadi kesalahan'}`, true); await hydrate(); return; }
    }
    return origDecide.call(this, reqId, approve);
  };

  // ---- Tambah Data: pengguna (halaman Tambah Data) atau Admin (Manajemen Data -> Tambah Dataset Baru) mengajukan dataset ----
  function readForm(prefix) {
    const g = (id) => document.getElementById(prefix + id), vis = document.querySelector(`input[name="${prefix}Visibility"]:checked`);
    return { title: g('Title').value.trim(), kbli_sector: g('Kbli').value, domain: g('Domain').value.trim(), visibility: vis ? vis.value : 'Public', sensitivity: g('Sensitivity').value,
      layer: g('Layer').value, format: g('Format').value, version: g('Version').value.trim(), size_label: g('Size').value.trim(), record_count: Number(g('Records').value || 100000),
      short_description: g('ShortDesc').value.trim(), full_description: g('FullDesc').value.trim(), license: g('License').value.trim(), changelog: g('Changelog').value.trim() };
  }
  async function submitDataset(e, body, c) {
    const btn = e.submitter; if (btn) btn.disabled = true; // cegah klik ganda
    const preview = c.upload ? await c.upload.previewPromise : null; // tunggu berkas selesai dibaca
    const r = await AKP.call('POST', DS_API, { ...body, preview });
    if (btn) btn.disabled = false;
    if (r.status === 0) { AKP.toast('Backend tidak terhubung: dataset hanya disimpan di halaman ini.', true); return c.fallback(); }
    if (r.status !== 201) { AKP.toast(`Pengajuan ditolak (${r.status}): ${(r.data && r.data.error) || 'terjadi kesalahan'}`, true); return; }
    const ds = toDataset(r.data); DATASETS.unshift(ds); const tsFull = nowWib(), up = c.upload;
    if (c.isAdmin && c.needId) { // tautan ke Kebutuhan Data (data tersebut belum disimpan ke database)
      const need = state.dataNeeds.find((n) => n.id === c.needId);
      if (need) { if (!need.providerAdminName) { need.providerAdminName = c.actor; need.providerAdminOrg = 'Admin · DJED Komdigi'; need.claimedAt = tsFull.slice(0, 16) + ' WIB'; } need.status = 'Dalam Kurasi'; need.linkedDatasetId = ds.id; }
    }
    state.auditLogs.unshift({ id: auditId(88900), ts: tsFull, action: 'Pengajuan Tambah Data', actor: c.actor, role: c.isAdmin ? 'Admin' : 'Pengguna', datasetId: ds.id,
      detail: `Mengajukan tambah dataset ${ds.id} (${ds.visibility}, ${ds.kbliSector}, ${ds.version})${c.needId ? ` untuk memenuhi kebutuhan data ${c.needId}` : ''}${up ? ` dengan unggahan ${up.label} (${up.totalSizeLabel})` : ''} untuk persetujuan Admin Validator: ${ds.title}`,
      gateway: `API Gateway → catalog-service (${c.channel})` });
    state.pendingUserDatasetUpload = null; state.pendingDatasetUpload = null; state.prefillNeedId = null;
    if (c.modal) closeModal();
    renderAll(); showToast(`Pengajuan ${ds.id} (${ds.visibility}) tersimpan dan menunggu ACC Admin Validator sebelum masuk katalog.`);
  }
  const origUserSave = window.saveUserAddedDataset;
  window.saveUserAddedDataset = async function (e) {
    e.preventDefault();
    const isAdmin = state.perspective === 'steward', actor = isAdmin ? PERSONA.admin : PERSONA.applicant;
    const needSel = isAdmin ? document.getElementById('uEdNeedId') : null, needId = needSel ? needSel.value.trim() : '';
    const upload = state.pendingUserDatasetUpload ? { ...state.pendingUserDatasetUpload, uploadedAt: nowWib().slice(0, 16) + ' WIB', uploadedBy: actor } : null;
    return submitDataset(e, { ...readForm('uEd'), fulfilled_need_id: needId, upload }, { isAdmin, actor, needId, upload, channel: isAdmin ? 'Tambah Data Admin' : 'Tambah Data Pengguna', fallback: () => origUserSave.call(this, e) });
  };
  // ---- Manajemen Data: Admin mengubah / menghapus dataset (hanya dataset dari database yang disimpan; dataset contoh bawaan tetap lokal) ----
  const origEditor = window.saveDatasetEditor;
  window.saveDatasetEditor = async function (e, datasetId) {
    if (datasetId) {
      const ds = DATASETS.find((d) => d.id === datasetId);
      if (ds && ds._db) {
        e.preventDefault();
        const upload = state.pendingDatasetUpload ? { ...state.pendingDatasetUpload, uploadedAt: nowWib().slice(0, 16) + ' WIB', uploadedBy: PERSONA.admin } : null;
        const btn = e.submitter; if (btn) btn.disabled = true;
        const r = await AKP.call('POST', `${DS_API}/${encodeURIComponent(datasetId)}/update`, { ...readForm('ed'), upload, preview: upload ? await upload.previewPromise : null });
        if (btn) btn.disabled = false;
        if (r.status === 0) AKP.toast('Backend tidak terhubung: perubahan hanya berlaku di halaman ini.', true);
        else if (r.status !== 200) { AKP.toast(`Perubahan ditolak (${r.status}): ${(r.data && r.data.error) || 'terjadi kesalahan'}`, true); await hydrate(); return; }
        const res = origEditor.call(this, e, datasetId); // perbarui tampilan, Audit Trail, dan pemberitahuan seperti semula
        if (r.status === 200) hydrate(); // ambil keadaan resmi (riwayat versi, tanggal) dari server
        return res;
      }
      const res = origEditor.call(this, e, datasetId);
      if (ds) AKP.toast('Dataset contoh bawaan: perubahan hanya berlaku di halaman ini.');
      return res;
    }
    e.preventDefault();
    const upload = state.pendingDatasetUpload ? { ...state.pendingDatasetUpload, uploadedAt: nowWib().slice(0, 16) + ' WIB', uploadedBy: PERSONA.admin } : null;
    return submitDataset(e, { ...readForm('ed'), upload }, { isAdmin: true, actor: PERSONA.admin, needId: '', upload, modal: true, channel: 'Manajemen Data Admin', fallback: () => origEditor.call(this, e, datasetId) });
  };
  const origDelete = window.confirmDeleteDataset;
  window.confirmDeleteDataset = async function (datasetId) {
    const ds = DATASETS.find((d) => d.id === datasetId);
    if (ds && ds._db) {
      const r = await AKP.call('DELETE', `${DS_API}/${encodeURIComponent(datasetId)}`);
      if (r.status === 0) AKP.toast('Backend tidak terhubung: penghapusan hanya berlaku di halaman ini.', true);
      else if (r.status !== 200) { closeModal(); AKP.toast(`Penghapusan ditolak (${r.status}): ${(r.data && r.data.error) || 'terjadi kesalahan'}`, true); await hydrate(); return; }
      const res = origDelete.call(this, datasetId);
      if (r.status === 200) hydrate(); // permohonan akses & usulan kebutuhan data terkait ikut diperbarui server
      return res;
    }
    const res = origDelete.apply(this, arguments);
    if (ds) AKP.toast('Dataset contoh bawaan: penghapusan hanya berlaku di halaman ini.');
    return res;
  };

  // ---- Kebutuhan Data ----
  const origNeedSubmit = window.submitDataNeedForm;
  window.submitDataNeedForm = async function (e) {
    e.preventDefault();
    const g = (id) => document.getElementById(id);
    const body = { requester_name: (g('needRequester')?.value || '').trim(), requester_org: (g('needInst')?.value || '').trim(), title: g('needTitle').value.trim(), kbli_sector: g('needKbli').value,
      preferred_format: g('needFormat').value, urgency: g('needUrgency').value, coverage_period: g('needCoverage').value.trim(), description: g('needDesc').value.trim(), justification: g('needJustification').value.trim() };
    const btn = e.submitter; if (btn) btn.disabled = true;
    const r = await AKP.call('POST', NEED_API, body);
    if (btn) btn.disabled = false;
    if (r.status === 0) { AKP.toast('Backend tidak terhubung: usulan hanya disimpan di halaman ini.', true); return origNeedSubmit.call(this, e); }
    if (r.status !== 201) { AKP.toast(`Usulan ditolak (${r.status}): ${(r.data && r.data.error) || 'terjadi kesalahan'}`, true); return; }
    const need = toNeed(r.data); state.dataNeeds.unshift(need);
    state.auditLogs.unshift({ id: auditId(88900), ts: nowWib(), action: 'Usulan Kebutuhan Data', actor: need.requesterName, role: 'Pengguna', datasetId: need.id,
      detail: `Mengusulkan kebutuhan dataset baru (${need.kbliSector}): ${need.title}`, gateway: 'API Gateway → catalog-service (Portal Kebutuhan Data)' });
    renderAll(); showToast(`Usulan kebutuhan data ${need.id} berhasil dikirim. Menunggu admin yang bersedia memenuhi.`);
  };
  async function needAction(needId, action, body) { // true = lanjut ke perubahan tampilan
    const r = await AKP.call('POST', `${NEED_API}/${encodeURIComponent(needId)}/${action}`, body || {});
    if (r.status === 0) { AKP.toast('Backend tidak terhubung: perubahan hanya berlaku di halaman ini.', true); return true; }
    if (r.status !== 200) { AKP.toast(`Perubahan ditolak (${r.status}): ${(r.data && r.data.error) || 'terjadi kesalahan'}`, true); await hydrate(); return false; }
    return true;
  }
  for (const [name, action, args] of [['claimDataNeed', 'claim', (id) => ({})], ['unclaimDataNeed', 'unclaim', (id) => ({})], ['updateDataNeedStatus', 'status', (id, st) => ({ status: st })]]) {
    const orig = window[name];
    window[name] = async function (needId, extra) {
      const need = state.dataNeeds.find((n) => n.id === needId);
      if (need && need._db && !(await needAction(needId, action, args(needId, extra)))) return;
      return orig.apply(this, arguments);
    };
  }

  // ---- Admin Validator menyetujui / menolak pengajuan dataset ----
  async function validateOnServer(datasetId, body) {
    const r = await AKP.call('POST', `${DS_API}/${encodeURIComponent(datasetId)}/validation`, body);
    if (r.status === 0) { AKP.toast('Backend tidak terhubung: keputusan hanya berlaku di halaman ini.', true); return true; }
    if (r.status !== 200) { AKP.toast(`Keputusan ditolak (${r.status}): ${(r.data && r.data.error) || 'terjadi kesalahan'}`, true); await hydrate(); return false; }
    return true;
  }
  const origApprove = window.approveDatasetSubmission;
  window.approveDatasetSubmission = async function (datasetId) {
    if (state.perspective !== 'validator') return;
    const ds = DATASETS.find((d) => d.id === datasetId); if (!ds) return;
    if (ds._db && !(await validateOnServer(datasetId, { decision: 'approve' }))) return;
    return origApprove.call(this, datasetId);
  };
  const origReject = window.submitRejectDatasetValidation;
  window.submitRejectDatasetValidation = async function (e, datasetId) {
    e.preventDefault();
    if (state.perspective !== 'validator') return;
    const ds = DATASETS.find((d) => d.id === datasetId); if (!ds) return;
    if (ds._db && !(await validateOnServer(datasetId, { decision: 'reject', note: (document.getElementById('valRejectReason')?.value || '').trim() }))) return;
    return origReject.call(this, e, datasetId);
  };

  // ---- Muat dari database saat halaman dibuka, ganti peran, atau membuka Manajemen Akses ----
  const origPerspective = window.setPerspective;
  window.setPerspective = function () { const r = origPerspective.apply(this, arguments); hydrate(); return r; };
  const origNavigate = window.navigate;
  if (typeof origNavigate === 'function') window.navigate = function (section) { const r = origNavigate.apply(this, arguments); if (['access', 'catalog', 'submit-data', 'manage-data', 'validate-data', 'credentials', 'data-needs'].includes(section)) hydrate(); return r; };
  hydrate();
})();
