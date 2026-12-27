import { JSDOM, VirtualConsole } from 'jsdom';
import { SERVICES, launch } from '../scripts/launcher.js';
import { testDb } from './_db.js';
const tdb = testDb(); const env = { ...tdb.env, PORT: '18090', DEMO_SEED: '1', LOGIN_RATE_MAX: '1000' }; /* tes membuka banyak halaman: longgarkan batas login per menit */ const BASE = 'http://localhost:18090';
const procs = SERVICES.map(([n]) => launch(n, env, true)); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0; const t = (c, m) => { c ? ok++ : bad++; console.log((c ? '  ✔ ' : '  ✘ ') + m); };
const open = async (p, errs) => { const vc = new VirtualConsole(); vc.on('jsdomError', (e) => errs.push(String(e.message).slice(0, 160)));
  return JSDOM.fromURL(BASE + p, { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc, beforeParse(w) {
    w.fetch = (u, o) => fetch(new URL(u, BASE), o); w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = () => {}; w.HTMLDialogElement && (w.HTMLDialogElement.prototype.showModal ||= function () { this.open = true; }); } }); };
const api = async (m, p, tok, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, d: await r.json() }; };
try {
  for (let i = 0; i < 40; i++) { try { const h = await (await fetch(BASE + '/api/health')).json(); if (Object.values(h).every((v) => v === 'up')) break; } catch {} await sleep(500); } await sleep(1500);
  const login = async (e, p) => (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e, password: p }) })).json()).token;
  const app = await login('pemohon@kai.example', 'pemohon123');
  console.log('\n[Halaman dilayani gateway]');
  for (const p of ['/', '/data_sandbox.html', '/portal_gpu_komdigi_responsive%20(2).html', '/form_survei_kesesuaian_data_owaps.html', '/api-bridge.js', '/console.html'])
    t((await fetch(BASE + p)).status === 200, 'GET ' + p);

  console.log('\n[index.html: review & validasi -> request-service -> saga]');
  let errs = []; const d = await open('/', errs); await sleep(1500); const w = d.window;
  t(typeof w.AKP === 'object' && typeof w.AKP.call === 'function', 'api-bridge termuat di halaman asli');
  errs = errs.filter((e) => !/Could not load/.test(e)); t(errs.length === 0, 'tidak ada error JS tambahan akibat bridge' + (errs.length ? ' -> ' + errs[0] : ''));
  w.document.getElementById('accountSwitcher').value = 'reviewer';
  w.updateApplicationReview('003', 'accepted', 'sesuai'); await sleep(1200);
  const r1 = await api('GET', '/api/requests/req_demo_003', app); t(r1.d.status === 'UNDER_VALIDATION', `reviewer klik "setujui" di UI -> backend UNDER_VALIDATION (${r1.d.status})`);
  w.document.getElementById('accountSwitcher').value = 'validator';
  w.eval("applicationReviewStates['003'].validation='accepted'"); w.updateApplicationReview('003', 'accepted', ''); await sleep(1200);
  let r2 = await api('GET', '/api/requests/req_demo_003', app); t(['APPROVED', 'PROVISIONED'].includes(r2.d.status), `validator setujui di UI -> backend ${r2.d.status}`);
  for (let i = 0; i < 25 && r2.d.status !== 'PROVISIONED'; i++) { await sleep(400); r2 = await api('GET', '/api/requests/req_demo_003', app); }
  t(r2.d.status === 'PROVISIONED', 'event asinkron -> PROVISIONED (alokasi GPU + kredensial dataset)');
  const tk = await api('GET', '/api/tokens', app); t(tk.d.length === 2, `identity-service menerbitkan ${tk.d.length} token dari event`);

  console.log('\n[index.html: form pengajuan -> sinkron validasi lintas service]');
  w.document.getElementById('accountSwitcher').value = 'user';
  const f = w.document.getElementById('gpuForm'); f.elements.nama_proyek.value = 'Proyek Uji'; f.elements.deskripsi_proyek.value = 'uji';
  const pk = f.querySelector('input[name="paket_gpu"][value="pkg-standard"]'); pk.checked = true;
  w.eval("selectedGpuDatasetIds=['DS-KOM-001']"); w.document.getElementById('submitGpuApplicationBtn').disabled = false;
  f.querySelectorAll('[required]').forEach((el) => { if (!el.value && el.type !== 'radio' && el.type !== 'checkbox' && el.type !== 'file') el.value = el.tagName === 'SELECT' ? (el.options[1]?.value || '') : el.type === 'number' ? '6' : el.type === 'email' ? 'a@b.id' : 'x'; if (el.type === 'checkbox') el.checked = true; });
  f.querySelector('input[name="gpu_provider"]').checked = true; f.querySelectorAll('input[type=file]').forEach((x) => x.removeAttribute('required'));
  const before = (await api('GET', '/api/requests', app)).d.length;
  
  w.document.getElementById('submitGpuApplicationBtn').click(); await sleep(1500);
  const after = (await api('GET', '/api/requests', app)).d;
  t(after.length === before + 1 && after[0].gpu === 2, `submit di UI -> request-service membuat pengajuan baru (2 GPU, ${after[0]?.status})`);

  console.log('\n[portal GPU: reservasi -> gpu-service]');
  const e2 = []; const pd = await open('/portal_gpu_komdigi_responsive%20(2).html', e2); await sleep(1500); const pw = pd.window;
  t(typeof pw.AKP === 'object', 'bridge termuat di portal GPU');
  const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  pw.document.getElementById('start').value = iso(1); pw.document.getElementById('start').dispatchEvent(new pw.Event('change')); pw.document.getElementById('finish').value = iso(2);
  pw.document.getElementById('save').click(); await sleep(1500);
  let rs = (await api('GET', '/api/gpu/reservations', app)).d; t(rs.length === 1 && rs[0].days === 2, `klik "Ajukan reservasi" -> gpu-service mencatat reservasi (${rs.length})`);
  t(/berhasil/.test(pw.document.getElementById('userMessage').textContent), 'UI portal tetap menampilkan pesan sukses aslinya');
  pw.document.getElementById('start').value = iso(1); pw.document.getElementById('finish').value = iso(3);
  const rr = await api('POST', '/api/gpu/reservations', app, { start: iso(1), days: 3, gpu: 4 }); t(rr.s === 409, 'backend menolak reservasi melebihi kapasitas -> 409');
  console.log('\n[form OWASP -> survey-service]');
  const e3 = []; const od = await open('/form_survei_kesesuaian_data_owaps.html', e3); await sleep(1200); const ow = od.window;
  ['riskUnacceptable', 'riskSpecificData', 'riskSignificantImpact'].forEach((n) => { ow.document.querySelector(`input[name="${n}"][value="no"]`).checked = true; });
  ow.document.querySelectorAll('fieldset.question').forEach((fs) => { if (!fs.querySelector('input:checked')) fs.querySelector('input[type=radio]').checked = true; });
  ow.document.getElementById('reviewForm').dispatchEvent(new ow.Event('submit', { cancelable: true })); await sleep(1500);
  const surv = await api('GET', '/api/surveys/mine', app); t(surv.d.assessments.length === 1, `jawaban form dikirim ke survey-service (${surv.d.assessments[0]?.category})`);
  const rv = await login('reviewer@kai.example', 'reviewer123'); const nt = await api('GET', '/api/notifications', rv); t(nt.d.some((x) => x.topic === 'request.submitted'), 'reviewer menerima notifikasi dari event');

  console.log('\n[data_sandbox.html: permohonan akses dataset -> catalog-service -> database]');
  const AR = '/api/catalog/access-requests'; const rvTok = await login('admin@kai.example', 'admin123');
  const E4 = []; let sd = await open('/data_sandbox.html', E4); await sleep(1500); let sw = sd.window;
  t(typeof sw.AKP === 'object' && typeof sw.AKP_ROLE === 'function', 'bridge + sinkronisasi akses termuat di halaman katalog');
  const granted = new Set((await api('GET', '/api/catalog/grants', app)).d.map((g) => g.dataset_id));
  const pick = (w, skip = []) => JSON.parse(w.eval("JSON.stringify(DATASETS.filter(d=>canSeeDatasetInCatalog(d)&&!isDatasetOwner(d)).map(d=>d.id))")).filter((id) => /^DS-KOM-0(0[1-9]|1\d|2[01])$/.test(id) && !granted.has(id) && !skip.includes(id));
  const cand = pick(sw); t(cand.length >= 2, `ada dataset yang bisa diajukan dari UI (${cand.slice(0, 2).join(', ')})`);
  const submitUi = async (w, dsId, just) => {
    w.openRequestModal(dsId); const doc = w.document;
    doc.getElementById('fJust').value = just; doc.getElementById('fDur').value = '6 Bulan'; doc.getElementById('fTerms').checked = true;
    doc.querySelector('#modalRoot form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await sleep(1500);
  };
  const before0 = sw.eval('state.requests.length');
  await submitUi(sw, cand[0], 'Pelatihan model prediksi keterlambatan KA');
  let mine = (await api('GET', AR, app)).d;
  t(mine.length === 1 && mine[0].datasetId === cand[0] && mine[0].status === 'Menunggu Verifikasi' && mine[0].requestedDuration === '6 Bulan', 'isi form di UI -> tersimpan di database akp_catalog (tabel access_requests)');
  t(sw.eval('state.requests.length') === before0 + 1 && sw.eval('state.requests[0].id') === mine[0].id && sw.eval('state.requests[0]._db') === true, 'UI memakai ID dari server dan tampilan tetap sama');
  t(sw.document.getElementById('modalRoot').innerHTML.trim() === '', 'modal formulir tertutup setelah berhasil');
  await submitUi(sw, cand[0], 'Pengajuan ganda yang seharusnya ditolak');
  t((await api('GET', AR, app)).d.length === 1 && sw.eval('state.requests.length') === before0 + 1, 'permohonan ganda ditolak server dan tidak muncul di UI');

  sd = await open('/data_sandbox.html', E4); await sleep(1800); sw = sd.window;
  t(sw.eval(`state.requests.some(r=>r.id==='${mine[0].id}'&&r.status==='Menunggu Verifikasi'&&r._db)`), 'muat ulang halaman -> permohonan tetap ada (dibaca dari database)');

  sw.setPerspective('steward'); await sleep(1500);
  t(sw.eval('getVisibleRequests()').some((r) => r.id === mine[0].id), 'perspektif Admin melihat permohonan dari pemohon di antrean verifikasi');
  await sw.decideRequest(mine[0].id, true); await sleep(1200);
  const apr = (await api('GET', AR, app)).d[0];
  t(apr.status === 'Disetujui' && !!apr.reviewedBy, `Admin menyetujui di UI -> status di database: ${apr.status}`);
  t(sw.eval(`state.credentials.some(c=>c.datasetId==='${cand[0]}')`), 'UI tetap menampilkan API Key setelah disetujui');
  t((await api('GET', '/api/catalog/grants', app)).d.some((g) => g.dataset_id === cand[0]), 'catalog-service mencatat hak akses dataset');
  const ntf = await api('GET', '/api/notifications', app); t(ntf.d.some((n) => n.topic === 'dataset.access.decided'), 'asinkron: pemohon menerima notifikasi keputusan');

  sd = await open('/data_sandbox.html', E4); await sleep(1800); sw = sd.window;
  t(sw.eval(`state.requests.find(r=>r.id==='${mine[0].id}')?.status`) === 'Disetujui' && sw.eval(`state.credentials.some(c=>c.datasetId==='${cand[0]}'&&c.issuedTo==='Dr. Arif Rahman')`), 'muat ulang sebagai pemohon -> status Disetujui dan API Key tetap tersedia');

  await submitUi(sw, cand[1], 'Permohonan kedua untuk diuji penolakan');
  const second = (await api('GET', AR, app)).d.find((x) => x.datasetId === cand[1]);
  sw.setPerspective('steward'); await sleep(1500); await sw.decideRequest(second.id, false); await sleep(1200);
  t((await api('GET', AR, app)).d.find((x) => x.id === second.id).status === 'Ditolak', 'Admin menolak di UI -> status Ditolak tersimpan di database');
  const forged = await api('POST', `${AR}/${second.id}/decision`, app, { decision: 'approve' }); t(forged.s === 403 || forged.s === 409, 'pemohon tidak bisa menyetujui permohonannya sendiri lewat API');
  const jsErr = E4.filter((e) => !/Could not load/.test(e)); // "Could not load" = font Google tidak terjangkau di lingkungan uji, bukan error aplikasi
  t(jsErr.length === 0, 'tidak ada error JS di halaman katalog' + (jsErr.length ? ' -> ' + jsErr[0] : ''));

  console.log('\n[data_sandbox.html: Tambah Data -> catalog-service -> validasi Admin Validator]');
  const DSA = '/api/catalog/dataset-submissions'; const valTok = await login('validator@kai.example', 'validator123');
  const E5 = []; let td = await open('/data_sandbox.html', E5); await sleep(1500); let tw = td.window;
  const setv = (w, id, v) => { const el = w.document.getElementById(id); if (el) el.value = v; return !!el; };
  const fillAdd = (w, p, title, vis = 'Public') => {
    const ids = ['Title', 'Domain', 'Version', 'Size', 'Records', 'ShortDesc', 'FullDesc', 'License', 'Changelog', 'Kbli', 'Sensitivity', 'Layer', 'Format'];
    const vals = [title, 'Kesehatan', 'v1.2.0', '1.5 GB', '7500', 'Ringkasan uji ' + title, 'Deskripsi panjang uji', 'CC-BY-4.0 Indonesia Open AI', 'Pengajuan uji UI', 'KBLI 2', 'Terbatas', 'Gold', 'Parquet'];
    ids.forEach((k, i) => setv(w, p + k, vals[i])); const r = w.document.querySelector(`input[name="${p}Visibility"][value="${vis}"]`); if (r) r.checked = true;
  };
  tw.navigate('submit-data'); await sleep(900);
  t(!!tw.document.getElementById('userAddDatasetForm'), 'formulir Tambah Data tampil seperti semula');
  const dBefore = tw.eval('DATASETS.length');
  fillAdd(tw, 'uEd', 'Dataset Uji dari UI');
  tw.document.getElementById('userAddDatasetForm').dispatchEvent(new tw.Event('submit', { cancelable: true, bubbles: true })); await sleep(1800);
  let subs = (await api('GET', DSA, app)).d;
  t(subs.length === 1 && subs[0].title === 'Dataset Uji dari UI' && subs[0].approvalStatus === 'Menunggu Validasi' && subs[0].version === 'v1.2.0' && subs[0].recordCount === 7500, 'isi formulir Tambah Data -> tersimpan di database (tabel dataset_submissions)');
  const newId = subs[0]?.id;
  t(tw.eval('DATASETS.length') === dBefore + 1 && tw.eval('DATASETS[0].id') === newId && tw.eval('DATASETS[0]._db') === true && /^DS-KOM-0(2[2-9]|[3-9]\d)$/.test(newId), `UI memakai ID dari server (${newId}) dan menampilkan "Menunggu Validasi"`);
  t(tw.eval(`state.auditLogs.some(l=>l.datasetId==='${newId}'&&l.action==='Pengajuan Tambah Data')`), 'Audit Trail di halaman mencatat pengajuan');
  const bad1 = await api('POST', DSA, app, { title: 'x', short_description: 'x', domain: 'Kesehatan', kbli_sector: 'KBLI 2', sensitivity: 'Terbatas', layer: 'Gold', format: 'Parquet', version: '<b>1</b>' });
  t(bad1.s === 400, 'server menolak versi berisi HTML (400) walau UI tidak memeriksanya');

  td = await open('/data_sandbox.html', E5); await sleep(1800); tw = td.window;
  t(tw.eval(`DATASETS.some(d=>d.id==='${newId}'&&d._db&&d.approvalStatus==='Menunggu Validasi'&&d.version==='v1.2.0')`), 'muat ulang halaman -> dataset tetap ada (dibaca dari database)');
  t(tw.eval(`DATASETS.find(d=>d.id==='${newId}').provenance[0].title`).includes('Pengajuan Dataset Pengguna'), 'objek dataset dibangun ulang dengan bentuk yang sama seperti buatan UI');

  tw.setPerspective('validator'); await sleep(1500);
  t(tw.eval(`DATASETS.filter(d=>(d.approvalStatus||'Disetujui')==='Menunggu Validasi').some(d=>d.id==='${newId}')`), 'perspektif Admin Validator melihat pengajuan di antrean validasi');
  await tw.approveDatasetSubmission(newId); await sleep(1500);
  subs = (await api('GET', DSA, app)).d;
  t(subs[0].approvalStatus === 'Disetujui' && !!subs[0].validatedBy, 'Validator menyetujui di UI -> status di database: ' + subs[0].approvalStatus);
  t(tw.eval(`DATASETS.find(d=>d.id==='${newId}').approvalStatus`) === 'Disetujui', 'UI menampilkan status Disetujui');
  t((await api('GET', `/api/catalog/datasets/${newId}`, app)).s === 200, 'dataset yang disetujui masuk katalog (tabel datasets)');
  t((await api('GET', '/api/notifications', app)).d.some((n) => n.topic === 'dataset.submission.decided'), 'asinkron: pemilik menerima notifikasi hasil validasi');

  td = await open('/data_sandbox.html', E5); await sleep(1800); tw = td.window;
  t(tw.eval(`DATASETS.find(d=>d.id==='${newId}')?.approvalStatus`) === 'Disetujui' && tw.eval(`canSeeDatasetInCatalog(DATASETS.find(d=>d.id==='${newId}'))`) && tw.eval(`state.credentials.some(c=>c.datasetId==='${newId}'&&c.autoIssuedOwner)`), 'muat ulang sebagai pemilik -> dataset Disetujui tampil di katalog + API Key pemilik tersedia');

  tw.setPerspective('steward'); await sleep(1500);
  tw.openDatasetEditorModal(null); await sleep(300);
  fillAdd(tw, 'ed', 'Dataset Admin dari Modal');
  tw.document.querySelector('#modalRoot form').dispatchEvent(new tw.Event('submit', { cancelable: true, bubbles: true })); await sleep(1800);
  const admSubs = (await api('GET', DSA, rvTok)).d; const adminDs = admSubs.find((x) => x.title === 'Dataset Admin dari Modal');
  t(!!adminDs && adminDs.ownerRole === 'admin' && adminDs.approvalStatus === 'Menunggu Validasi', 'Admin: Tambah Dataset Baru (Manajemen Data) -> tersimpan di database');
  t(tw.document.getElementById('modalRoot').innerHTML.trim() === '', 'modal tertutup setelah berhasil');

  tw.setPerspective('validator'); await sleep(1500);
  tw.openRejectDatasetValidationModal(adminDs.id); await sleep(300);
  tw.document.getElementById('valRejectReason').value = 'metadata belum lengkap';
  await tw.submitRejectDatasetValidation(new tw.Event('submit', { cancelable: true }), adminDs.id); await sleep(1500);
  const rejected = (await api('GET', DSA, valTok)).d.find((x) => x.id === adminDs.id);
  t(rejected.approvalStatus === 'Ditolak' && rejected.validationNotes === 'metadata belum lengkap' && tw.eval(`DATASETS.find(d=>d.id==='${adminDs.id}').approvalStatus`) === 'Ditolak', 'Validator menolak di UI dengan alasan -> Ditolak tersimpan di database');
  const jsErr5 = E5.filter((e) => !/Could not load/.test(e)); // "Could not load" = font Google tidak terjangkau di lingkungan uji
  t(jsErr5.length === 0, 'tidak ada error JS di halaman katalog' + (jsErr5.length ? ' -> ' + jsErr5[0] : ''));

  console.log('\n[data_sandbox.html: Kebutuhan Data & Manajemen Data -> catalog-service -> database]');
  const NDA = '/api/catalog/data-needs'; const E6 = [];
  let nd = await open('/data_sandbox.html', E6); await sleep(1500); let nw = nd.window;
  nw.navigate('data-needs'); await sleep(900);
  t(!!nw.document.getElementById('dataNeedForm'), 'formulir Kebutuhan Data tampil seperti semula');
  const needsBefore = nw.eval('state.dataNeeds.length');
  setv(nw, 'needTitle', 'Data Kepadatan Gerbong Harian'); setv(nw, 'needKbli', 'KBLI 3'); setv(nw, 'needFormat', 'CSV'); setv(nw, 'needUrgency', 'Tinggi');
  setv(nw, 'needCoverage', '2025–2026 · Jabodetabek'); setv(nw, 'needDesc', 'Jumlah penumpang per gerbong per jam.'); setv(nw, 'needJustification', 'Model prediksi kepadatan.');
  nw.document.getElementById('dataNeedForm').dispatchEvent(new nw.Event('submit', { cancelable: true, bubbles: true })); await sleep(1800);
  let needs = (await api('GET', NDA, app)).d; const myNeed = needs.find((x) => x.title === 'Data Kepadatan Gerbong Harian');
  t(!!myNeed && myNeed.mine && myNeed.kbliSector === 'KBLI 3' && myNeed.preferredFormat === 'CSV' && myNeed.status === '', 'isi formulir Kebutuhan Data -> tersimpan di database (tabel data_needs)');
  const needId = myNeed?.id;
  t(nw.eval('state.dataNeeds.length') === needsBefore + 1 && nw.eval('state.dataNeeds[0].id') === needId && nw.eval('state.dataNeeds[0]._db') === true && /^NEED-2026-0(0[3-9]|[1-9]\d)$/.test(needId), `UI memakai ID dari server (${needId})`);
  t(nw.eval(`state.auditLogs.some(l=>l.datasetId==='${needId}'&&l.action==='Usulan Kebutuhan Data')`), 'Audit Trail di halaman mencatat usulan');
  nd = await open('/data_sandbox.html', E6); await sleep(1800); nw = nd.window;
  t(nw.eval(`state.dataNeeds.some(n=>n.id==='${needId}'&&n._db&&n.title==='Data Kepadatan Gerbong Harian')`), 'muat ulang halaman -> usulan tetap ada (dibaca dari database)');

  nw.setPerspective('steward'); await sleep(1500);
  t(nw.eval(`state.dataNeeds.some(n=>n.id==='${needId}')`), 'perspektif Admin melihat usulan dari pengguna');
  await nw.claimDataNeed(needId); await sleep(1200);
  let nb = (await api('GET', NDA, rvTok)).d.find((x) => x.id === needId);
  t(nb.status === 'Menunggu Peninjauan' && nb.providerMine && nw.eval(`state.dataNeeds.find(n=>n.id==='${needId}').providerAdminName`) === 'Nadia Kusuma, M.Kom.', 'Admin menekan "Penuhi Kebutuhan" -> penyedia & status tersimpan di database');
  await nw.updateDataNeedStatus(needId, 'Dalam Kurasi'); await sleep(1200);
  t((await api('GET', NDA, rvTok)).d.find((x) => x.id === needId).status === 'Dalam Kurasi', 'ubah status di UI -> tersimpan di database');
  await nw.unclaimDataNeed(needId); await sleep(1200);
  nb = (await api('GET', NDA, rvTok)).d.find((x) => x.id === needId);
  t(nb.status === '' && !nb.providerAdminName, '"Batal Penuhi" di UI -> penyedia dilepas di database');
  await nw.claimDataNeed(needId); await sleep(1200);

  nw.openAddDataForNeed(needId); await sleep(900);
  setv(nw, 'uEdNeedId', needId); fillAdd(nw, 'uEd', 'Dataset Pemenuh Kebutuhan UI');
  nw.document.getElementById('userAddDatasetForm').dispatchEvent(new nw.Event('submit', { cancelable: true, bubbles: true })); await sleep(1800);
  const needDs = (await api('GET', DSA, rvTok)).d.find((x) => x.title === 'Dataset Pemenuh Kebutuhan UI');
  nb = (await api('GET', NDA, rvTok)).d.find((x) => x.id === needId);
  t(!!needDs && needDs.fulfilledNeedId === needId && nb.status === 'Dalam Kurasi' && nb.linkedDatasetId === needDs.id, 'Tambah Data untuk usulan -> dataset tertaut ke usulan di database (status Dalam Kurasi)');
  nw.setPerspective('validator'); await sleep(1500); await nw.approveDatasetSubmission(needDs.id); await sleep(1500);
  nb = (await api('GET', NDA, app)).d.find((x) => x.id === needId);
  t(nb.status === 'Tersedia di Katalog', 'Validator menyetujui -> usulan menjadi "Tersedia di Katalog" di database');
  nd = await open('/data_sandbox.html', E6); await sleep(1800); nw = nd.window;
  t(nw.eval(`state.dataNeeds.find(n=>n.id==='${needId}')?.status`) === 'Tersedia di Katalog' && nw.eval(`state.dataNeeds.find(n=>n.id==='${needId}')?.linkedDatasetId`) === needDs.id, 'muat ulang sebagai pengguna -> status usulan dan tautan dataset tetap ada');

  nw.setPerspective('steward'); await sleep(1500);
  nw.openDatasetEditorModal(needDs.id); await sleep(400);
  t(nw.document.getElementById('edTitle')?.value === 'Dataset Pemenuh Kebutuhan UI', 'formulir Ubah/Perbarui terisi dari data database seperti semula');
  setv(nw, 'edTitle', 'Dataset Pemenuh Kebutuhan UI (Revisi)'); setv(nw, 'edVersion', 'v2.0.0'); setv(nw, 'edChangelog', 'Perbaikan metadata dari UI');
  nw.document.querySelector('#modalRoot form').dispatchEvent(new nw.Event('submit', { cancelable: true, bubbles: true })); await sleep(1800);
  let edited = (await api('GET', DSA, rvTok)).d.find((x) => x.id === needDs.id);
  t(edited.title.endsWith('(Revisi)') && edited.version === 'v2.0.0' && edited.versions.length === 2 && edited.versions[0].changes === 'Perbaikan metadata dari UI', 'Admin mengubah dataset di UI -> tersimpan di database + riwayat versi bertambah');
  t(nw.eval(`DATASETS.find(d=>d.id==='${needDs.id}').versions.length`) === 2 && nw.eval(`DATASETS.find(d=>d.id==='${needDs.id}').title`).endsWith('(Revisi)'), 'UI menampilkan hasil perubahan dan riwayat versi');
  t((await api('GET', `/api/catalog/datasets/${needDs.id}`, app)).d.name.endsWith('(Revisi)'), 'katalog (tabel datasets) ikut diperbarui');
  nd = await open('/data_sandbox.html', E6); await sleep(1500); nw = nd.window; nw.setPerspective('steward'); await sleep(1500);
  t(nw.eval(`DATASETS.find(d=>d.id==='${needDs.id}')?.version`) === 'v2.0.0' && nw.eval(`DATASETS.find(d=>d.id==='${needDs.id}')?.versions?.length`) === 2, 'muat ulang -> perubahan dan riwayat versi tetap ada');

  const callsBefore = nw.AKP.calls.length;
  await nw.confirmDeleteDataset(needDs.id); await sleep(1500);
  nb = (await api('GET', NDA, rvTok)).d.find((x) => x.id === needId);
  t((await api('GET', `/api/catalog/datasets/${needDs.id}`, app)).s === 404 && !(await api('GET', DSA, rvTok)).d.some((x) => x.id === needDs.id) && !nw.eval(`DATASETS.some(d=>d.id==='${needDs.id}')`), 'Admin menghapus dataset di UI -> hilang dari database dan katalog');
  t(nb.linkedDatasetId === null && nb.status === 'Dalam Kurasi', 'usulan kebutuhan data yang tertaut ikut dilepas (kembali Dalam Kurasi)');
  const seedBefore = nw.eval('DATASETS.length'); await nw.confirmDeleteDataset('DS-KOM-002'); await sleep(500);
  t(nw.eval('DATASETS.length') === seedBefore - 1 && !nw.AKP.calls.slice(callsBefore).some((c) => c.startsWith('DELETE') && c.includes('DS-KOM-002')), 'dataset contoh bawaan tetap lokal (tidak mengirim hapus ke server)');
  const jsErr6 = E6.filter((e) => !/Could not load/.test(e));
  t(jsErr6.length === 0, 'tidak ada error JS di halaman katalog' + (jsErr6.length ? ' -> ' + jsErr6[0] : ''));
} catch (e) { console.error('ERROR', e); bad++; }
console.log(`\nHasil UI: ${ok} lulus, ${bad} gagal`); procs.forEach((p) => p.kill()); await new Promise((r) => setTimeout(r, 800)); await tdb.drop(); process.exit(bad ? 1 : 0);
