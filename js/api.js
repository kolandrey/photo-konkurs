// Слой доступа к данным: Supabase (боевой режим) или localStorage (демо).
const cfg = window.CONTEST_CONFIG || {};
export const isDemo = !cfg.supabaseUrl || !cfg.supabaseKey;

// ---------------------------------------------------------------- Supabase
function remoteApi() {
  const url = cfg.supabaseUrl.replace(/\/+$/, '');
  const key = cfg.supabaseKey;
  const headers = (extra = {}) => {
    const h = { apikey: key, ...extra };
    if (key.startsWith('eyJ')) h.Authorization = 'Bearer ' + key;
    return h;
  };

  async function rpc(fn, params = {}) {
    let r;
    try {
      r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(params),
      });
    } catch (e) {
      throw new Error('Нет связи с сервером. Проверьте интернет.');
    }
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!r.ok) throw new Error((data && data.message) || `Ошибка сервера (${r.status})`);
    return data;
  }

  return {
    rpc,
    async uploadPhoto(blob) {
      const path = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.jpg`;
      const r = await fetch(`${url}/storage/v1/object/photos/${path}`, {
        method: 'POST',
        headers: headers({ 'Content-Type': blob.type || 'image/jpeg', 'x-upsert': 'false' }),
        body: blob,
      });
      if (!r.ok) {
        let msg = `Не удалось загрузить фото (${r.status})`;
        try { msg = (await r.json()).message || msg; } catch {}
        throw new Error(msg);
      }
      return `${url}/storage/v1/object/public/photos/${path}`;
    },
  };
}

// ---------------------------------------------------------------- Демо
function demoApi() {
  const KEY = 'photo-konkurs-demo-v1';
  const svg = (label, c1, c2, emoji) =>
    'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="800" height="600" fill="url(#g)"/><text x="400" y="300" font-size="180" text-anchor="middle" dominant-baseline="middle">${emoji}</text><text x="400" y="540" font-size="36" font-family="sans-serif" fill="#fff" text-anchor="middle">${label}</text></svg>`);

  function seed() {
    const pal = [['#f6a04d', '#e2574c', '🌻'], ['#4facfe', '#00c6fb', '⛪'], ['#43e97b', '#38a169', '🌳'],
      ['#a18cd1', '#fbc2eb', '🕊️'], ['#f093fb', '#f5576c', '🌸'], ['#5ee7df', '#3a7bd5', '⛵'],
      ['#fddb92', '#d1fdff', '☀️'], ['#c79081', '#dfa579', '🐝']];
    const authors = ['Маша Иванова', 'Петя Смирнов', 'Аня Кузнецова', 'Ваня Попов', 'Лиза Соколова',
      'Миша Лебедев', 'Катя Новикова', 'Даня Морозов'];
    const titles = ['Летний луг', 'Храм на холме', 'Бабушкин сад', 'Голубь мира', 'Весна', 'На реке',
      'Утро в деревне', 'Пасека'];
    const works = titles.map((t, i) => ({
      id: i + 1, author: authors[i], age: String(6 + i), contact: '+7 900 000-00-0' + i,
      title: t, description: 'Описание работы «' + t + '». Рисовали всей семьёй, потом сфотографировали.',
      photo1: svg(t + ' — 1', pal[i][0], pal[i][1], pal[i][2]),
      photo2: svg(t + ' — 2', pal[i][1], pal[i][0], pal[i][2]),
      status: i < 7 ? 'approved' : 'pending', created_at: new Date().toISOString(),
      nominations: i % 3 === 0 ? [1, 2] : [((i % 3) + 1)],
    }));
    return {
      settings: { title: 'Фотоконкурс «Мой край» (демо)', intro: 'Это демонстрационная версия: всё, что вы здесь делаете, хранится только в вашем браузере.',
        submissions_open: true, voting_open: true, gallery_open: true, results_public: false,
        blind_judging: true, max_score: 10 },
      password: 'admin',
      nominations: [
        { id: 1, title: 'Природа', description: 'Пейзажи, животные, растения', sort: 1 },
        { id: 2, title: 'Храмы и святыни', description: '', sort: 2 },
        { id: 3, title: 'Моя семья', description: '', sort: 3 },
      ],
      works,
      jurors: [{ id: 1, name: 'Демо-жюри', token: 'demo' }],
      scores: [{ juror_id: 1, work_id: 1, nomination_id: 1, score: 8, comment: '' }],
      seq: { work: works.length, nom: 3, juror: 1 },
    };
  }
  let db;
  try { db = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch { db = seed(); }
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(db)); }
    catch (e) { if (!/quota/i.test(e.name + e.message)) return; throw new Error('В демо-режиме закончилось место в браузере. Нажмите «Сбросить демо» в настройках.'); }
  };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const fail = (m) => { throw new Error(m); };
  const checkAdmin = (p) => { if (p !== db.password) fail('Неверный пароль администратора'); };
  const juror = (t) => db.jurors.find((j) => j.token === t) || fail('Ссылка члена жюри недействительна. Обратитесь к организатору.');
  const approved = () => db.works.filter((w) => w.status === 'approved');
  const strip = (w, hideAuthor) => ({ ...w, contact: null, author: hideAuthor ? null : w.author });
  const sortedNoms = () => [...db.nominations].sort((a, b) => a.sort - b.sort || a.id - b.id);

  const fns = {
    public_state() {
      const s = db.settings;
      let results = null;
      if (s.results_public) {
        const ok = new Set(approved().map((w) => w.id));
        results = aggregate(db.scores.filter((x) => ok.has(x.work_id)));
      }
      return { settings: s, nominations: sortedNoms(),
        works: s.gallery_open || s.results_public ? approved().map((w) => strip(w, false)) : [], results };
    },
    submit_work(p) {
      if (!db.settings.submissions_open) fail('Приём работ закрыт');
      if (!p.p_author?.trim()) fail('Укажите автора');
      if (!p.p_photo1) fail('Нужна хотя бы одна фотография');
      const id = ++db.seq.work;
      db.works.push({ id, author: p.p_author.trim(), age: p.p_age || '', contact: p.p_contact || '',
        title: p.p_title || '', description: p.p_description || '', photo1: p.p_photo1, photo2: p.p_photo2 || null,
        status: 'pending', created_at: new Date().toISOString(), nominations: (p.p_nominations || []).map(Number) });
      return id;
    },
    jury_state(p) {
      const j = juror(p.p_token);
      return { juror: { id: j.id, name: j.name }, settings: db.settings, nominations: sortedNoms(),
        works: approved().map((w) => strip(w, db.settings.blind_judging)),
        scores: db.scores.filter((s) => s.juror_id === j.id) };
    },
    jury_score(p) {
      const j = juror(p.p_token);
      if (!db.settings.voting_open) fail('Голосование сейчас закрыто');
      const w = db.works.find((x) => x.id === p.p_work);
      if (!w || w.status !== 'approved' || !w.nominations.includes(p.p_nomination)) fail('Работа не участвует в этой номинации');
      db.scores = db.scores.filter((s) => !(s.juror_id === j.id && s.work_id === p.p_work && s.nomination_id === p.p_nomination));
      if (p.p_score != null) {
        if (p.p_score < 1 || p.p_score > db.settings.max_score) fail('Недопустимая оценка');
        db.scores.push({ juror_id: j.id, work_id: p.p_work, nomination_id: p.p_nomination, score: p.p_score, comment: p.p_comment || '' });
      }
    },
    admin_state(p) {
      checkAdmin(p.p_pass);
      return { settings: db.settings, nominations: sortedNoms(), works: db.works, jurors: db.jurors, scores: db.scores };
    },
    admin_save_settings(p) { checkAdmin(p.p_pass); Object.assign(db.settings, p.p); },
    admin_change_password(p) {
      checkAdmin(p.p_pass);
      if ((p.p_new || '').length < 6) fail('Пароль должен быть не короче 6 символов');
      db.password = p.p_new;
    },
    admin_save_nomination(p) {
      checkAdmin(p.p_pass);
      if (!p.p_title?.trim()) fail('Укажите название номинации');
      if (p.p_id == null) {
        const id = ++db.seq.nom;
        db.nominations.push({ id, title: p.p_title.trim(), description: p.p_description || '', sort: p.p_sort || 0 });
        return id;
      }
      Object.assign(db.nominations.find((n) => n.id === p.p_id), { title: p.p_title.trim(), description: p.p_description || '', sort: p.p_sort ?? 0 });
      return p.p_id;
    },
    admin_delete_nomination(p) {
      checkAdmin(p.p_pass);
      db.nominations = db.nominations.filter((n) => n.id !== p.p_id);
      db.works.forEach((w) => (w.nominations = w.nominations.filter((x) => x !== p.p_id)));
      db.scores = db.scores.filter((s) => s.nomination_id !== p.p_id);
    },
    admin_save_work(p) {
      checkAdmin(p.p_pass);
      if (!p.p_author?.trim()) fail('Укажите автора');
      if (!p.p_photo1) fail('Нужна хотя бы одна фотография');
      const ids = new Set(db.nominations.map((n) => n.id));
      const data = { author: p.p_author.trim(), age: p.p_age || '', contact: p.p_contact || '', title: p.p_title || '',
        description: p.p_description || '', photo1: p.p_photo1, photo2: p.p_photo2 || null,
        nominations: (p.p_nominations || []).map(Number).filter((x) => ids.has(x)) };
      if (p.p_id == null) {
        const id = ++db.seq.work;
        db.works.push({ id, ...data, status: p.p_status || 'approved', created_at: new Date().toISOString() });
        return id;
      }
      const w = db.works.find((x) => x.id === p.p_id) || fail('Работа не найдена');
      Object.assign(w, data, p.p_status ? { status: p.p_status } : {});
      return w.id;
    },
    admin_set_status(p) {
      checkAdmin(p.p_pass);
      db.works.forEach((w) => { if (p.p_ids.includes(w.id)) w.status = p.p_status; });
    },
    admin_delete_work(p) {
      checkAdmin(p.p_pass);
      db.works = db.works.filter((w) => w.id !== p.p_id);
      db.scores = db.scores.filter((s) => s.work_id !== p.p_id);
    },
    admin_add_juror(p) {
      checkAdmin(p.p_pass);
      if (!p.p_name?.trim()) fail('Укажите имя');
      const j = { id: ++db.seq.juror, name: p.p_name.trim(), token: crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) };
      db.jurors.push(j);
      return j;
    },
    admin_delete_juror(p) {
      checkAdmin(p.p_pass);
      db.jurors = db.jurors.filter((j) => j.id !== p.p_id);
      db.scores = db.scores.filter((s) => s.juror_id !== p.p_id);
    },
  };

  return {
    async rpc(fn, params = {}) {
      await new Promise((r) => setTimeout(r, 60));
      const before = JSON.stringify(db);
      try {
        const res = fns[fn](params);
        save();
        return clone(res ?? null);
      } catch (e) {
        db = JSON.parse(before);
        throw e;
      }
    },
    async uploadPhoto(blob) {
      // в демо храним уменьшенную копию прямо в браузере
      const small = await resizeImage(blob, 700, 0.7);
      return await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(small); });
    },
    reset() { try { localStorage.removeItem(KEY); } catch {} },
  };
}

// ---------------------------------------------------------------- общие утилиты

// Сводка оценок: [{nomination_id, work_id, avg, count, sum}]
export function aggregate(scores) {
  const m = new Map();
  for (const s of scores) {
    const k = s.nomination_id + ':' + s.work_id;
    const a = m.get(k) || { nomination_id: s.nomination_id, work_id: s.work_id, sum: 0, count: 0 };
    a.sum += s.score; a.count++;
    m.set(k, a);
  }
  return [...m.values()].map((a) => ({ ...a, avg: Math.round((a.sum / a.count) * 100) / 100 }));
}

// Уменьшает фотографию перед загрузкой (экономит место и ускоряет показ).
export async function resizeImage(file, maxSide = 1800, quality = 0.85) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bmp = await new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('Не удалось открыть изображение. Используйте JPG или PNG.'));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = bmp.width, h = bmp.height;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return await new Promise((res) => c.toBlob(res, 'image/jpeg', quality));
}

const impl = isDemo ? demoApi() : remoteApi();

export const api = {
  publicState: () => impl.rpc('public_state'),
  submitWork: (w) => impl.rpc('submit_work', {
    p_author: w.author, p_age: w.age, p_contact: w.contact, p_title: w.title,
    p_description: w.description, p_photo1: w.photo1, p_photo2: w.photo2, p_nominations: w.nominations }),
  uploadPhoto: async (file) => impl.uploadPhoto(await resizeImage(file)),
  juryState: (token) => impl.rpc('jury_state', { p_token: token }),
  juryScore: (token, workId, nomId, score, comment) => impl.rpc('jury_score', {
    p_token: token, p_work: workId, p_nomination: nomId, p_score: score, p_comment: comment || '' }),
  adminState: (pass) => impl.rpc('admin_state', { p_pass: pass }),
  adminSaveSettings: (pass, s) => impl.rpc('admin_save_settings', { p_pass: pass, p: s }),
  adminChangePassword: (pass, np) => impl.rpc('admin_change_password', { p_pass: pass, p_new: np }),
  adminSaveNomination: (pass, n) => impl.rpc('admin_save_nomination', {
    p_pass: pass, p_id: n.id ?? null, p_title: n.title, p_description: n.description || '', p_sort: n.sort ?? 0 }),
  adminDeleteNomination: (pass, id) => impl.rpc('admin_delete_nomination', { p_pass: pass, p_id: id }),
  adminSaveWork: (pass, w) => impl.rpc('admin_save_work', {
    p_pass: pass, p_id: w.id ?? null, p_author: w.author, p_age: w.age || '', p_contact: w.contact || '',
    p_title: w.title || '', p_description: w.description || '', p_photo1: w.photo1, p_photo2: w.photo2 || null,
    p_status: w.status || null, p_nominations: w.nominations || [] }),
  adminSetStatus: (pass, ids, status) => impl.rpc('admin_set_status', { p_pass: pass, p_ids: ids, p_status: status }),
  adminDeleteWork: (pass, id) => impl.rpc('admin_delete_work', { p_pass: pass, p_id: id }),
  adminAddJuror: (pass, name) => impl.rpc('admin_add_juror', { p_pass: pass, p_name: name }),
  adminDeleteJuror: (pass, id) => impl.rpc('admin_delete_juror', { p_pass: pass, p_id: id }),
  resetDemo: () => impl.reset && impl.reset(),
};
