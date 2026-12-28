// Слой доступа к данным: сервер на Cloudflare (папка server) или localStorage (демо).
const cfg = window.CONTEST_CONFIG || {};
export const isDemo = !cfg.apiUrl;
// у каждого конкурса свои ключи в браузере, чтобы пароли и «кто я» не путались
export const storeKey = (k) => (cfg.id ? cfg.id + '-' + k : k);

// ---------------------------------------------------------------- Сервер
function remoteApi() {
  const url = cfg.apiUrl.replace(/\/+$/, '');

  async function send(path, options, failText) {
    let r;
    try { r = await fetch(url + path, { method: 'POST', ...options }); }
    catch (e) { throw new Error('Нет связи с сервером. Проверьте интернет.'); }
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!r.ok) throw new Error((data && data.message) || `${failText} (${r.status})`);
    return data;
  }

  return {
    async rpc(fn, params = {}) {
      const data = await send('/rpc/' + fn, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) }, 'Ошибка сервера');
      // название конкурса по умолчанию — «Связь времён» (если в настройках осталось просто «Фотоконкурс»)
      if (data && data.settings && /^\s*фотоконкурс\s*$/i.test(data.settings.title || '')) data.settings.title = 'Фотоконкурс «Связь времён»';
      return data;
    },
    // Фото кладётся в двух размерах: «…-f.jpg» (полное) и «…-t.jpg» (уменьшенная копия для плиток и списков).
    async uploadPhoto(blob, thumb) {
      const base = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}`;
      let pass = null;
      try { pass = sessionStorage.getItem(storeKey('konkurs-admin-pass')); } catch {}
      // когда приём закрыт, фото может добавить только администратор
      const put = (b, path) => send('/photo?path=' + encodeURIComponent(path), {
        headers: { 'Content-Type': 'image/jpeg', ...(pass ? { 'x-admin-pass': encodeURIComponent(pass) } : {}) }, body: b }, 'Не удалось загрузить фото');
      if (!thumb) return (await put(blob, base + '.jpg')).url;
      const full = await put(blob, base + '-f.jpg');
      try { await put(thumb, base + '-t.jpg'); } catch (e) { console.warn('уменьшенная копия не загрузилась', e); }
      return full.url;
    },
  };
}


// ---------------------------------------------------------------- Демо
// Повторяет логику функций из server/src/index.js, но хранит всё в браузере.
function demoApi() {
  const KEY = 'photo-konkurs-demo-v2';
  const svg = (label, c1, c2, emoji) =>
    'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="800" height="600" fill="url(#g)"/><text x="400" y="300" font-size="180" text-anchor="middle" dominant-baseline="middle">${emoji}</text><text x="400" y="540" font-size="36" font-family="sans-serif" fill="#fff" text-anchor="middle">${label}</text></svg>`);

  function seed() {
    const groups = ['Дошкольники', 'Школьники', 'Взрослые', 'Семейная работа'];
    const pal = [['#f6a04d', '#e2574c', '🏡'], ['#4facfe', '#00c6fb', '⛪'], ['#43e97b', '#38a169', '🌳'],
      ['#a18cd1', '#fbc2eb', '🕊️'], ['#f093fb', '#f5576c', '🌸'], ['#5ee7df', '#3a7bd5', '⛵'],
      ['#fddb92', '#d1fdff', '☀️'], ['#c79081', '#dfa579', '🔔'], ['#89f7fe', '#66a6ff', '🏙️'],
      ['#fbc2eb', '#a6c1ee', '🌄'], ['#fdfbfb', '#c3cfe2', '❄️'], ['#f6d365', '#fda085', '🌾']];
    const authors = ['Маша Иванова', 'Петя Смирнов', 'Аня Кузнецова', 'Ваня Попов', 'Лиза Соколова', 'Миша Лебедев',
      'Катя Новикова', 'Даня Морозов', 'Оля Волкова', 'Семья Петровых', 'Игорь Зайцев', 'Семья Орловых'];
    const titles = ['Родная улица', 'Храм на холме', 'Бабушкин сад', 'Звонница', 'Весна в селе', 'На реке',
      'Утро в деревне', 'Колокола', 'Огни города', 'Купола на закате', 'Зимний двор', 'Поле у храма'];
    const works = titles.map((t, i) => ({
      id: i + 1, author: authors[i], age: String(5 + i), contact: '+7 900 000-00-' + String(i).padStart(2, '0'),
      age_group: groups[i % 4], reached: 1,
      title: t, description: 'Описание работы «' + t + '».',
      photo1: svg(t + ' — 1', pal[i][0], pal[i][1], pal[i][2]),
      photo2: svg(t + ' — 2', pal[i][1], pal[i][0], pal[i][2]),
      status: i < 11 ? 'approved' : 'pending', created_at: new Date().toISOString(),
      nominations: [/храм|колокол|звонниц|купол/i.test(t) ? 2 : 1],
    }));
    return {
      settings: { title: 'Фотоконкурс (демо)', intro: 'Это демонстрационная версия: всё, что вы здесь делаете, хранится только в вашем браузере.',
        submissions_open: true, voting_open: true, gallery_open: true, results_public: false, live_public: true,
        blind_judging: true, max_score: 10, round: 1, round_date: null, time_limit: false, vote_from: 8, vote_to: 20,
        pass1: 0, pass2: 0, jury_see_others: true, age_groups: groups.join('\n') },
      password: 'admin',
      nominations: [
        { id: 1, title: 'Город и село', description: '', sort: 1 },
        { id: 2, title: 'Храмы', description: '', sort: 2 },
      ],
      works,
      jurors: [{ id: 1, name: 'Демо-жюри', token: 'demo' }, { id: 2, name: 'Второй член жюри', token: 'demo2' },
        { id: 3, name: 'Третий член жюри', token: 'demo3' }],
      votes: [{ juror_id: 2, work_id: 1, round: 1, value: 1 }, { juror_id: 3, work_id: 2, round: 1, value: 1 },
        { juror_id: 2, work_id: 3, round: 1, value: null }, { juror_id: 3, work_id: 4, round: 1, value: 1 }],
      seq: { work: works.length, nom: 2, juror: 3 },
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
  const strip = (w, hideAuthor) => ({ ...w, contact: null, incomplete: null, author: hideAuthor ? null : w.author });
  const sortedNoms = () => [...db.nominations].sort((a, b) => a.sort - b.sort || a.id - b.id);
  const groupList = () => db.settings.age_groups.split('\n').map((g) => g.trim()).filter(Boolean);

  function voteBlock() {
    const s = db.settings;
    if (s.round < 1) return 'Голосование ещё не началось';
    if (s.round > 3) return 'Голосование завершено';
    if (!s.voting_open) return `Голосование ${s.round} тура сейчас закрыто`;
    if (s.time_limit) {
      const { date, hour } = moscowNow();
      if (s.round_date && date !== s.round_date) {
        return `${s.round} тур проходит ${s.round_date.split('-').reverse().join('.')} с ${s.vote_from}:00 до ${s.vote_to}:00 по Москве`;
      }
      if (hour < s.vote_from || hour >= s.vote_to) return `Голосование идёт с ${s.vote_from}:00 до ${s.vote_to}:00 по Москве`;
    }
    return null;
  }
  const threshold = (r) => {
    const v = r === 1 ? db.settings.pass1 : db.settings.pass2;
    return v > 0 ? v : Math.floor(db.jurors.length / 2) + 1;
  };
  const stats = () => {
    const ok = new Set(approved().map((w) => w.id));
    return aggregate(db.votes.filter((v) => ok.has(v.work_id)));
  };
  const eligible = (id) => db.works.find((w) => w.id === id && w.status === 'approved' && !w.dq && w.reached >= db.settings.round);
  // все члены жюри проголосовали по всем работам тура → голосование закрывается само
  function roundDone() {
    const r = db.settings.round;
    const ws = db.works.filter((w) => w.status === 'approved' && !w.dq && w.reached >= r);
    return r >= 1 && r <= 3 && db.jurors.length > 0 && ws.length > 0 && db.jurors.every((j) => ws.every((w) =>
      db.votes.some((v) => v.juror_id === j.id && v.work_id === w.id && v.round === r && v.value != null)));
  }
  const autoClose = () => { if (db.settings.voting_open && roundDone()) db.settings.voting_open = false; };

  const fns = {
    public_state() {
      const s = db.settings;
      return { settings: s, vote_block: voteBlock(), jurors_count: db.jurors.length, nominations: sortedNoms(),
        works: s.gallery_open || s.results_public || s.live_public ? approved().map((w) => strip(w, false)) : [],
        stats: s.results_public || s.live_public ? stats() : null };
    },
    submit_work(p) {
      if (!db.settings.submissions_open || (db.settings.submit_until && Date.now() >= Date.parse(db.settings.submit_until))) fail('Приём работ закрыт');
      if (!p.p_author?.trim()) fail('Укажите автора');
      if (!p.p_photo1) fail('Нужна хотя бы одна фотография');
      if (groupList().length && !groupList().includes((p.p_group || '').trim())) fail('Выберите возрастную группу');
      const id = ++db.seq.work;
      db.works.push({ id, author: p.p_author.trim(), age: p.p_age || '', contact: p.p_contact || '', age_group: (p.p_group || '').trim(),
        reached: 1, title: p.p_title || '', description: p.p_description || '', photo1: p.p_photo1, photo2: p.p_photo2 || null,
        status: 'pending', created_at: new Date().toISOString(), nominations: (p.p_nominations || []).map(Number) });
      return id;
    },
    jury_state(p) {
      const j = juror(p.p_token);
      const min = Math.min(Math.max(db.settings.round, 1), 3);
      return { juror: { id: j.id, name: j.name }, settings: db.settings, vote_block: voteBlock(), nominations: sortedNoms(),
        works: approved().filter((w) => w.reached >= min).map((w) => strip(w, db.settings.blind_judging)),
        votes: db.votes.filter((v) => v.juror_id === j.id).map(({ work_id, round, value, comment }) => ({ work_id, round, value, comment: comment || '' })) };
    },
    jury_others(p) {
      const j = juror(p.p_token);
      if (db.settings.jury_see_others === false) return { jurors: [], votes: [] };
      const r = Math.min(Math.max(db.settings.round, 1), 3);
      return { jurors: db.jurors.filter((x) => x.id !== j.id).map(({ id, name }) => ({ id, name })),
        votes: db.votes.filter((v) => v.round === r && v.juror_id !== j.id).map(({ juror_id, work_id, value, comment }) => ({ juror_id, work_id, value, comment: comment || '' })) };
    },
    jury_view(p) {
      const j = juror(p.p_token);
      if (voteBlock() || !eligible(p.p_work)) return;
      const r = db.settings.round;
      if (!db.votes.some((v) => v.juror_id === j.id && v.work_id === p.p_work && v.round === r)) {
        db.votes.push({ juror_id: j.id, work_id: p.p_work, round: r, value: null });
      }
    },
    jury_vote(p) {
      const j = juror(p.p_token);
      const b = voteBlock(); if (b) fail(b);
      const s = db.settings, r = s.round;
      if (!eligible(p.p_work)) fail(`Работа не участвует в ${r} туре`);
      const v = p.p_value;
      if (v != null) {
        if (r <= 2 && v !== 1 && v !== 0) fail('Выберите «проходит» или «не проходит»');
        if (r === 3 && (v < 1 || v > s.max_score)) fail(`Оценка должна быть от 1 до ${s.max_score}`);
      }
      const old = db.votes.find((x) => x.juror_id === j.id && x.work_id === p.p_work && x.round === r);
      if (old) old.value = v ?? null;
      else db.votes.push({ juror_id: j.id, work_id: p.p_work, round: r, value: v ?? null, comment: '' });
      autoClose();
    },
    jury_comment(p) {
      const j = juror(p.p_token);
      const b = voteBlock(); if (b) fail(b);
      const r = db.settings.round;
      if (!eligible(p.p_work)) fail(`Работа не участвует в ${r} туре`);
      const old = db.votes.find((x) => x.juror_id === j.id && x.work_id === p.p_work && x.round === r);
      if (old) old.comment = String(p.p_text || '').slice(0, 2000);
      else db.votes.push({ juror_id: j.id, work_id: p.p_work, round: r, value: null, comment: String(p.p_text || '').slice(0, 2000) });
    },
    admin_state(p) {
      checkAdmin(p.p_pass);
      return { settings: db.settings, vote_block: voteBlock(), round_done: roundDone(), thresholds: { 1: threshold(1), 2: threshold(2) },
        nominations: sortedNoms(), works: db.works, jurors: db.jurors, votes: db.votes };
    },
    admin_save_settings(p) {
      checkAdmin(p.p_pass);
      const x = { ...p.p };
      if ('age_groups' in x) x.age_groups = String(x.age_groups).split(/\r?\n/).map((g) => g.trim()).filter(Boolean).join('\n');
      if ('round_date' in x) x.round_date = x.round_date || null;
      if ('submit_until' in x) x.submit_until = x.submit_until || null;
      Object.assign(db.settings, x);
    },
    admin_round(p) {
      checkAdmin(p.p_pass);
      const s = db.settings, r = s.round;
      let moved = 0, t = null;
      if (p.p_action === 'start') {
        if (r > 3) fail('Конкурс уже завершён');
        s.round = Math.max(r, 1); s.voting_open = true;
      } else if (p.p_action === 'pause') {
        s.voting_open = false;
      } else if (p.p_action === 'close') {
        if (r < 1 || r > 3) fail('Сейчас нет идущего тура');
        if (r < 3) {
          t = threshold(r);
          approved().filter((w) => w.reached === r && !w.dq).forEach((w) => {
            const vs = db.votes.filter((v) => v.work_id === w.id && v.round === r);
            const yes = vs.filter((v) => v.value === 1).length;
            if (yes >= t) { w.reached = r + 1; moved++; }
          });
        }
        Object.assign(s, { round: r + 1, voting_open: false, round_date: null });
      } else if (p.p_action === 'back') {
        if (r < 1) fail('Голосование ещё не начиналось');
        if (r >= 2 && r <= 3) db.works.forEach((w) => { if (w.reached >= r) { w.reached = r - 1; moved++; } });
        Object.assign(s, { round: r - 1, voting_open: false });
      } else fail('Неизвестное действие');
      return { moved, threshold: t };
    },
    admin_set_reached(p) {
      checkAdmin(p.p_pass);
      db.works.forEach((w) => { if (p.p_ids.includes(w.id)) w.reached = Math.min(Math.max(p.p_reached, 1), 3); });
    },
    admin_set_tie(p) {
      checkAdmin(p.p_pass);
      db.works.forEach((w) => { if (p.p_ids.includes(w.id)) { const i = p.p_order.indexOf(w.id); w.tie = i < 0 ? 0 : p.p_ids.length - i; } });
    },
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
    },
    admin_save_work(p) {
      checkAdmin(p.p_pass);
      if (!p.p_author?.trim()) fail('Укажите автора');
      if (!p.p_photo1) fail('Нужна хотя бы одна фотография');
      const ids = new Set(db.nominations.map((n) => n.id));
      const data = { author: p.p_author.trim(), age: p.p_age || '', contact: p.p_contact || '', title: p.p_title || '',
        age_group: (p.p_group || '').trim(), description: p.p_description || '', photo1: p.p_photo1, photo2: p.p_photo2 || null,
        nominations: (p.p_nominations || []).map(Number).filter((x) => ids.has(x)) };
      if (p.p_id == null) {
        const id = ++db.seq.work;
        db.works.push({ id, ...data, reached: 1, status: p.p_status || 'approved', created_at: new Date().toISOString() });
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
    admin_set_flag(p) {
      checkAdmin(p.p_pass);
      if (!['dq', 'incomplete'].includes(p.p_flag)) fail('Неизвестная отметка');
      db.works.forEach((w) => { if (p.p_ids.includes(w.id)) w[p.p_flag] = !!p.p_value; });
    },
    admin_delete_work(p) {
      checkAdmin(p.p_pass);
      db.works = db.works.filter((w) => w.id !== p.p_id);
      db.votes = db.votes.filter((v) => v.work_id !== p.p_id);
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
      db.votes = db.votes.filter((v) => v.juror_id !== p.p_id);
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

// Текущие дата (ГГГГ-ММ-ДД) и час по Москве.
export function moscowNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

// Сводка голосов: [{work_id, round, votes, avg, views, no, scores}]; scores — все оценки финала (без имён жюри)
export function aggregate(votes) {
  const m = new Map();
  for (const v of votes) {
    const k = v.work_id + ':' + v.round;
    const a = m.get(k) || { work_id: v.work_id, round: v.round, votes: 0, sum: 0, views: 0, no: 0, scores: [] };
    a.views++;
    if (v.value === 0) a.no++; // 1 тур: «не проходит»
    else if (v.value != null) { a.votes++; a.sum += v.value; if (v.round === 3) a.scores.push(v.value); }
    m.set(k, a);
  }
  return [...m.values()].map(({ sum, scores, ...a }) => ({ ...a, avg: a.votes ? Math.round((sum / a.votes) * 100) / 100 : null,
    ...(a.round === 3 ? { scores: scores.sort((x, y) => y - x) } : {}) }));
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


// Основное фото. Если в конкурсе победителям печатают снимок (cfg.photoSide), храним его крупнее,
// но в пределах того, что принимает сервер (1,9 МБ).
async function mainPhoto(file) {
  if (!cfg.photoSide) return resizeImage(file);
  let b;
  for (const [k, q] of [[1, 0.9], [1, 0.82], [0.85, 0.82], [0.7, 0.8], [0.55, 0.8]]) {
    b = await resizeImage(file, Math.round(cfg.photoSide * k), q);
    if (b.size <= 1_850_000) return b;
  }
  return resizeImage(file);
}

const impl = isDemo ? demoApi() : remoteApi();

export const api = {
  publicState: () => impl.rpc('public_state'),
  submitWork: (w) => impl.rpc('submit_work', {
    p_author: w.author, p_age: w.age, p_contact: w.contact, p_title: w.title, p_description: w.description,
    p_photo1: w.photo1, p_photo2: w.photo2, p_nominations: w.nominations, p_group: w.age_group || '' }),
  uploadPhoto: async (file) => impl.uploadPhoto(await mainPhoto(file), isDemo ? null : await resizeImage(file, 480, 0.75)),
  juryState: (token) => impl.rpc('jury_state', { p_token: token }),
  juryOthers: (token) => impl.rpc('jury_others', { p_token: token }),
  juryView: (token, workId) => impl.rpc('jury_view', { p_token: token, p_work: workId }),
  juryComment: (token, workId, text) => impl.rpc('jury_comment', { p_token: token, p_work: workId, p_text: text }),
  juryVote: (token, workId, value) => impl.rpc('jury_vote', { p_token: token, p_work: workId, p_value: value }),
  adminState: (pass) => impl.rpc('admin_state', { p_pass: pass }),
  adminSaveSettings: (pass, s) => impl.rpc('admin_save_settings', { p_pass: pass, p: s }),
  adminRound: (pass, action) => impl.rpc('admin_round', { p_pass: pass, p_action: action }),
  adminSetReached: (pass, ids, reached) => impl.rpc('admin_set_reached', { p_pass: pass, p_ids: ids, p_reached: reached }),
  adminSetTie: (pass, ids, order) => impl.rpc('admin_set_tie', { p_pass: pass, p_ids: ids, p_order: order }),
  adminChangePassword: (pass, np) => impl.rpc('admin_change_password', { p_pass: pass, p_new: np }),
  adminSaveNomination: (pass, n) => impl.rpc('admin_save_nomination', {
    p_pass: pass, p_id: n.id ?? null, p_title: n.title, p_description: n.description || '', p_sort: n.sort ?? 0 }),
  adminDeleteNomination: (pass, id) => impl.rpc('admin_delete_nomination', { p_pass: pass, p_id: id }),
  adminSaveWork: (pass, w) => impl.rpc('admin_save_work', {
    p_pass: pass, p_id: w.id ?? null, p_author: w.author, p_age: w.age || '', p_contact: w.contact || '',
    p_title: w.title || '', p_description: w.description || '', p_photo1: w.photo1, p_photo2: w.photo2 || null,
    p_status: w.status || null, p_nominations: w.nominations || [], p_group: w.age_group || '' }),
  adminSetStatus: (pass, ids, status) => impl.rpc('admin_set_status', { p_pass: pass, p_ids: ids, p_status: status }),
  adminSetFlag: (pass, ids, flag, value) => impl.rpc('admin_set_flag', { p_pass: pass, p_ids: ids, p_flag: flag, p_value: value }),
  adminDeleteWork: (pass, id) => impl.rpc('admin_delete_work', { p_pass: pass, p_id: id }),
  adminAddJuror: (pass, name) => impl.rpc('admin_add_juror', { p_pass: pass, p_name: name }),
  adminDeleteJuror: (pass, id) => impl.rpc('admin_delete_juror', { p_pass: pass, p_id: id }),
  resetDemo: () => impl.reset && impl.reset(),
};
