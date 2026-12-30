// Membaca berkas yang dipilih, lalu menyusun skema kolom dan contoh baris dari isinya.
(function () {
  const MAX_FULL = 20 * 1024 * 1024;

  function parseCsv(text) {
    const head = text.slice(0, 5000);
    const delim = [',', ';', '\t'].sort((a, b) => head.split(b).length - head.split(a).length)[0];
    const rows = []; let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c !== '"') cell += c;
        else if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === delim) { row.push(cell.trim()); cell = ''; }
      else if (c === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
    return rows.filter((r) => r.some(Boolean));
  }

  const isNum = (v) => /^-?(0|[1-9]\d*)([.,]\d+)?$/.test(v);
  const isEmpty = (v) => v === '' || v === '-' || v === null || v === undefined;

  // Tabel BPS sering memiliki judul kolom bertingkat: gabungkan semua baris judul.
  function fromCsv(text) {
    const rows = parseCsv(text.replace(/^\uFEFF/, ''));
    if (rows.length < 2) return null;
    let start = rows.findIndex((r) => r[0] && !isNum(r[0]) && r.slice(1).some(isNum));
    if (start < 1) start = 1;
    const width = Math.max(...rows.map((r) => r.length));
    const header = rows.slice(0, start).map((r) => {
      const out = [];
      for (let i = 0; i < width; i++) out[i] = r[i] || (i > 1 && start > 1 ? out[i - 1] : '') || '';
      return out;
    });
    const used = new Set();
    const names = Array.from({ length: width }, (_, i) => {
      let parts = [...new Set(header.map((h) => h[i]).filter(Boolean))];
      const shared = parts.filter((p) => i > 0 && width > 2 && header.some((h) => h.slice(1).every((v) => v === p)));
      if (parts.length > shared.length) parts = parts.filter((p) => !shared.includes(p));
      let name = (parts.join(' - ') || `kolom_${i + 1}`).slice(0, 110), n = 2;
      while (used.has(name)) name = `${name} (${n++})`;
      used.add(name);
      return name;
    });
    let body = rows.slice(start);
    if (width > 1) body = body.filter((r) => r.slice(1).some((v) => v !== '')); // buang catatan kaki
    return { names, records: body.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? '']))) };
  }

  function fromJson(text, ext) {
    let list = ext === 'jsonl'
      ? text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
      : JSON.parse(text);
    if (list && list.type === 'FeatureCollection') list = list.features.map((f) => f.properties || {});
    if (list && !Array.isArray(list)) list = list.data || [list];
    const records = list.filter((r) => r && typeof r === 'object');
    const names = [...new Set(records.slice(0, 200).flatMap((r) => Object.keys(r)))];
    const show = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
    return { names, records: records.map((r) => Object.fromEntries(names.map((n) => [n, show(r[n])]))) };
  }

  function describe(name, values) {
    const filled = values.filter((v) => !isEmpty(v));
    let type = 'string';
    if (filled.length) {
      if (filled.every((v) => /^-?(0|[1-9]\d*)$/.test(v))) type = 'integer';
      else if (filled.every(isNum)) type = 'float';
      else if (filled.every((v) => /^(true|false)$/i.test(v))) type = 'boolean';
      else if (filled.every((v) => /^\d{4}-\d{2}-\d{2}/.test(v))) type = 'date';
    }
    let rule = filled.length ? `${new Set(filled).size} nilai unik` : 'Tidak ada isi';
    if (type === 'integer' || type === 'float') {
      const nums = filled.map((v) => Number(v.replace(',', '.')));
      rule = `${nums.reduce((a, b) => Math.min(a, b))} <= x <= ${nums.reduce((a, b) => Math.max(a, b))}`;
    }
    return { name, type, nullable: filled.length < values.length, desc: `Kolom "${name}" dari berkas unggahan.`, rule, pii: null };
  }

  async function analyze(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    const full = file.size <= MAX_FULL;
    if (!full && !['csv', 'tsv', 'txt'].includes(ext)) return null;
    const text = await (full ? file : file.slice(0, 2 * 1024 * 1024)).text();
    const data = ['json', 'jsonl', 'geojson'].includes(ext) ? fromJson(text, ext) : fromCsv(text);
    if (!data || !data.names.length || !data.records.length) return null;
    const names = data.names.slice(0, 60).filter((n) => n !== '__proto__');
    return {
      fileName: file.name,
      recordCount: full ? data.records.length : 0,
      schema: names.map((n) => describe(n, data.records.map((r) => r[n]))),
      samples: data.records.slice(0, 10).map((r) => Object.fromEntries(names.map((n) => [n, String(r[n]).slice(0, 200)])))
    };
  }

  const original = window.applySelectedDatasetFiles;
  window.applySelectedDatasetFiles = function (fileList, sourceType, datasetId, prefix = 'ed') {
    original.apply(this, arguments);
    const upload = state[prefix === 'uEd' ? 'pendingUserDatasetUpload' : 'pendingDatasetUpload'];
    const file = Array.from(fileList || []).find((f) => /\.(csv|tsv|txt|json|jsonl|geojson)$/i.test(f.name));
    if (!upload) return;
    if (!file) { showToast('Skema tidak bisa dibaca dari jenis berkas ini. Gunakan CSV atau JSON.'); return; }
    upload.previewPromise = analyze(file).catch(() => null).then((preview) => {
      if (!preview) { showToast(`Isi ${file.name} tidak bisa dibaca.`); return null; }
      const records = document.getElementById(`${prefix}Records`);
      if (records && preview.recordCount) records.value = preview.recordCount;
      showToast(`Terbaca ${preview.schema.length} kolom dari ${file.name}.`);
      return preview;
    });
  };
})();
