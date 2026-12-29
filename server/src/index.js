// Сервер конкурса на Cloudflare: повторяет функции из supabase/schema.sql.
// Все данные держит один Durable Object: в памяти для чтения, каждое изменение сразу пишется в его SQLite.
// Фотографии, перенесённые из старой базы, лежат в public/p и раздаются как статические файлы;
// новые фотографии хранятся в SQLite и отдаются по адресу /p/….
import { DurableObject } from 'cloudflare:workers';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, x-admin-pass',
  'Access-Control-Max-Age': '86400',
};
// Конкурсы: у каждого своя база. «Связь времён» — без приставки, остальные — «/имя/…» в адресе.
const CONTESTS = ['kostum'];
function split(pathname) {
  const c = CONTESTS.find((x) => pathname.startsWith(`/${x}/`));
  return c ? { contest: c, prefix: '/' + c, path: pathname.slice(c.length + 1) } : { contest: 'main', prefix: '', path: pathname };
}
const MAX_PHOTO = 1_900_000; // строка в SQLite — не больше 2 МБ

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    const { contest, path } = split(url.pathname);
    const db = env.CONTEST.get(env.CONTEST.idFromName(contest));
    if (req.method === 'GET' && path.startsWith('/p/')) {
      const hit = await caches.default.match(req);
      if (hit) return hit;
      const r = await db.fetch(req);
      if (r.ok) ctx.waitUntil(caches.default.put(req, r.clone()));
      return r;
    }
    return db.fetch(req);
  },
};

const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function hashPass(pass, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256));
}
const same = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < Math.min(a.length, b.length); i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Err extends Error {}
const fail = (m) => { throw new Err(m); };
const str = (v, n) => { const s = String(v ?? ''); return n ? s.slice(0, n) : s; };
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const ids = (a) => new Set((a || []).map(Number));

function moscow() {
  const t = new Date(Date.now() + 3 * 3600e3).toISOString();
  return { date: t.slice(0, 10), hour: Number(t.slice(11, 13)) };
}

export class Contest extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec('create table if not exists kv (k text primary key, v text not null)');
    this.sql.exec('create table if not exists photos (path text primary key, type text not null, data blob not null)');
    this.load();
  }

  load() {
    this.settings = null; this.secret = null; this.seq = { work: 0, nom: 0, juror: 0 };
    this.noms = []; this.jurors = [];
    this.works = new Map();
    this.votes = new Map(); // 'жюри:тур' → { работа: { value, comment, at } }
    for (const { k, v } of this.sql.exec('select k, v from kv')) {
      const d = JSON.parse(v);
      if (k === 'settings') this.settings = d;
      else if (k === 'secret') this.secret = d;
      else if (k === 'seq') this.seq = d;
      else if (k === 'noms') this.noms = d;
      else if (k === 'jurors') this.jurors = d;
      else if (k.startsWith('w:')) this.works.set(d.id, d);
      else if (k.startsWith('v:')) this.votes.set(k.slice(2), d);
    }
    // «Рождественский костюм», 26.12.2026: возраст до 18 лет и третья группа. Выполняется один раз.
    if (this.settings?.age_groups === 'До 7 лет\nОт 7 до 15 лет' && ![...this.sql.exec("select 1 from kv where k = 'mig:groups18'")].length) {
      this.put('mig:groups18', true);
      this.saveSettings({ age_groups: 'До 7 лет\n7–14 лет\n15–17 лет',
        intro: this.settings.intro === 'Для детей от 0 до 15 лет' ? 'Для детей и подростков до 18 лет' : this.settings.intro });
    }
    // 29.12.2026: возраст не ограничен, добавлена группа взрослых. Выполняется один раз.
    if (this.settings?.age_groups === 'До 7 лет\n7–14 лет\n15–17 лет' && ![...this.sql.exec("select 1 from kv where k = 'mig:adults'")].length) {
      this.put('mig:adults', true);
      this.saveSettings({ age_groups: this.settings.age_groups + '\n18 лет и старше',
        intro: this.settings.intro === 'Для детей и подростков до 18 лет' ? 'Для детей и взрослых, возраст не ограничен' : this.settings.intro });
    }
    // 29.12.2026: приём работ открыт по решению организатора, сам закроется после 13 января (00:00 14.01 по Москве). Один раз.
    if (this.settings?.age_groups === 'До 7 лет\n7–14 лет\n15–17 лет\n18 лет и старше' && ![...this.sql.exec("select 1 from kv where k = 'mig:open2912'")].length) {
      this.put('mig:open2912', true);
      this.saveSettings({ submissions_open: true, submit_until: '2027-01-13T21:00:00.000Z' });
    }
  }
  put(k, d) { this.sql.exec('insert into kv (k, v) values (?, ?) on conflict (k) do update set v = excluded.v', k, JSON.stringify(d)); }
  del(k) { this.sql.exec('delete from kv where k = ?', k); }
  saveWork(w) { this.works.set(w.id, w); this.put('w:' + w.id, w); }
  bucket(j, r) { const k = j + ':' + r; if (!this.votes.has(k)) this.votes.set(k, {}); return this.votes.get(k); }
  saveBucket(j, r) { this.put(`v:${j}:${r}`, this.bucket(j, r)); }

  // ---------- запросы
  async fetch(req) {
    const url = new URL(req.url);
    const { prefix, path } = split(url.pathname);
    this.origin = url.origin + prefix; // адрес этого конкурса
    const json = (d, status = 200) => new Response(JSON.stringify(d ?? null), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
    try {
      if (path.startsWith('/rpc/') && req.method === 'POST') {
        const fn = path.slice(5);
        if (!Object.hasOwn(RPC, fn)) return json({ message: 'Неизвестная функция' }, 404);
        if (!this.settings) fail('Сайт переезжает на новый сервер. Зайдите немного позже.');
        const p = await req.json();
        if (fn.startsWith('admin_')) await this.checkAdmin(p.p_pass);
        if (fn === 'admin_change_password') { await this.setPass(p.p_new); return json(null); }
        // изменения одного запроса сохраняются все вместе или не сохраняются совсем
        try { return json(this.ctx.storage.transactionSync(() => RPC[fn].call(this, p))); }
        catch (e) { this.load(); throw e; }
      }
      if (path === '/photo' && req.method === 'POST') return json(await this.upload(req));
      if (path.startsWith('/p/') && req.method === 'GET') {
        const row = [...this.sql.exec('select type, data from photos where path = ?', path.slice(3))][0];
        if (!row) return new Response('Нет такой фотографии', { status: 404, headers: CORS });
        return new Response(row.data, { headers: { ...CORS, 'Content-Type': row.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=31536000, immutable' } });
      }
      if (path === '/import' && req.method === 'POST') return json(await this.importAll(req));
      if (path === '/setup') return await this.setup(req, url);
      if (path === '/') return new Response('Сервер фотоконкурса работает.', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      return json({ message: 'Не найдено' }, 404);
    } catch (e) {
      if (!(e instanceof Err)) console.error(e.stack || e);
      return json({ message: e instanceof Err ? e.message : 'Ошибка сервера' }, e instanceof Err ? 400 : 500);
    }
  }

  async passOk(pass) { return !!this.secret && same(await hashPass(str(pass), this.secret.salt), this.secret.hash); }
  async checkAdmin(pass) {
    if (await this.passOk(pass)) return;
    await sleep(1000);
    fail('Неверный пароль администратора');
  }
  async setPass(pass) {
    if (str(pass).length < 6) fail('Пароль должен быть не короче 6 символов');
    const salt = crypto.randomUUID();
    this.secret = { salt, hash: await hashPass(str(pass), salt) };
    this.put('secret', this.secret);
  }
  setupKey(given) { return !!this.env.SETUP_KEY && this.env.SETUP_KEY.length >= 20 && same(str(given), this.env.SETUP_KEY); }

  // Перенос данных: один раз, пока база пустая.
  async importAll(req) {
    if (!this.setupKey(req.headers.get('x-setup-key'))) fail('Нет доступа');
    if (this.settings) fail('Данные уже перенесены');
    const d = await req.json();
    this.ctx.storage.transactionSync(() => {
      const max = (a) => a.reduce((m, x) => Math.max(m, x.id), 0);
      this.put('noms', d.nominations); this.put('jurors', d.jurors);
      this.put('seq', { work: max(d.works), nom: max(d.nominations), juror: max(d.jurors) });
      for (const w of d.works) this.put('w:' + w.id, w);
      const b = {};
      for (const v of d.votes) (b[`v:${v.juror_id}:${v.round}`] ??= {})[v.work_id] = { value: v.value, comment: v.comment || '' };
      for (const k in b) this.put(k, b[k]);
      this.put('settings', d.settings);
    });
    this.load();
    return { works: this.works.size, jurors: this.jurors.length, votes: d.votes.length };
  }

  // Первый пароль администратора: страница по одноразовой ссылке, владелец вводит пароль сам.
  async setup(req, url) {
    const page = (body, status = 200) => new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Пароль для «Управления»</title><style>body{font:18px/1.5 system-ui;max-width:420px;margin:40px auto;padding:0 16px}input,button{font:inherit;width:100%;box-sizing:border-box;padding:10px;margin:6px 0 14px}</style>${body}</html>`,
      { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' } });
    if (!this.setupKey(url.searchParams.get('key'))) return page('<p>Ссылка недействительна.</p>', 403);
    if (this.secret) return page('<h1>Готово</h1><p>Пароль уже задан. Поменять его можно на сайте: «Управление» → «Настройки».</p>');
    const form = (msg) => `<h1>Пароль для «Управления»</h1>${msg ? `<p style="color:#b00">${msg}</p>` : ''}<form method="post"><label>Пароль, не короче 6 символов<input type="password" name="a" minlength="6" required autocomplete="new-password"></label><label>Ещё раз<input type="password" name="b" minlength="6" required autocomplete="new-password"></label><button>Сохранить</button></form>`;
    if (req.method !== 'POST') return page(form(''));
    const f = await req.formData();
    if (f.get('a') !== f.get('b')) return page(form('Пароли не совпали'));
    if (str(f.get('a')).length < 6) return page(form('Слишком короткий пароль'));
    await this.setPass(f.get('a'));
    return page('<h1>Готово</h1><p>Пароль сохранён. Эту страницу можно закрыть.</p>');
  }

  async upload(req) {
    const data = await req.arrayBuffer(); // сначала дочитываем запрос, иначе при отказе связь обрывается
    const pass = req.headers.get('x-admin-pass');
    if (!this.settings || !(this.subOpen() || (pass && await this.passOk(decodeURIComponent(pass))))) fail('Приём работ закрыт');
    const u = new URL(req.url).searchParams;
    const path = str(u.get('path'));
    if (!/^\d{4}-\d\d-\d\d\/[0-9a-f-]{36}(-f|-t)?\.jpg$/.test(path)) fail('Неверное имя файла');
    if (!data.byteLength || data.byteLength > MAX_PHOTO) fail('Фотография слишком большая');
    const m = new Uint8Array(data, 0, 3);
    if (m[0] !== 0xff || m[1] !== 0xd8 || m[2] !== 0xff) fail('Нужна фотография в формате JPG');
    this.sql.exec('insert into photos (path, type, data) values (?, ?, ?) on conflict do nothing', path, 'image/jpeg', data);
    return { url: `${this.origin}/p/${path}` };
  }

  // ---------- внутренние правила
  subOpen() { const s = this.settings; return s.submissions_open && !(s.submit_until && Date.now() >= new Date(s.submit_until).getTime()); }
  juror(token) { return this.jurors.find((j) => j.token === token) || fail('Ссылка члена жюри недействительна. Обратитесь к организатору.'); }
  voteBlock() {
    const s = this.settings;
    if (s.round < 1) return 'Голосование ещё не началось';
    if (s.round > 3) return 'Голосование завершено';
    if (!s.voting_open) return `Голосование ${s.round} тура сейчас закрыто`;
    if (s.time_limit) {
      const t = moscow();
      if (s.round_date && t.date !== s.round_date) return `${s.round} тур проходит ${s.round_date.split('-').reverse().join('.')} с ${s.vote_from}:00 до ${s.vote_to}:00 по Москве`;
      if (t.hour < s.vote_from || t.hour >= s.vote_to) return `Голосование идёт с ${s.vote_from}:00 до ${s.vote_to}:00 по Москве`;
    }
    return null;
  }
  inRound(w) { return w && w.status === 'approved' && !w.dq && w.reached >= this.settings.round; }
  roundDone() {
    const r = this.settings.round;
    if (r < 1 || r > 3 || !this.jurors.length) return false;
    const ws = [...this.works.values()].filter((w) => this.inRound(w));
    return ws.length > 0 && this.jurors.every((j) => { const b = this.votes.get(j.id + ':' + r) || {}; return ws.every((w) => b[w.id]?.value != null); });
  }
  threshold(r) { const v = r === 1 ? this.settings.pass1 : this.settings.pass2; return v > 0 ? v : Math.floor(this.jurors.length / 2) + 1; }
  saveSettings(patch) { this.settings = { ...this.settings, ...patch }; this.put('settings', this.settings); }
  nomsJson() { return [...this.noms].sort((a, b) => a.sort - b.sort || a.id - b.id); }
  // перенесённые фото записаны как «/p/…», наружу отдаём полный адрес
  full(u) { return u && u.startsWith('/p/') ? this.origin + u : u || null; }
  rel(u) { u = str(u, 1000); return u.startsWith(this.origin + '/p/') ? u.slice(this.origin.length) : u; }
  worksJson(all, contacts, hideAuthor, min) {
    return [...this.works.values()].filter((w) => (all || w.status === 'approved') && w.reached >= min).sort((a, b) => a.id - b.id)
      .map((w) => ({ id: w.id, author: hideAuthor ? null : w.author, age: w.age, age_group: w.age_group, reached: w.reached, dq: w.dq,
        incomplete: contacts ? w.incomplete : null, contact: contacts ? w.contact : null, title: w.title, description: w.description,
        photo1: this.full(w.photo1), photo2: this.full(w.photo2), status: w.status, tie: w.tie || 0, created_at: w.created_at,
        nominations: [...w.nominations].sort((a, b) => a - b) }));
  }
  *eachVote() {
    for (const [k, b] of this.votes) { const [j, r] = k.split(':').map(Number); for (const w in b) yield { juror_id: j, work_id: Number(w), round: r, value: b[w].value ?? null, comment: b[w].comment || '' }; }
  }
  statsJson() {
    const m = new Map();
    for (const v of this.eachVote()) {
      if (this.works.get(v.work_id)?.status !== 'approved') continue;
      const k = v.work_id + ':' + v.round;
      if (!m.has(k)) m.set(k, { work_id: v.work_id, round: v.round, votes: 0, avg: null, views: 0, no: 0, scores: [] });
      const a = m.get(k);
      a.views++;
      if (v.value === 0) a.no++; else if (v.value != null) { a.votes++; a.scores.push(v.value); }
    }
    return [...m.values()].map((a) => ({ ...a, avg: a.votes ? Math.round((a.scores.reduce((s, x) => s + x, 0) / a.votes) * 100) / 100 : null,
      scores: a.round === 3 ? a.scores.sort((x, y) => y - x) : null }));
  }
  voteCheck(p) {
    const j = this.juror(p.p_token);
    const b = this.voteBlock(); if (b) fail(b);
    const r = this.settings.round;
    if (!this.inRound(this.works.get(Number(p.p_work)))) fail(`Работа не участвует в ${r} туре`);
    return { j, r, w: Number(p.p_work) };
  }
  setVote(j, r, w, patch) { const b = this.bucket(j, r); b[w] = { value: null, comment: '', ...b[w], ...patch, at: new Date().toISOString() }; this.saveBucket(j, r); }
  cleanNoms(a) { const have = new Set(this.noms.map((n) => n.id)); return [...ids(a)].filter((x) => have.has(x)); }
  nextId(k) { this.seq[k]++; this.put('seq', this.seq); return this.seq[k]; }
}

const RPC = {
  public_state() {
    const s = this.settings, open = s.results_public || s.live_public;
    const works = open || s.gallery_open ? this.worksJson(false, false, false, 1) : [];
    return { settings: s, vote_block: this.voteBlock(), jurors_count: this.jurors.length, nominations: this.nomsJson(),
      // пока «Ход голосования» и «Итоги» закрыты, посетители не видят, кто проходит дальше
      works: open ? works : works.map(({ reached, dq, tie, ...w }) => w), stats: open ? this.statsJson() : null };
  },
  submit_work(p) {
    const s = this.settings;
    if (!this.subOpen()) fail('Приём работ закрыт');
    if (!str(p.p_author).trim()) fail('Укажите автора');
    if (!p.p_photo1) fail('Нужна хотя бы одна фотография');
    const g = str(p.p_group).trim();
    if (s.age_groups.trim() && !s.age_groups.split('\n').some((x) => x.trim() === g)) fail('Выберите возрастную группу');
    const id = this.nextId('work');
    this.saveWork({ id, author: str(p.p_author).trim().slice(0, 200), age: str(p.p_age, 50), age_group: g.slice(0, 100), reached: 1, dq: false, incomplete: false,
      contact: str(p.p_contact, 1000), title: str(p.p_title, 300), description: str(p.p_description, 5000), photo1: this.rel(p.p_photo1), photo2: this.rel(p.p_photo2) || null,
      status: 'pending', created_at: new Date().toISOString(), nominations: this.cleanNoms(p.p_nominations) });
    return id;
  },
  jury_state(p) {
    const j = this.juror(p.p_token), s = this.settings, votes = [];
    for (const r of [1, 2, 3]) { const b = this.votes.get(j.id + ':' + r) || {}; for (const w in b) votes.push({ work_id: Number(w), round: r, value: b[w].value ?? null, comment: b[w].comment || '' }); }
    return { juror: { id: j.id, name: j.name }, settings: s, vote_block: this.voteBlock(), nominations: this.nomsJson(),
      works: this.worksJson(false, false, s.blind_judging, clamp(s.round, 1, 3)), votes };
  },
  jury_others(p) {
    const j = this.juror(p.p_token), s = this.settings;
    if (!s.jury_see_others) return { jurors: [], votes: [] };
    const list = this.jurors.filter((x) => x.id !== j.id).sort((a, b) => a.id - b.id), r = clamp(s.round, 1, 3), votes = [];
    for (const x of list) { const b = this.votes.get(x.id + ':' + r) || {}; for (const w in b) votes.push({ juror_id: x.id, work_id: Number(w), value: b[w].value ?? null, comment: b[w].comment || '' }); }
    return { jurors: list.map((x) => ({ id: x.id, name: x.name })), votes };
  },
  jury_view(p) {
    const j = this.juror(p.p_token), r = this.settings.round, w = Number(p.p_work);
    if (this.voteBlock() || !this.inRound(this.works.get(w)) || this.bucket(j.id, r)[w]) return null;
    this.setVote(j.id, r, w, {});
    return null;
  },
  jury_vote(p) {
    const { j, r, w } = this.voteCheck(p), v = p.p_value ?? null, max = this.settings.max_score;
    if (v !== null) {
      if (r <= 2 && v !== 0 && v !== 1) fail('Выберите «проходит» или «не проходит»');
      if (r === 3 && !(Number.isInteger(v) && v >= 1 && v <= max)) fail(`Оценка должна быть от 1 до ${max}`);
    }
    this.setVote(j.id, r, w, { value: v });
    if (this.settings.voting_open && this.roundDone()) this.saveSettings({ voting_open: false }); // проголосовали все
    return null;
  },
  jury_comment(p) {
    const { j, r, w } = this.voteCheck(p);
    this.setVote(j.id, r, w, { comment: str(p.p_text, 2000) });
    return null;
  },

  admin_state() {
    return { settings: this.settings, vote_block: this.voteBlock(), round_done: this.roundDone(), thresholds: { 1: this.threshold(1), 2: this.threshold(2) },
      nominations: this.nomsJson(), works: this.worksJson(true, true, false, 0), jurors: [...this.jurors].sort((a, b) => a.id - b.id), votes: [...this.eachVote()] };
  },
  admin_save_settings({ p }) {
    const s = { ...this.settings }, has = (k) => p[k] !== undefined && p[k] !== null;
    for (const k of ['title', 'intro']) if (has(k)) s[k] = str(p[k]);
    for (const k of ['submissions_open', 'voting_open', 'gallery_open', 'results_public', 'live_public', 'jury_see_others', 'blind_judging', 'time_limit']) if (has(k)) s[k] = p[k] === true || p[k] === 'true';
    const int = (k, a, b) => { if (has(k)) { const n = Math.trunc(Number(p[k])); if (!Number.isFinite(n)) fail('Нужно число'); s[k] = clamp(n, a, b); } };
    int('max_score', 3, 100); int('vote_from', 0, 23); int('vote_to', 1, 24); int('pass1', 0, 1000); int('pass2', 0, 1000);
    if ('round_date' in p) s.round_date = p.round_date || null;
    if ('submit_until' in p) {
      if (p.submit_until && isNaN(new Date(p.submit_until))) fail('Неверная дата');
      s.submit_until = p.submit_until ? new Date(p.submit_until).toISOString() : null;
    }
    if ('age_groups' in p) s.age_groups = str(p.age_groups).split('\n').map((g) => g.trim()).filter(Boolean).join('\n');
    this.saveSettings(s);
    return null;
  },
  admin_round(p) {
    const r = this.settings.round;
    let moved = 0, t = null;
    if (p.p_action === 'start') {
      if (r > 3) fail('Конкурс уже завершён');
      this.saveSettings({ round: Math.max(r, 1), voting_open: true });
    } else if (p.p_action === 'pause') this.saveSettings({ voting_open: false });
    else if (p.p_action === 'close') {
      if (r < 1 || r > 3) fail('Сейчас нет идущего тура');
      if (r < 3) {
        t = this.threshold(r);
        for (const w of this.works.values()) {
          if (w.status !== 'approved' || w.dq || w.reached !== r) continue;
          const yes = this.jurors.filter((j) => this.votes.get(j.id + ':' + r)?.[w.id]?.value === 1).length;
          if (yes >= t) { this.saveWork({ ...w, reached: r + 1 }); moved++; }
        }
      }
      this.saveSettings({ round: r + 1, voting_open: false, round_date: null });
    } else if (p.p_action === 'back') {
      if (r < 1) fail('Голосование ещё не начиналось');
      if (r === 2 || r === 3) for (const w of this.works.values()) if (w.reached >= r) { this.saveWork({ ...w, reached: r - 1 }); moved++; }
      this.saveSettings({ round: r - 1, voting_open: false });
    } else fail('Неизвестное действие');
    return { moved, threshold: t };
  },
  admin_set_reached(p) { patchWorks(this, p.p_ids, { reached: clamp(Math.trunc(Number(p.p_reached)) || 1, 1, 3) }); return null; },
  // Равные баллы: p_ids — все работы с равенством, p_order — выбранные председателем, по порядку. Пустой p_order снимает выбор.
  admin_set_tie(p) {
    const all = [...ids(p.p_ids)], order = [...ids(p.p_order)];
    if (all.length < 2 || all.some((id) => !this.works.has(id)) || order.some((id) => !all.includes(id))) fail('Обновите страницу и попробуйте ещё раз');
    for (const id of all) { const i = order.indexOf(id); this.saveWork({ ...this.works.get(id), tie: i < 0 ? 0 : all.length - i }); }
    return null;
  },
  admin_change_password() { return null; }, // обрабатывается отдельно, см. fetch
  admin_save_nomination(p) {
    const title = str(p.p_title).trim();
    if (!title) fail('Укажите название номинации');
    const old = p.p_id == null ? null : this.noms.find((n) => n.id === Number(p.p_id));
    if (p.p_id != null && !old) return null;
    const n = { id: old ? old.id : this.nextId('nom'), title, description: str(p.p_description), sort: Number(p.p_sort ?? old?.sort ?? 0) || 0 };
    this.noms = [...this.noms.filter((x) => x.id !== n.id), n];
    this.put('noms', this.noms);
    return n.id;
  },
  admin_delete_nomination(p) {
    const id = Number(p.p_id);
    this.noms = this.noms.filter((n) => n.id !== id); this.put('noms', this.noms);
    for (const w of this.works.values()) if (w.nominations.includes(id)) this.saveWork({ ...w, nominations: w.nominations.filter((x) => x !== id) });
    return null;
  },
  admin_save_work(p) {
    if (!str(p.p_author).trim()) fail('Укажите автора');
    if (!p.p_photo1) fail('Нужна хотя бы одна фотография');
    const old = p.p_id == null ? null : this.works.get(Number(p.p_id)) || fail('Работа не найдена');
    if (p.p_status != null) okStatus(p.p_status);
    const id = old ? old.id : this.nextId('work');
    this.saveWork({ ...(old || { reached: 1, dq: false, incomplete: false, created_at: new Date().toISOString() }), id,
      author: str(p.p_author).trim(), age: str(p.p_age), age_group: str(p.p_group).trim(), title: str(p.p_title), description: str(p.p_description), contact: str(p.p_contact),
      photo1: this.rel(p.p_photo1), photo2: this.rel(p.p_photo2) || null, status: p.p_status ?? old?.status ?? 'approved', nominations: this.cleanNoms(p.p_nominations) });
    return id;
  },
  admin_set_status(p) { okStatus(p.p_status); patchWorks(this, p.p_ids, { status: p.p_status }); return null; },
  admin_set_flag(p) {
    if (p.p_flag !== 'dq' && p.p_flag !== 'incomplete') fail('Неизвестная отметка');
    patchWorks(this, p.p_ids, { [p.p_flag]: !!p.p_value });
    return null;
  },
  admin_delete_work(p) {
    const id = Number(p.p_id);
    this.works.delete(id); this.del('w:' + id);
    for (const [k, b] of this.votes) if (b[id]) { delete b[id]; this.put('v:' + k, b); }
    return null;
  },
  admin_add_juror(p) {
    const name = str(p.p_name).trim();
    if (!name) fail('Укажите имя');
    const j = { id: this.nextId('juror'), name, token: crypto.randomUUID(), created_at: new Date().toISOString() };
    this.jurors = [...this.jurors, j]; this.put('jurors', this.jurors);
    return j;
  },
  admin_delete_juror(p) {
    const id = Number(p.p_id);
    this.jurors = this.jurors.filter((j) => j.id !== id); this.put('jurors', this.jurors);
    for (const r of [1, 2, 3]) { this.votes.delete(id + ':' + r); this.del(`v:${id}:${r}`); }
    return null;
  },
};
const okStatus = (s) => { if (!['pending', 'approved', 'rejected'].includes(s)) fail('Неизвестный статус'); };
function patchWorks(db, list, patch) { for (const id of ids(list)) { const w = db.works.get(id); if (w) db.saveWork({ ...w, ...patch }); } }
