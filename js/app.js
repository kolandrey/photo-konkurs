import { api, isDemo, aggregate, storeKey } from './api.js?v=20261229c';

// ============================================================ утилиты
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app');
// Уменьшенная копия фото (есть только у загруженных с 20.12 — «…-f.jpg» → «…-t.jpg»); у старых — само фото.
const th = (u) => (u && /-f\.jpg$/.test(u) ? u.replace(/-f\.jpg$/, '-t.jpg') : u);
const tsrc = (u) => `src="${esc(th(u))}" data-full="${esc(u)}"`;
// если уменьшенной копии нет — показываем полное фото
document.addEventListener('error', (e) => {
  const t = e.target;
  if (t.tagName === 'IMG' && t.dataset.full && t.getAttribute('src') !== t.dataset.full) t.src = t.dataset.full;
}, true);
// настройки этого конкурса (js/config.js или страница конкурса, например kostum/index.html)
const CFG = window.CONTEST_CONFIG || {};
const KIDS = !!CFG.kids; // конкурс костюма: фотография одна, за ребёнка заявку подаёт родитель
const ageText = (v) => { const n = parseInt(v, 10), d = n % 10, h = n % 100; // «5» → «5 лет»
  return !(n >= 0) ? '' : n === 0 ? 'до 1 года' : `${n} ${h > 10 && h < 15 ? 'лет' : d === 1 ? 'год' : d > 1 && d < 5 ? 'года' : 'лет'}`; };
// возрастная группа по возрасту: groupByAge = [[меньше скольких лет, 'группа'], …]
const groupByAge = (age) => CFG.groupByAge?.find(([lim]) => (/^до 1 /.test(age) ? 0 : parseInt(age, 10) || 0) < lim)?.[1];
const IMG = (CFG.assets || '') + 'img/';
const mem = {};
const ss = { // sessionStorage, который не падает в «песочницах»
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return mem[k] ?? null; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { mem[k] = String(v); } },
  del: (k) => { try { sessionStorage.removeItem(k); } catch { delete mem[k]; } },
};
const STATUS = { pending: 'Не просмотрена', approved: 'Принята', rejected: 'Отклонена' };
const baseUrl = () => location.origin + location.pathname;
const juryLink = (token) => `${baseUrl()}#/jury/${token}`;

function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.classList.add('hide'), type === 'err' ? 5000 : 2500);
  setTimeout(() => el.remove(), type === 'err' ? 5600 : 3100);
}
const showErr = (e) => { console.error(e); toast(e.message || String(e), 'err'); };

function modal(html, { wide = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-bg';
  wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}"><button class="modal-x" aria-label="Закрыть">✕</button>${html}</div>`;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('.modal-x')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(wrap);
  return { el: wrap.firstElementChild, close };
}

function lightbox(src) {
  const wrap = document.createElement('div');
  wrap.className = 'lightbox';
  wrap.innerHTML = `<img src="${esc(src)}" alt="">`;
  wrap.onclick = () => wrap.remove();
  document.body.append(wrap);
}
document.addEventListener('click', (e) => {
  const img = e.target.closest('[data-zoom]');
  if (img) { e.preventDefault(); lightbox(img.dataset.zoom); }
});

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Ссылка скопирована'); }
  catch { prompt('Скопируйте ссылку:', text); }
}

function downloadCsv(name, rows) {
  const csv = '﻿' + rows.map((r) => r.map((c) => {
    const s = String(c ?? '');
    return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const delim = [';', '\t', ','].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

// ============================================================ туры, категории, места
const groupsOf = (s) => (s.age_groups || '').split('\n').map((g) => g.trim()).filter(Boolean);
// срок приёма работ: после submit_until приём закрывается сам (время — по Москве)
const MSK = 3 * 3600e3;
const subUntil = (s) => (s.submit_until ? new Date(s.submit_until) : null);
const subOpen = (s) => !!s.submissions_open && !(subUntil(s) && Date.now() >= subUntil(s).getTime());
const mskLocal = (d) => new Date(d.getTime() + MSK).toISOString().slice(0, 16); // для поля «дата и время»
const untilText = (s) => {
  const d = subUntil(s); if (!d) return '';
  const m = new Date(d.getTime() + MSK);
  const day = (x) => x.toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long' });
  if (m.getUTCHours() === 0 && m.getUTCMinutes() === 0) return `Работы принимаются до конца дня ${day(new Date(m.getTime() - 1))} (до 00:00 по Москве).`;
  return `Работы принимаются до ${day(m)}, ${m.toISOString().slice(11, 16)} по Москве.`;
};
const curRound = (s) => Math.min(Math.max(s.round, 1), 3);
const roundTitle = (r) => r <= 0 ? 'Голосование ещё не началось' : r >= 4 ? 'Голосование завершено'
  : r === 3 ? 'Идёт финал (3 тур)' : `Идёт ${r} тур`;
const roundShort = (r) => (r === 3 ? 'финал' : r + ' тур');
const thresholdOf = (s, jurors, r) => { const v = r === 1 ? s.pass1 : s.pass2; return v > 0 ? v : Math.floor(jurors / 2) + 1; };

// Возрастные группы: [{key, title, works}]
function ageGroups(groups, works) {
  const known = (w) => groups.includes(w.age_group || '');
  const out = groups.map((g) => ({ key: g, title: g, works: works.filter((w) => w.age_group === g) }));
  const rest = works.filter((w) => !known(w));
  if (rest.length) out.push({ key: '*', title: groups.length ? 'Без возрастной группы' : 'Все работы', works: rest });
  return out.filter((c) => c.works.length);
}
// Категории, в которых раздаются места = возрастная группа + номинация (Школьники 7–12 · Храмы): [{key, title, works}]
function categories(noms, groups, works) {
  const nomOf = (w) => noms.find((n) => w.nominations.includes(n.id))?.id ?? 0;
  return ageGroups(groups, works).flatMap((g) => [...noms, { id: 0, title: 'без номинации' }]
    .map((n) => ({ key: g.key + '|' + n.id, title: noms.length ? `${g.title} · ${n.title}` : g.title, works: g.works.filter((w) => nomOf(w) === n.id) }))
    .filter((c) => c.works.length));
}
const nomTitles = (w, noms) => noms.filter((n) => w.nominations.includes(n.id)).map((n) => n.title).join(', ');

const statMap = (stats) => new Map((stats || []).map((x) => [x.work_id + ':' + x.round, x]));
const statOf = (m, w, r) => m.get(w.id + ':' + r) || { votes: 0, avg: null, views: 0, no: 0 };
// отметка в 1–2 туре: ✔ «проходит» / ✖ «не проходит»; 👁 — только открыл
const markText = (v, r) => (v.value === 1 ? '✔' : v.value === 0 ? '✖' : '👁');

// Положение работы при текущем туре R
function stage(w, R) {
  if (w.dq) return { in: false, dq: true, text: 'Д — дисквалифицирована' };
  if (R <= 0) return null;
  if (R >= 4) return w.reached >= 3 ? { in: true, text: 'Финалист' } : { in: false, text: `Выбыла в ${w.reached} туре` };
  if (w.reached >= R) return { in: true, text: R === 3 ? 'В финале' : `В ${R} туре` };
  return { in: false, text: `Выбыла в ${w.reached} туре` };
}
const stageHtml = (w, R) => { const g = stage(w, R); return g ? `<span class="stage ${g.in ? '' : 'out'} ${g.dq ? 'dq' : ''}">${g.text}</span>` : ''; };

// ---- Итоги финала
// Призовые места: 1, 2, 3 — по одному в категории; место дают при итоге не ниже MIN_PRIZE баллов.
const MIN_PRIZE = 6;
const r2 = (v) => Math.round(v * 100) / 100;
const authorKey = (a) => (a || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
// Итог работы: среднее без одной самой высокой и одной самой низкой оценки (если оценок 3 и больше).
function finalScore(x, max) {
  const sc = (x.scores || []).slice().sort((a, b) => b - a);
  if (!sc.length) return { score: x.avg ?? null, full: x.avg ?? null, n10: 0, n9: 0 }; // старая сводка без оценок
  const t = sc.length >= 3 ? sc.slice(1, -1) : sc;
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  return { score: r2(sum(t) / t.length), full: r2(sum(sc) / sc.length),
    n10: sc.filter((v) => v === max).length, n9: sc.filter((v) => v === max - 1).length };
}
// Порядок в финале: итог → среднее по всем оценкам → больше высших баллов («10»), потом «9».
const finalCmp = (a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.full ?? -1) - (a.full ?? -1) || b.n10 - a.n10 || b.n9 - a.n9;
// Места в финале внутри категории: [{w, avg, votes, score, full, rank, place, note, chair}]
// place — призовое место (1–3) или null. Одному автору — не больше одного места в категории:
// его следующая работа места не получает, оно переходит дальше. При полном равенстве решает председатель: он выбирает
// работу в «Итогах» (w.tie). tied — все работы с таким же результатом, chair — выбор ещё не сделан.
function finalPlaces(list, sm, max = 10) {
  const rows = list.filter((w) => w.reached >= 3 && !w.dq).map((w) => { const x = statOf(sm, w, 3); return { w, ...x, ...finalScore(x, max) }; });
  rows.sort((a, b) => finalCmp(a, b) || (b.w.tie || 0) - (a.w.tie || 0) || a.w.id - b.w.id);
  const seen = new Set();
  let next = 1;
  rows.forEach((r, i) => {
    r.rank = r.score == null ? null : i + 1;
    r.place = null;
    if (r.score == null || next > 3) return;
    const k = authorKey(r.w.author);
    if (k && seen.has(k)) { r.note = 'у автора уже есть место'; return; }
    if (r.score < MIN_PRIZE) { r.note = `итог ниже ${MIN_PRIZE}`; return; }
    r.place = next++; seen.add(k);
  });
  // полное равенство, которое касается призового места
  rows.forEach((r, i) => {
    if (r.score == null) return;
    const grp = rows.filter((x) => x.score != null && !finalCmp(x, r));
    if (grp.length < 2 || !grp.some((x) => x.place)) return;
    r.tied = grp;
    r.chair = grp.some((x) => x !== r && (x.w.tie || 0) === (r.w.tie || 0) && (x.place || r.place));
  });
  return rows;
}
const FINAL_RULE = (max) => `В финале жюри ставит баллы от 1 до ${max}. Итог — среднее без самой высокой и самой низкой оценки. 1, 2 и 3 место — отдельно в каждой ${KIDS ? '' : 'номинации каждой '}возрастной ${KIDS ? 'группе' : 'группы'}; место дают при итоге не ниже ${MIN_PRIZE}; одному автору — не больше одного места${KIDS ? '' : ' в номинации'}.`;
const fmt = (v) => (v == null ? '—' : String(v).replace('.', ','));

const workName = (w) => w.title ? `«${w.title}»` : `Работа №${w.id}`;
// Имя автора для сравнения: регистр, «ё», лишние знаки и порядок слов не важны («Мария Иванова» = «иванова мария»)
const normName = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я\s-]/g, ' ')
  .split(/[\s-]+/).filter(Boolean).sort().join(' ');
const sameAuthor = (works, author, exceptId) => {
  const k = normName(author);
  return k ? works.filter((w) => w.id !== exceptId && normName(w.author) === k) : [];
};
const medal = (p) => ({ 1: '🥇', 2: '🥈', 3: '🥉' }[p] || '');

// ============================================================ оболочка
let publicCache = null;
let liveTimer = null;

function shell(title, inner, { nav = true, live = false, bare = false } = {}) {
  const demo = isDemo && !bare ? `<div class="demo-bar">Демо-режим: данные хранятся только в этом браузере.
    Попробуйте: <a href="#/jury/demo">кабинет жюри</a> · <a href="#/live">ход голосования</a> · <a href="#/admin">администратор</a> (пароль <b>admin</b>)</div>` : '';
  document.body.classList.toggle('bare', bare);
  app.innerHTML = `${demo}
    ${bare ? '' : `<header class="top"><a href="#/" class="brand">${CFG.icon || '📷'} ${esc(title)}</a>
      ${nav ? `<nav><a href="#/">Главная</a>${live ? '<a href="#/live">Ход голосования</a>' : ''}<a href="#/submit">Подать работу</a>${CFG.adminInMenu ? `<a class="btn small" href="#/admin">${ss.get(PASS_KEY) ? 'Управление' : 'Вход для организаторов'}</a>` : ''}</nav>` : ''}</header>`}
    <main>${inner}</main>
    <footer><div class="foot-partners">При поддержке фермерского хозяйства «Усадьба Плетнёво», Троицкого храма в селе Троица и Троицкого Дома культуры</div>
      <a href="#/admin">Вход для организаторов</a></footer>`;
  document.title = title;
  return $('main');
}

function loading() { app.innerHTML = '<div class="loading">Загрузка…</div>'; }

async function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [page, arg, view, extra] = h.split('/');
  if (page !== 'live') { clearInterval(liveTimer); liveTimer = null; }
  if (page !== 'jury') document.onkeydown = null;
  try {
    if (page === 'submit') return await pageSubmit();
    if (page === 'jury') return await pageJury(decodeURIComponent(arg || ''), view === 'fast', extra || '');
    if (page === 'live') return await pageLive(arg === 'embed');
    if (page === 'admin') return await pageAdmin(arg || 'works');
    return await pageHome();
  } catch (e) {
    shell('Конкурс', `<div class="card error-box"><h2>Что-то пошло не так</h2><p>${esc(e.message)}</p>
      <button class="btn" onclick="location.reload()">Обновить страницу</button></div>`);
    console.error(e);
  }
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); });

// ============================================================ главная
const PARTNERS_HTML = `<section class="partners">
  <div class="partners-title"><span>Проект создан при поддержке</span></div>
  <div class="partners-row">
    <a class="partner" href="https://www.pletenevo.ru" target="_blank" rel="noopener" title="Сайт усадьбы Плетнёво"><img src="${IMG}pletnevo.webp" alt="Усадьба Плетнёво" loading="lazy">
      <span class="pcap"><b>Усадьба Плетнёво</b><span>фермерское хозяйство</span></span></a>
    <div class="partners-amp">✦</div>
    <a class="partner" href="https://troickiy76.cerkov.ru/letopis/" target="_blank" rel="noopener" title="Сайт Троицкого храма"><img src="${IMG}troitsa.webp?v=20261229c" alt="Троицкий храм в Троице" loading="lazy">
      <span class="pcap"><b>Троицкий храм</b><span>село Троица</span></span></a>
    <div class="partners-amp">✦</div>
    <div class="partner"><img src="${IMG}dk.webp?v=20261229c" alt="Троицкий Дом культуры" loading="lazy">
      <span class="pcap"><b>Троицкий Дом культуры</b><span>село Троица</span></span></div>
  </div></section>`;
async function pageHome() {
  loading();
  const st = publicCache = await api.publicState();
  const s = st.settings;
  const groups = groupsOf(s);
  let body = `<section class="hero card"><h1>${esc(s.title)}</h1>
    ${s.intro ? `<p class="intro">${esc(s.intro)}</p>` : ''}
    ${subOpen(s) && subUntil(s) ? `<p><b>${esc(untilText(s))}</b></p>` : ''}
    <p>${subOpen(s) ? `<a class="btn big" href="#/submit">📤 Подать работу</a>` : `<span class="muted">${esc(CFG.closedText && !s.submissions_open && s.round < 1 ? CFG.closedText : 'Приём работ закрыт.')}</span>`}
    ${s.live_public ? ` <a class="btn big ghost" href="#/live">📊 Ход голосования</a>` : ''}</p></section>
    ${CFG.rules ? `<section class="card"><h2>Условия конкурса</h2><ul class="rules">${CFG.rules.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>` : ''}
    ${CFG.sample ? `<section class="card"><h2>${esc(CFG.sample.title)}</h2>
      <img class="sample" src="${esc(CFG.sample.img)}" data-zoom="${esc(CFG.sample.img)}" loading="lazy" width="1200" height="1697" alt="${esc(CFG.sample.title)}" title="Нажмите, чтобы увеличить"></section>` : ''}
    ${PARTNERS_HTML}`;

  if (s.results_public && st.stats) {
    const sm = statMap(st.stats);
    const cats = categories(st.nominations, groups, st.works);
    body += `<h2>Итоги конкурса</h2>` + cats.map((c) => {
      const top = finalPlaces(c.works, sm, s.max_score).filter((r) => r.place && !r.chair);
      return `<section class="card"><h3>${esc(c.title)}</h3><div class="podium">${top.map((r) => `
        <div class="pod" data-work="${r.w.id}"><img loading="lazy" ${tsrc(r.w.photo1)} alt="">
          <div><b>${medal(r.place)} ${r.place} место</b> <span class="muted small">итог ${fmt(r.score)}</span><br>${esc(workName(r.w))}<br>
          <span class="muted">${esc(r.w.author)}${r.w.age ? ', ' + esc(r.w.age) : ''}</span></div></div>`).join('') || '<p class="muted">Нет оценок финала.</p>'}
        </div></section>`;
    }).join('');
  } else if (s.gallery_open && st.works.length) {
    body += `<h2>Работы участников</h2>
      <div class="chips" id="nomFilter"><button class="chip on" data-n="">Все (${st.works.length})</button>
      ${st.nominations.map((n) => `<button class="chip" data-n="${n.id}">${esc(n.title)}</button>`).join('')}</div>
      <div class="grid" id="gallery"></div>`;
  }
  const main = shell(s.title, body, { live: s.live_public });

  const gal = $('#gallery', main);
  const drawGallery = (nid) => {
    const list = st.works.filter((w) => !nid || w.nominations.includes(nid));
    gal.innerHTML = list.map((w) => `<div class="tile" data-work="${w.id}">
      <img loading="lazy" ${tsrc(w.photo1)} alt=""><div class="tile-cap"><b>${esc(workName(w))}</b>
      <span>${esc(w.author)}${w.age_group ? ' · ' + esc(w.age_group) : ''}</span></div></div>`).join('');
  };
  if (gal) {
    drawGallery(null);
    $('#nomFilter').onclick = (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      $$('.chip', $('#nomFilter')).forEach((c) => c.classList.toggle('on', c === b));
      drawGallery(b.dataset.n ? Number(b.dataset.n) : null);
    };
  }
  main.addEventListener('click', (e) => {
    const t = e.target.closest('[data-work]');
    if (t) showWork(st.works.find((w) => w.id === Number(t.dataset.work)), st.nominations);
  });
}

function workDetailsHtml(w, noms, { showAuthor = true } = {}) {
  const nn = noms.filter((n) => w.nominations.includes(n.id)).map((n) => `<span class="tag">${esc(n.title)}</span>`).join(' ');
  const gg = w.age_group ? `<span class="tag">${esc(w.age_group)}</span>` : '';
  return `<div class="photos">${[w.photo1, w.photo2].filter(Boolean).map((p) =>
      `<img src="${esc(p)}" data-zoom="${esc(p)}" alt="" title="Нажмите, чтобы увеличить">`).join('')}</div>
    <h2>${esc(workName(w))} <span class="muted small">№${w.id}</span></h2>
    <p class="muted">${showAuthor && w.author ? esc(w.author) : ''}${w.age ? (showAuthor && w.author ? ', ' : '') + 'возраст: ' + esc(w.age) : ''}</p>
    ${nn || gg ? `<p>${nn} ${gg}</p>` : ''}
    ${w.description ? `<p class="desc">${esc(w.description)}</p>` : ''}`;
}
// публичный просмотр: только фото, название и номер — без описания и прочих данных
function showWork(w) {
  if (!w) return;
  modal(`<div class="photos">${[w.photo1, w.photo2].filter(Boolean).map((p) =>
      `<img src="${esc(p)}" data-zoom="${esc(p)}" alt="" title="Нажмите, чтобы увеличить">`).join('')}</div>
    <h2>${esc(workName(w))} <span class="muted small">№${w.id}</span></h2>`, { wide: true });
}

// ============================================================ ход голосования (публичная страница / виджет)
async function pageLive(embed) {
  loading();
  let st = await api.publicState();
  const s0 = st.settings;
  if (!s0.live_public) {
    shell(s0.title, `<div class="card narrow center"><h2>Страница хода голосования пока закрыта</h2>
      <p><a href="#/">На главную</a></p></div>`, { bare: embed });
    return;
  }
  const main = shell(s0.title, `<div class="card live-head"><div><h1>Ход голосования</h1><p id="lstatus"></p>
      <p class="muted small" id="lrule"></p></div><div class="muted small" id="lupd"></div></div>
    ${PARTNERS_HTML.replace('class="partners"', 'class="partners mini"')}
    <div class="card find-box"><label>🔍 Найдите свою работу<input id="lq" type="search" placeholder="Имя и фамилия автора или номер работы" autocomplete="off"></label>
      <p class="muted small" id="lfound"></p></div>
    <div class="chips" id="lcats"></div><p class="muted" id="lsum"></p><div class="grid" id="lgrid"></div>
    <p class="muted small">Здесь только работы, принятые к участию. Если вашей работы нет — она ещё на проверке или не прошла отбор; напишите организаторам.</p>`,
  { live: true, bare: embed });
  let cat = ss.get(storeKey('live-cat'));
  let q = '';
  // поиск: все слова запроса должны встретиться в авторе / названии / номере
  const qWords = () => q.toLowerCase().replace(/ё/g, 'е').split(/[\s,.№#]+/).filter(Boolean);
  const hit = (w, ws) => { const t = `${w.author} ${w.title || ''} ${w.id}`.toLowerCase().replace(/ё/g, 'е');
    return ws.every((x) => (/^\d+$/.test(x) ? String(w.id) === x : t.includes(x))); };
  const stageLive = (w, R) => (R <= 0 && !w.dq ? '<span class="stage">Допущена к 1 туру</span>' : stageHtml(w, R));

  function draw() {
    const s = st.settings, R = s.round;
    const sm = statMap(st.stats);
    const cats = categories(st.nominations, groupsOf(s), st.works);
    if (!cats.find((c) => c.key === cat)) cat = cats[0]?.key;
    $('#lstatus', main).innerHTML = R >= 1 && R <= 3 && !st.vote_block
      ? `<span class="dot"></span><b>${roundTitle(R)}</b> — жюри голосует прямо сейчас`
      : `<b>${roundTitle(R)}</b>${st.vote_block && R >= 1 && R <= 3 ? ' · ' + esc(st.vote_block) : ''}`;
    $('#lrule', main).textContent = R >= 1 && R <= 2
      ? `Чтобы пройти дальше, работе нужно «проходит»: ${thresholdOf(s, st.jurors_count, R)} (всего в жюри: ${st.jurors_count}).`
      : R >= 3 ? FINAL_RULE(s.max_score) : '';
    $('#lupd', main).textContent = 'Обновлено ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    $('#lcats', main).innerHTML = cats.map((c) => {
      const inCnt = R >= 1 ? c.works.filter((w) => stage(w, R)?.in).length : c.works.length;
      return `<button class="chip ${c.key === cat ? 'on' : ''}" data-k="${esc(c.key)}">${esc(c.title)} <small>${inCnt}/${c.works.length}</small></button>`;
    }).join('') || '<p class="muted">Работ пока нет.</p>';
    const ws = qWords();
    const c = ws.length ? { works: cats.flatMap((x) => x.works).filter((w, i, a) => a.indexOf(w) === i && hit(w, ws)) } : cats.find((x) => x.key === cat);
    $('#lcats', main).style.display = ws.length ? 'none' : '';
    $('#lfound', main).textContent = ws.length ? (c.works.length ? `Найдено работ: ${c.works.length}` : 'Ничего не найдено. Проверьте написание имени и фамилии.') : '';
    if (!c) { $('#lgrid', main).innerHTML = ''; $('#lsum', main).textContent = ''; return; }
    const fin = new Map(cats.flatMap((x) => finalPlaces(x.works, sm, s.max_score)).map((r) => [r.w.id, r]));
    const places = new Map([...fin].map(([id, r]) => [id, r.chair ? null : r.place]));
    const cr = Math.min(Math.max(R, 1), 3);
    const key = (w) => {
      const g = stage(w, R);
      const stc = statOf(sm, w, Math.min(w.reached, cr));
      const f = fin.get(w.id);
      return [g?.in ? 0 : 1, -w.reached, f?.place ?? 9, -(R >= 3 ? (f?.score ?? -1) : stc.votes), -(f?.full ?? -1), w.id];
    };
    const list = [...c.works].sort((a, b) => { const x = key(a), y = key(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; });
    const inCnt = list.filter((w) => stage(w, R)?.in).length;
    $('#lsum', main).textContent = ws.length ? '' : R <= 0 ? `Допущено к 1 туру в этой категории: ${list.length}.` : R >= 1 ? `Работ в категории: ${list.length}. ${R >= 4 ? 'Финалистов' : 'Продолжают борьбу'}: ${inCnt}. Выбыли: ${list.length - inCnt}.`
      : `Работ в категории: ${list.length}.`;
    $('#lgrid', main).innerHTML = list.map((w) => {
      const g = stage(w, R);
      const rounds = [];
      for (let r = 1; r <= Math.min(cr, w.reached); r++) {
        const x = statOf(sm, w, r);
        rounds.push(r < 3 ? `<span>${r} тур: ✔ <b>${x.votes}</b> · ✖ ${x.no || 0}</span>` : `<span>финал: <b>${fmt(fin.get(w.id)?.score)}</b>${x.votes ? ` (${x.votes} оц.)` : ''}</span>`);
      }
      const p = places.get(w.id);
      return `<div class="tile ${g && !g.in ? 'out' : ''}" data-work="${w.id}">
        ${p && R >= 3 ? `<span class="place">${medal(p)} ${p}</span>` : ''}
        <img loading="lazy" ${tsrc(w.photo1)} alt="">
        <div class="tile-cap"><b>№${w.id} ${esc(w.title || '')}</b><span>${esc(w.author)}</span>
        ${R >= 1 ? `<div class="rounds">${rounds.join('')}</div>` : ''}<div>${stageLive(w, R)}</div></div></div>`;
    }).join('');
  }
  draw();
  $('#lq', main).oninput = (e) => { q = e.target.value; draw(); };
  $('#lcats', main).onclick = (e) => { const b = e.target.closest('.chip'); if (b) { cat = b.dataset.k; ss.set(storeKey('live-cat'), cat); draw(); } };
  main.addEventListener('click', (e) => {
    const t = e.target.closest('[data-work]');
    if (t) showWork(st.works.find((w) => w.id === Number(t.dataset.work)), st.nominations);
  });
  clearInterval(liveTimer);
  liveTimer = setInterval(async () => {
    if (!location.hash.startsWith('#/live')) { clearInterval(liveTimer); return; }
    if (document.hidden || $('.modal-bg')) return;
    try { st = await api.publicState(); if (st.settings.live_public) draw(); } catch { /* попробуем в следующий раз */ }
  }, 15000);
}

// ============================================================ форма работы
function workFormHtml(w, noms, groups, { admin = false } = {}) {
  w = w || { nominations: [] };
  const photo = (i, url, req) => `<div class="photo-slot">
    <label class="photo-pick ${url ? 'has' : ''}">
      <input type="file" accept="image/*" name="file${i}" ${req && !url ? 'required' : ''}>
      <img class="preview" ${url ? `src="${esc(url)}"` : ''} alt="">
      <span class="ph">📷 ${KIDS ? 'Фото' : i === 1 ? 'Фото 1' : 'Фото 2'}${req ? ' *' : ''}<br><small>нажмите, чтобы выбрать</small></span>
    </label>${admin ? `<button type="button" class="photo-del" data-i="${i}" title="Удалить это фото" aria-label="Удалить фото ${i}">✕</button>` : ''}</div>`;
  const gl = [...groups];
  if (w.age_group && !gl.includes(w.age_group)) gl.push(w.age_group);
  return `<form class="work-form">
    <div class="row2">
      <label>${KIDS ? 'Имя и фамилия участника' : 'Автор (имя и фамилия)'} *<input name="author" required maxlength="200" value="${esc(w.author)}" placeholder="например, Мария Иванова">
        ${admin ? '<span class="dup-hint"></span>' : ''}</label>
      ${KIDS && !admin ? `<label>Сколько лет участнику *<input name="age" type="number" inputmode="numeric" min="0" max="${CFG.maxAge}" step="1" required placeholder="например, 9">
        <small class="muted">Малышам до года поставьте 0</small></label>`
    : `<label>Возраст<input name="age" maxlength="50" value="${esc(w.age)}" placeholder="например, 9 лет"></label>`}
    </div>
    ${CFG.groupByAge && !admin ? `<div class="age-cats"><b>Возрастная категория</b>
      <div class="chips">${CFG.groupByAge.map(([, g]) => `<span class="chip" data-g="${esc(g)}">${esc(g)}</span>`).join('')}</div>
      <small class="muted" aria-live="polite"></small></div>` : ''}
    ${gl.length && (admin || !CFG.groupByAge) ? `<label>Возрастная группа ${admin ? '' : '*'}<select name="age_group" ${admin ? '' : 'required'}>
      <option value="">— выберите —</option>${gl.map((g) => `<option ${w.age_group === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>` : ''}
    ${noms.length ? `<fieldset><legend>Номинация ${admin ? '' : '*'}</legend>
      ${noms.map((n) => `<label class="check"><input type="radio" name="nom" value="${n.id}" ${w.nominations.includes(n.id) ? 'checked' : ''} ${admin ? '' : 'required'}>
        ${esc(n.title)}${n.description ? ` <small class="muted">— ${esc(n.description)}</small>` : ''}</label>`).join('')}
    </fieldset>` : ''}
    ${admin ? `<label>Контакт для связи (телефон, e-mail)<input name="contact" maxlength="1000" value="${esc(w.contact)}"></label>`
    : `<label>Электронная почта *<input name="email" type="email" maxlength="150" autocomplete="email" required placeholder="name@mail.ru">
      <small class="muted">${KIDS ? 'Сюда придёт электронный сертификат или диплом' : 'Обязательно. Для детей — почта родителя'}. Видна только организаторам</small></label>
    ${KIDS ? '' : `<label>Телефон<input name="phone" type="tel" maxlength="40" autocomplete="tel">
      <small class="muted">По желанию. Виден только организаторам</small></label>`}`}
    <label>${KIDS ? 'Название композиции' : 'Название работы'} ${admin ? '' : '*'}<input name="title" maxlength="300" value="${esc(w.title)}" ${KIDS ? 'placeholder="например, Рождественский ангел"' : ''} ${admin ? '' : 'required'}></label>
    ${KIDS && !admin ? '' : `<label>Описание ${admin || KIDS ? '' : '*'}<textarea name="description" rows="4" maxlength="5000" ${admin || KIDS ? '' : 'required'}>${esc(w.description)}</textarea></label>`}
    <div class="row2 photos-pick">${photo(1, w.photo1, true)}${KIDS ? '' : photo(2, w.photo2, false)}</div>
    ${KIDS && !admin ? '<p class="muted small">Одна цветная фотография, снятая днём или при хорошем освещении. Выберите исходный снимок из телефона или фотоаппарата, а не скриншот и не картинку из мессенджера: за 1 место мы печатаем фото, и нужно хорошее качество.</p>' : ''}
    ${admin ? `<label class="check flag-incomplete"><input type="checkbox" name="incomplete" ${w.incomplete ? 'checked' : ''}> ⚠ Неполные данные <small class="muted">— строка будет подсвечена красным, пока не снимете галочку</small></label>
    <label class="check"><input type="checkbox" name="dq" ${w.dq ? 'checked' : ''}> «Д» — дисквалифицирована <small class="muted">— снимается с голосования</small></label>` : ''}
    ${admin ? `<label>Статус<select name="status">${Object.entries(STATUS).map(([k, v]) =>
      `<option value="${k}" ${(w.status || 'approved') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`
    : `<div class="consents">${KIDS ? `<label class="check"><input type="checkbox" name="agree_photo" required> Подтверждаю: фото снято днём или при хорошем освещении, не обработано в фотошопе и сделано без искусственного интеллекта; все, кто на снимке, в костюмах; это не герои Диснея и Голливуда и не военные костюмы *</label>
      ` : ''}<label class="check"><input type="checkbox" name="agree_rules" required> ${KIDS ? 'Я согласен(на) с условиями конкурса. Если участнику нет 18 лет, я его родитель или законный представитель *' : 'Я согласен(на) с условиями конкурса и публикацией работ *'}</label>
      ${KIDS ? `<label class="check"><input type="checkbox" name="agree_publish" required> <span><b>Разрешаю публиковать фото участника</b> (моё или моего ребёнка) с именем, фамилией и возрастом. Если на снимке есть другие люди, они тоже разрешают, а за детей — их родители *</span></label>
      ` : ''}<label class="check"><input type="checkbox" name="agree_pd" required> Я согласен(на) на обработку ${KIDS ? 'моих персональных данных и данных участника' : 'персональных данных'} *</label></div>`}
    <div class="progress hidden"><div></div></div>
    <button class="btn big" type="submit">${admin ? 'Сохранить' : 'Отправить работу'}</button>
  </form>`;
}

// категория подсвечивается сама, как только указан возраст
function bindAgeCats(form) {
  const box = $('.age-cats', form); if (!box) return;
  const draw = () => {
    const inp = form.elements.age, g = inp.value !== '' && inp.validity.valid ? groupByAge(inp.value) : null;
    $$('.chip', box).forEach((c) => c.classList.toggle('on', c.dataset.g === g));
    $('small', box).textContent = g ? `Ваша категория: ${g}` : 'Выберется сама, когда укажете возраст участника';
  };
  form.elements.age.addEventListener('input', draw); draw();
}
function bindPhotoPreviews(form) {
  $$('.photo-pick input', form).forEach((inp) => inp.addEventListener('change', () => {
    const f = inp.files[0]; const pick = inp.closest('.photo-pick'); const img = $('.preview', pick);
    if (f) { img.src = URL.createObjectURL(f); pick.classList.add('has'); delete pick.dataset.removed; }
  }));
  // ✕ у фото (только в управлении): убирает это фото из работы; можно сразу выбрать другое
  $$('.photo-del', form).forEach((b) => b.addEventListener('click', () => {
    const pick = b.previousElementSibling; const inp = $('input', pick); const img = $('.preview', pick);
    if (!confirm(`Убрать фото ${b.dataset.i} из этой работы?\n\nИзменение сохранится после нажатия «Сохранить».`)) return;
    inp.value = ''; img.removeAttribute('src'); pick.classList.remove('has'); pick.dataset.removed = '1';
  }));
  // склеенные фото (несколько снимков через белую полосу): свой ✕ у каждого снимка
  $$('.photo-del', form).forEach(async (b) => {
    const slot = b.parentElement; const pick = $('.photo-pick', slot); const img = $('.preview', pick);
    const src = img.getAttribute('src'); if (!src) return;
    const found = await findPieces(src); if (!found || img.getAttribute('src') !== src) return;
    pick._pieces = { ...found, removed: new Set() };
    const r = found.bmp.width / found.bmp.height, box = 4 / 3; // .photo-pick — 4:3, фото вписано (contain)
    const [w, h] = r > box ? [100, (box / r) * 100] : [(r / box) * 100, 100];
    const total = found.axis === 'x' ? found.bmp.width : found.bmp.height;
    const lay = document.createElement('div'); lay.className = 'pieces';
    Object.assign(lay.style, { width: w + '%', height: h + '%', left: (100 - w) / 2 + '%', top: (100 - h) / 2 + '%' });
    lay.innerHTML = found.segs.map(([a, z], k) => {
      const p = (a / total) * 100, s = ((z - a) / total) * 100;
      const pos = found.axis === 'x' ? `left:${p}%;width:${s}%;top:0;height:100%` : `top:${p}%;height:${s}%;left:0;width:100%`;
      return `<div class="piece" style="${pos}"><span class="piece-off">убрано</span>
        <button type="button" class="photo-del piece-del" data-k="${k}" title="Убрать этот снимок" aria-label="Убрать снимок ${k + 1}">✕</button></div>`;
    }).join('');
    slot.append(lay); slot.classList.add('split');
    $$('.piece-del', lay).forEach((pb) => pb.addEventListener('click', () => {
      const k = Number(pb.dataset.k); const set = pick._pieces.removed; const piece = pb.parentElement;
      if (set.has(k)) set.delete(k); else set.add(k);
      piece.classList.toggle('off', set.has(k));
      pb.textContent = set.has(k) ? '↺' : '✕';
      pb.title = set.has(k) ? 'Вернуть этот снимок' : 'Убрать этот снимок';
    }));
    $('input', pick).addEventListener('change', () => { lay.remove(); slot.classList.remove('split'); pick._pieces = null; });
  });
}

// Ищет склейку: белые полосы во всю высоту (снимки рядом) или во всю ширину (друг под другом).
async function findPieces(src) {
  try {
    const bmp = await createImageBitmap(await (await fetch(src)).blob());
    const W = bmp.width, H = bmp.height;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, W, H).data;
    const col = new Uint32Array(W), row = new Uint32Array(H);
    for (let y = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, o += 4)
      if (d[o] > 232 && d[o + 1] > 232 && d[o + 2] > 232) { col[x]++; row[y]++; }
    const cut = (cnt, full, len) => {
      const segs = []; let start = 0, x = 0;
      while (x < len) {
        if (cnt[x] >= full * 0.985) {
          let e = x; while (e < len && cnt[e] >= full * 0.985) e++;
          if (e - x >= 3 && x > len * 0.08 && e < len * 0.92) { segs.push([start, x]); start = e; }
          x = e;
        } else x++;
      }
      segs.push([start, len]);
      return segs.length > 1 && segs.every(([a, z]) => z - a >= len * 0.15) ? segs : null;
    };
    const sx = cut(col, H, W); if (sx) return { bmp, axis: 'x', segs: sx };
    const sy = cut(row, W, H); if (sy) return { bmp, axis: 'y', segs: sy };
  } catch { /* не картинка или нет доступа — значит без крестиков у снимков */ }
  return null;
}

// Собирает картинку заново из оставшихся снимков склейки (тем же порядком, с белой полосой между ними).
async function composePieces({ bmp, axis, segs, removed }) {
  const keep = segs.filter((_, k) => !removed.has(k)); if (!keep.length) return null;
  const GAP = 16, len = keep.reduce((s, [a, z]) => s + z - a, 0) + GAP * (keep.length - 1);
  const c = document.createElement('canvas');
  c.width = axis === 'x' ? len : bmp.width; c.height = axis === 'x' ? bmp.height : len;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  let p = 0;
  for (const [a, z] of keep) {
    if (axis === 'x') g.drawImage(bmp, a, 0, z - a, bmp.height, p, 0, z - a, bmp.height);
    else g.drawImage(bmp, 0, a, bmp.width, z - a, 0, p, bmp.width, z - a);
    p += z - a + GAP;
  }
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
}

async function readWorkForm(form, existing = {}, { requireNom = false } = {}) {
  const fd = new FormData(form);
  const noms = fd.getAll('nom').map(Number);
  if (fd.get('author').trim().split(/\s+/).length < 2) throw new Error(KIDS ? 'Укажите имя и фамилию участника' : 'Укажите имя и фамилию автора');
  if (requireNom && $$('input[name=nom]', form).length && !noms.length) throw new Error('Выберите номинацию');
  if (form.agree_rules) { // форма участника
    const email = (fd.get('email') || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('Укажите электронную почту (например, name@mail.ru)');
    if (!fd.get('title').trim()) throw new Error(KIDS ? 'Укажите название композиции' : 'Укажите название работы');
    if (!KIDS && !fd.get('description').trim()) throw new Error('Добавьте описание работы');
    if (!form.agree_rules.checked || !form.agree_pd.checked || (form.agree_photo && !form.agree_photo.checked) || (form.agree_publish && !form.agree_publish.checked))
      throw new Error('Без согласия с условиями конкурса и на обработку персональных данных работа не принимается');
  }
  const bar = $('.progress', form);
  const btn = $('button[type=submit]', form);
  btn.disabled = true;
  try {
    const files = [form.file1.files[0], form.file2?.files[0]];
    const picks = $$('.photo-pick', form);
    const removed = picks.map((p) => p.dataset.removed === '1');
    const urls = [existing.photo1 || null, existing.photo2 || null].map((u, i) => (removed[i] ? null : u));
    for (let i = 0; i < 2; i++) { // из склейки убрали часть снимков — собираем картинку из оставшихся
      const pc = picks[i]?._pieces;
      if (files[i] || removed[i] || !pc || !pc.removed.size) continue;
      const f = await composePieces(pc);
      if (f) files[i] = f; else urls[i] = null;
    }
    const todo = files.filter(Boolean).length;
    let done = 0;
    if (todo) { bar.classList.remove('hidden'); bar.firstElementChild.style.width = '5%'; }
    for (let i = 0; i < 2; i++) {
      if (!files[i]) continue;
      btn.textContent = `Загрузка фото ${done + 1} из ${todo}…`;
      urls[i] = await api.uploadPhoto(files[i]);
      done++;
      bar.firstElementChild.style.width = (done / todo) * 100 + '%';
    }
    if (!urls[0] && urls[1]) { urls[0] = urls[1]; urls[1] = null; }
    return {
      ...existing,
      author: fd.get('author').trim().replace(/\s+/g, ' '), age: KIDS && form.agree_rules ? ageText(fd.get('age')) : fd.get('age').trim(), contact: fd.has('email') ? [fd.get('email'), fd.get('phone')].map((x) => (x || '').trim()).filter(Boolean).join(', ') : (fd.get('contact') || '').trim(),
      title: fd.get('title').trim(), description: (fd.get('description') || '').trim(), age_group: (fd.get('age_group') ?? existing.age_group ?? groupByAge(fd.get('age')) ?? '').trim(),
      nominations: noms, photo1: urls[0], photo2: urls[1],
      status: fd.get('status') || existing.status,
    };
  } finally {
    btn.disabled = false;
  }
}

// ============================================================ подача работы
async function pageSubmit() {
  loading();
  const st = publicCache || (publicCache = await api.publicState());
  const s = st.settings;
  if (!subOpen(s)) {
    shell(s.title, `<div class="card"><h2>Приём работ закрыт</h2><p><a href="#/">На главную</a></p></div>`, { live: s.live_public });
    return;
  }
  const main = shell(s.title, `<div class="narrow">${PARTNERS_HTML.replace('class="partners"', 'class="partners mini tiny"')}</div>
    <div class="card narrow"><h1>Подать работу</h1>
    <p class="muted">Заполните форму и прикрепите ${KIDS ? 'фотографию участника в костюме' : 'фотографии работы'}. Поля со звёздочкой обязательны.</p>
    ${subUntil(s) ? `<p><b>${esc(untilText(s))}</b></p>` : ''}
    ${workFormHtml(null, st.nominations, groupsOf(s))}</div>`, { live: s.live_public });
  const form = $('form', main);
  bindPhotoPreviews(form);
  bindAgeCats(form);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    try {
      const w = await readWorkForm(form, {}, { requireNom: true });
      btn.disabled = true; btn.textContent = 'Сохранение…';
      const id = await api.submitWork(w);
      main.innerHTML = `<div class="card narrow center"><div class="big-emoji">✅</div><h1>Спасибо!</h1>
        <p>Работа принята под номером <b>№${id}</b>. После проверки организаторами она будет передана жюри.</p>
        <p><a class="btn" href="#/submit" onclick="setTimeout(()=>dispatchEvent(new HashChangeEvent('hashchange')))">Подать ещё одну работу</a>
        <a class="btn ghost" href="#/">На главную</a></p></div>`;
      window.scrollTo(0, 0);
    } catch (err) {
      showErr(err);
      btn.disabled = false; btn.textContent = 'Отправить работу';
    }
  };
}

// ============================================================ жюри
// fast — личная ссылка «…/fast/<пометки>»: быстрый список; пометки есть только в самой ссылке («n» + номера, «s» + номера, по 2 знака в 36-ричной системе)
async function pageJury(token, fast = false, notes = '') {
  loading();
  if (!token) throw new Error('Откройте личную ссылку, которую прислал организатор.');
  const st = await api.juryState(token);
  st.works = st.works.filter((w) => !w.dq); // «Д» — работа снята с голосования
  const s = st.settings;
  const R = s.round, r = curRound(s);
  const final = r === 3;
  const canVote = !st.vote_block;
  const max = s.max_score;
  const my = new Map(st.votes.filter((v) => v.round === r).map((v) => [v.work_id, v]));
  const cats = ageGroups(groupsOf(s), st.works);
  const state = { cat: ss.get('jury-cat'), nom: ss.get('jury-nom') ?? 'all', mode: 'one', idx: {}, auto: true };
  if (!cats.find((c) => c.key === state.cat)) state.cat = cats[0]?.key;
  // внутри категории — кнопки номинаций («Храмы», «Город и село»), чтобы голосовать по частям
  const nomsIn = (c) => st.nominations.filter((n) => c.works.some((w) => w.nominations.includes(n.id)));
  const worksOf = (c, nom) => (nom === 'all' ? c.works : c.works.filter((w) => w.nominations.includes(Number(nom))));
  const slot = () => state.cat + '|' + state.nom;
  // отдельная кнопка на каждую пару «категория + номинация» (Дошкольники · Храмы, Дошкольники · Город и село…)
  const parts = cats.flatMap((c) => (nomsIn(c).length ? nomsIn(c).map((n) => ({ c, nom: String(n.id), title: `${c.title} · ${n.title}` })) : [{ c, nom: 'all', title: c.title }]));
  const PALETTE = ['#d35400', '#2e86de', '#27ae60', '#8e44ad', '#c0392b', '#16a085', '#b7950b', '#e84393', '#34495e', '#6c5ce7', '#00838f', '#a0522d'];
  const fixNom = () => { const c = cats.find((x) => x.key === state.cat); const ok = parts.filter((p) => p.c === c);
    if (ok.length && !ok.some((p) => p.nom === String(state.nom))) state.nom = ok[0].nom; };
  fixNom();
  const first = (r === 1 || r === 2) && R >= 1; // 1 и 2 тур: решение «проходит / не проходит»
  const hint = new Map();
  if (fast) for (const part of notes.split('.')) for (const c of part.slice(1).match(/../g) || []) hint.set(parseInt(c, 36), part[0]);
  const HINT = { n: ['warn-text', 'подсказка ИИ: по-моему, не подходит'], s: ['muted', 'подсказка ИИ: сомневаюсь'] };
  if (fast && first) state.mode = 'fast';
  const nextName = r === 1 ? 'во 2 тур' : 'в финал';
  const isDone = (w) => (final || first ? my.get(w.id)?.value != null : my.has(w.id));
  const catOf = () => cats.find((c) => c.key === state.cat);
  const mine1 = new Map(st.votes.filter((v) => v.round === 1).map((v) => [v.work_id, v.value])); // своё решение в 1 туре
  // голоса других членов жюри (если база ещё не обновлена — просто не показываем)
  let others = { jurors: [], votes: [] };
  const loadOthers = async () => { try { others = await api.juryOthers(token); } catch { /* нет функции — пропускаем */ } };
  await loadOthers();
  const otherMark = (jid, wid) => {
    const v = others.votes.find((x) => x.juror_id === jid && x.work_id === wid);
    return !v ? '<span class="muted">—</span>' : final ? `<b>${v.value ?? '👁'}</b>`
      : `<b class="${v.value === 1 ? 'ok-text' : v.value === 0 ? 'warn-text' : ''}">${markText(v, r)}</b>`;
  };
  const othersHtml = (w) => !others.jurors.length || R < 1 || R > 3 ? '' : `<div class="others"><div class="score-title">Другие члены жюри:</div>
    ${others.jurors.map((j) => { const c = others.votes.find((x) => x.juror_id === j.id && x.work_id === w.id)?.comment;
      return `<span class="other">${esc(j.name)}: ${otherMark(j.id, w.id)}${c ? ` <i class="muted">«${esc(c)}»</i>` : ''}</span>`; }).join('')}
    <small class="muted">${final ? 'балл' : first ? '✔ — проходит, ✖ — не проходит' : '«1» — поставил «1»'}, 👁 — открыл, — — ещё не открывал</small></div>`;
  const onesOf = (wid) => others.votes.filter((x) => x.work_id === wid && x.value === 1).length;
  const timer = setInterval(async () => {
    if (!location.hash.startsWith('#/jury')) return clearInterval(timer);
    await loadOthers();
    const box = $('#others-box'); if (box && box.dataset.w) box.innerHTML = othersHtml({ id: Number(box.dataset.w) });
  }, 20000);

  const intro = R <= 0 ? 'Голосование ещё не началось. Можно заранее посмотреть работы.'
    : R >= 4 ? 'Голосование завершено. Спасибо за работу в жюри!'
    : final ? `Финал: поставьте каждой работе балл от 1 до ${max}. Итог — среднее без самой высокой и самой низкой оценки.`
    : first ? `${r} тур: по каждой работе нажмите «✔ Проходит ${nextName}» или «✖ Не проходит». ${r === 1 ? 'Во 2 тур' : 'В финал'} выходят работы, набравшие нужное число «проходит».`
    : `${r} тур: откройте каждую работу. Если она достойна следующего тура — нажмите «1». Просмотр засчитывается сам (как лайк под постом).`;

  const main = shell(s.title, `<div class="jury-head card">
      <div><h1>Кабинет жюри</h1><p class="muted">${esc(st.juror.name)} · ${roundTitle(R)} · всё сохраняется автоматически
        ${ss.get(PASS_KEY) ? ' · <a href="#/admin/works">← вернуться в управление</a>' : ''}</p></div>
      <div class="jury-total" id="total"></div></div>
    <div class="card ${canVote ? '' : 'warn'}">${esc(intro)}${!canVote && R >= 1 && R <= 3 ? `<br><b>${esc(st.vote_block)}</b>` : ''}</div>
    <div class="chips" id="cats"></div>
    <div class="toolbar"><div class="seg"><button data-mode="one">По одной</button>${first && fast ? '<button data-mode="fast">⚡ Быстро</button>' : ''}<button data-mode="grid">Все работы</button></div>
      <label class="check small"><input type="checkbox" id="auto" checked> переходить к следующей после голоса</label></div>
    <div id="pane"></div>`, { nav: false });

  function drawHead() {
    const all = st.works.length, done = st.works.filter(isDone).length;
    const ones = final ? 0 : st.works.filter((w) => my.get(w.id)?.value === 1).length;
    $('#total').innerHTML = `${final ? 'Оценено' : first ? 'Решено' : 'Просмотрено'} <b>${done}</b> из ${all}${final ? '' : `<br><small>${first ? 'проходят' : 'отмечено «1»'}: <b>${ones}</b></small>`}
      <div class="bar"><div style="width:${all ? (done / all) * 100 : 0}%"></div></div>`;
    const chip = (p, i) => { const ws = worksOf(p.c, p.nom), d = ws.filter(isDone).length, on = p.c.key === state.cat && p.nom === String(state.nom);
      return `<button class="chip big color ${on ? 'on' : ''} ${d === ws.length ? 'done' : ''}" style="--c:${PALETTE[i % PALETTE.length]}" data-k="${esc(p.c.key)}" data-n="${esc(p.nom)}">${d === ws.length ? '✔ ' : ''}${esc(p.title)} <small>${d}/${ws.length}</small></button>`; };
    $('#cats').innerHTML = parts.length ? cats.map((c) => `<div class="chip-row">${parts.map((p, i) => (p.c === c ? chip(p, i) : '')).join('')}</div>`).join('') : '<p class="muted">Работ пока нет.</p>';
    $$('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  }

  function drawPane() {
    drawHead();
    const pane = $('#pane');
    const list = catOf() ? worksOf(catOf(), state.nom) : [];
    if (!list.length) { pane.innerHTML = '<div class="card muted">Здесь пока нет работ.</div>'; return; }
    if (state.mode === 'grid') {
      pane.innerHTML = `<div class="grid">${list.map((w, i) => {
        const v = my.get(w.id);
        const badge = final ? (v?.value ?? '—') : v ? markText(v, r) : '—';
        return `<div class="tile ${isDone(w) ? 'scored' : ''} ${first && v?.value === 0 ? 'no' : ''}" data-i="${i}"><img loading="lazy" ${tsrc(w.photo1)} alt="">
          <span class="badge">${badge}</span>${!final && others.jurors.length && onesOf(w.id) ? `<span class="badge left" title="«проходит» от других членов жюри">+${onesOf(w.id)}</span>` : ''}
          <div class="tile-cap"><b>№${w.id} ${esc(w.title || '')}</b></div></div>`;
      }).join('')}</div>`;
      pane.onclick = (e) => {
        const t = e.target.closest('[data-i]'); if (!t) return;
        state.idx[slot()] = Number(t.dataset.i); state.mode = 'one'; drawPane();
      };
      return;
    }
    pane.onclick = null;
    if (state.mode === 'fast') return drawFast(pane, list);
    let i = state.idx[slot()];
    if (i == null) { i = list.findIndex((w) => !isDone(w)); if (i < 0) i = 0; }
    i = Math.max(0, Math.min(i, list.length - 1));
    state.idx[slot()] = i;
    const w = list[i];
    const cur = my.get(w.id);
    const voteUi = R < 1 || R > 3 ? '' : final
      ? `<div class="score-title">Ваш балл:</div>
        <div class="scores">${Array.from({ length: max }, (_, k) => k + 1).map((v) =>
          `<button class="sc ${cur?.value === v ? 'on' : ''}" data-v="${v}" ${canVote ? '' : 'disabled'}>${v}</button>`).join('')}</div>`
      : first ? `<div class="pass-btns">
          <button class="one-btn ${cur?.value === 1 ? 'on' : ''}" id="pass" ${canVote ? '' : 'disabled'}>✔ Проходит ${nextName}</button>
          <button class="one-btn no ${cur?.value === 0 ? 'on' : ''}" id="nopass" ${canVote ? '' : 'disabled'}>✖ Не проходит</button></div>`
      : `<button class="one-btn ${cur?.value === 1 ? 'on' : ''}" id="one" ${canVote ? '' : 'disabled'}>
          ${cur?.value === 1 ? '✔ «1» — работа проходит дальше (нажмите, чтобы снять)' : '«1» — пропустить в следующий тур'}</button>`;
    pane.innerHTML = `<div class="card jury-card ${first && cur?.value === 0 ? 'no' : ''}">
      <div class="jury-nav"><button class="btn ghost" id="prev" ${i === 0 ? 'disabled' : ''}>← Назад</button>
        <span><b>${i + 1}</b> / ${list.length}</span>
        <button class="btn ghost" id="next" ${i === list.length - 1 ? 'disabled' : ''}>Далее →</button></div>
      ${workDetailsHtml(w, st.nominations, { showAuthor: !s.blind_judging })}
      ${voteUi ? `<div class="vote-bar">${voteUi}</div>` : ''}
      <div class="score-box">${first ? '<small class="muted">Кнопки голосования всегда внизу экрана. Повторное нажатие снимает выбор.</small>' : ''}
        <div class="row-btns">
          ${final && cur?.value != null && canVote ? '<button class="btn ghost small" id="clear">Сбросить балл</button>' : '<span></span>'}
          <button class="btn ghost small" id="nextTodo">К следующей ${final ? 'неоценённой' : first ? 'без решения' : 'непросмотренной'} ⏭</button></div>
        ${R >= 1 && R <= 3 ? `<label class="comment">Комментарий <small class="muted">(например, почему не проходит; видят администратор${others.jurors.length ? ' и другие члены жюри' : ''})</small>
          <textarea id="cmt" rows="2" maxlength="2000" ${canVote ? '' : 'disabled'} placeholder="Необязательно">${esc(cur?.comment || '')}</textarea>
          <small class="muted" id="cmt-st"></small></label>` : ''}
        <div id="others-box" data-w="${w.id}">${othersHtml(w)}</div>
      </div></div>`;

    // «лайк»: отмечаем просмотр
    if (canVote && !cur) {
      api.juryView(token, w.id).then(() => { if (!my.has(w.id)) my.set(w.id, { work_id: w.id, round: r, value: null }); drawHead(); }).catch(() => {});
    }

    const go = (d) => {
      state.idx[slot()] = i + d; drawPane();
      const top = $('.jury-card', pane)?.getBoundingClientRect().top;
      if (top != null && top < 0) window.scrollBy(0, top - 8);   // новая работа — с её начала
    };
    $('#prev').onclick = () => go(-1);
    $('#next').onclick = () => go(1);
    $('#nextTodo').onclick = () => {
      const order = [...list.slice(i + 1), ...list.slice(0, i + 1)];
      const nxt = order.find((x) => !isDone(x) && x.id !== w.id);
      if (!nxt) {
        // сначала — другая номинация этой же категории, потом — следующие категории
        const at = Math.max(0, parts.findIndex((p) => p.c.key === state.cat && String(p.nom) === String(state.nom)));
        const ring = [...parts.slice(at + 1), ...parts.slice(0, at)];
        const other = [...ring.filter((p) => p.c.key === state.cat), ...ring.filter((p) => p.c.key !== state.cat)].find((p) => worksOf(p.c, p.nom).some((x) => !isDone(x) && x.id !== w.id));
        if (other) {
          toast(`Здесь всё готово. Переходим: «${other.title}»`); state.cat = other.c.key; state.nom = other.nom; delete state.idx[slot()]; drawPane();
        }
        else toast('🎉 Вы прошли все работы. Спасибо!');
        return;
      }
      state.idx[slot()] = list.indexOf(nxt); drawPane();
    };
    const after = () => {
      drawHead();
      if (!state.auto) return drawPane();
      setTimeout(() => {
        if (state.idx[slot()] !== i) return;
        if (i < list.length - 1) go(1); else $('#nextTodo')?.click();
      }, 400);
    };
    const save = async (value) => {
      try {
        await api.juryVote(token, w.id, value);
        my.set(w.id, { ...my.get(w.id), work_id: w.id, round: r, value });
        return true;
      } catch (e) { showErr(e); return false; }
    };
    const pick = async (val) => {
      const v = cur?.value === val ? null : val;
      if (!(await save(v))) return drawPane();
      toast(v === 1 ? `Проходит ${nextName}` : v === 0 ? 'Не проходит' : 'Выбор снят');
      if (v != null) after(); else drawPane();
    };
    if ($('#cmt')) {
      let tm;
      const saveCmt = async () => {
        clearTimeout(tm);
        const text = $('#cmt').value.trim();
        if (text === (my.get(w.id)?.comment || '')) return;
        try {
          await api.juryComment(token, w.id, text);
          my.set(w.id, { work_id: w.id, round: r, value: null, ...my.get(w.id), comment: text });
          $('#cmt-st') && ($('#cmt-st').textContent = '✔ комментарий сохранён');
        } catch (e) { showErr(e); }
      };
      $('#cmt').oninput = () => { clearTimeout(tm); $('#cmt-st').textContent = '…'; tm = setTimeout(saveCmt, 1200); };
      $('#cmt').onblur = saveCmt;
    }
    if ($('#pass')) $('#pass').onclick = () => pick(1);
    if ($('#nopass')) $('#nopass').onclick = () => pick(0);
    if ($('#one')) $('#one').onclick = async () => {
      const v = cur?.value === 1 ? null : 1;
      if (!(await save(v))) return drawPane();
      toast(v ? '«1» поставлена' : '«1» снята');
      if (v) after(); else drawPane();
    };
    $$('.sc', pane).forEach((b) => (b.onclick = async () => {
      const v = Number(b.dataset.v);
      $$('.sc', pane).forEach((x) => x.classList.toggle('on', x === b));
      if (!(await save(v))) return drawPane();
      toast(`Балл ${v} сохранён`);
      after();
    }));
    if ($('#clear')) $('#clear').onclick = async () => { if (await save(null)) drawPane(); };
  }

  // быстрый режим: обе фотографии и две кнопки сразу в списке; показываем порциями, чтобы не грузить всё разом
  function drawFast(pane, list) {
    // маленькая группа проходит целиком; отклонённое самим жюри в 1 туре — сразу «не проходит» (r); иначе — пометка из ссылки
    const kind = (w) => (!hint.size || list.length <= 10 ? '' : hint.get(w.id) === 'n' ? 'n' : r === 2 && mine1.get(w.id) === 0 ? 'r' : hint.get(w.id));
    const rank = (w) => ({ n: 0, r: 0, s: 2 }[kind(w)] ?? 1); // сомнительные — в конце, по ним решение без подсказки
    const todo = list.filter((w) => !isDone(w)).sort((a, b) => rank(a) - rank(b)), rows = todo.slice(0, hint.size ? 20 : 12);
    const plan = new Map(hint.size && canVote ? rows.filter((w) => kind(w) !== 's').map((w) => [w.id, 'nr'.includes(kind(w) || '-') ? 0 : 1]) : []); // предложенные решения этого экрана
    const sug = (w, v) => (plan.get(w.id) === v ? 'sug' : '');
    const prev = (w) => (r < 2 || mine1.get(w.id) == null ? ''
      : `<span class="${mine1.get(w.id) ? 'ok-text' : 'warn-text'}">в 1 туре вы решили: ${mine1.get(w.id) ? '✔ проходит' : '✖ не проходит'}</span>`);
    const img = (u) => (u ? `<img loading="lazy" ${tsrc(u)} data-zoom="${esc(u)}" alt="">` : '<div class="muted center">нет фото</div>');
    pane.innerHTML = `<div class="card"><b>Без решения: <span id="fleft">${todo.length}</span></b>
        <small class="muted">Повторное нажатие снимает выбор. Нажмите на фото, чтобы увеличить.</small>
        ${canVote && !hint.size && list.length <= 10 && todo.length ? `<p><button class="btn small" id="fall">✔ Вся группа проходит (${todo.length})</button></p>` : ''}</div>
      ${rows.map((w) => `<div class="card fast" data-w="${w.id}"><div class="fast-cap"><b>№${w.id} ${esc(w.title || '')}</b>${w.age ? ` <span class="muted">· возраст: ${esc(w.age)}</span>` : ''} ${prev(w)}${HINT[kind(w)] ? `<br><b class="${HINT[kind(w)][0]}">${HINT[kind(w)][1]}</b>` : ''}</div>
        <div class="fast-ph">${img(w.photo1)}${img(w.photo2)}</div>
        <div class="pass-btns"><button class="one-btn ${sug(w, 1)}" data-v="1" ${canVote ? '' : 'disabled'}>✔ Проходит</button><button class="one-btn no ${sug(w, 0)}" data-v="0" ${canVote ? '' : 'disabled'}>✖ Не проходит</button></div></div>`).join('')}
      <div class="card center">${plan.size ? `<p class="muted">Пунктиром отмечено предложенное решение. Несогласны — нажмите другую кнопку.</p><button class="btn big" id="fok">✔ Согласна, сохранить (<span id="fokn">${plan.size}</span>)</button>` : rows.length ? '<button class="btn big" id="fnext">Дальше ⏭</button>' : '<b>✔ В этой группе всё решено.</b> Выберите следующую цветную кнопку вверху.'}</div>`;
    const vote = async (w, v) => {
      await api.juryVote(token, w.id, v);
      my.set(w.id, { ...my.get(w.id), work_id: w.id, round: r, value: v });
    };
    const again = () => { drawPane(); $('#pane').scrollIntoView(); };
    if ($('#fnext')) $('#fnext').onclick = again;
    if ($('#fok')) $('#fok').onclick = async (e) => {
      const b = e.currentTarget; b.disabled = true;
      const q = [...plan];
      try {
        for (let k = 0; k < q.length; k += 5) await Promise.all(q.slice(k, k + 5).map(([id, v]) => vote(list.find((w) => w.id === id), v)));
        toast('Сохранено');
      } catch (er) { showErr(er); }
      again();
    };
    if ($('#fall')) $('#fall').onclick = async () => {
      const left = list.filter((w) => !isDone(w));
      if (!confirm(`Поставить «Проходит» всем работам группы без решения (${left.length})?`)) return;
      try { for (const w of left) await vote(w, 1); toast('Вся группа проходит'); } catch (e) { showErr(e); }
      again();
    };
    pane.onclick = async (e) => {
      const b = e.target.closest('.fast [data-v]'); if (!b || b.disabled) return;
      const card = b.closest('.fast'), w = list.find((x) => x.id === Number(card.dataset.w)), btns = $$('[data-v]', card);
      const v = my.get(w.id)?.value === Number(b.dataset.v) ? null : Number(b.dataset.v);
      btns.forEach((x) => { x.disabled = true; x.classList.remove('sug'); });
      plan.delete(w.id); // решение приняли вручную — общая кнопка его не трогает
      if ($('#fokn')) $('#fokn').textContent = plan.size;
      try { await vote(w, v); } catch (er) { showErr(er); }
      const cur = my.get(w.id)?.value;
      btns.forEach((x) => { x.disabled = false; x.classList.toggle('on', cur === Number(x.dataset.v)); });
      card.classList.toggle('decided', cur != null);
      if ($('#fleft')) $('#fleft').textContent = list.filter((x) => !isDone(x)).length;
      drawHead();
    };
  }

  $('#cats').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    state.cat = b.dataset.k; state.nom = b.dataset.n; ss.set('jury-cat', state.cat);
    ss.set('jury-nom', state.nom); drawPane();
  };
  $('.seg').onclick = (e) => { const b = e.target.closest('button'); if (b) { state.mode = b.dataset.mode; drawPane(); } };
  $('#auto').onchange = (e) => (state.auto = e.target.checked);
  document.onkeydown = (e) => {
    if (!location.hash.startsWith('#/jury') || state.mode !== 'one' || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || $('.lightbox,.modal-bg')) return;
    if (e.key === 'ArrowLeft') $('#prev')?.click();
    if (e.key === 'ArrowRight') $('#next')?.click();
    if (!final && e.key === '1') ($('#pass') || $('#one'))?.click();
    if (first && (e.key === '2' || e.key === '0')) $('#nopass')?.click();
    if (final) { const n = e.key === '0' ? 10 : Number(e.key); if (n >= 1 && n <= max) $(`.sc[data-v="${n}"]`)?.click(); }
  };
  drawPane();
}

// ============================================================ администратор
const PASS_KEY = storeKey('konkurs-admin-pass');
const TABS = { works: 'Работы', import: 'Загрузка пачкой', noms: 'Номинации и группы', jury: 'Жюри', rounds: 'Туры', results: 'Итоги', settings: 'Настройки' };

// Перекидное табло («как на стадионе»): цифры пролистываются и встают на значение.
// Полная прокрутка — при первом показе за сеанс, дальше перекидываются только изменившиеся цифры.
function flipCounter(el, value) {
  const prev = ss.get('fb-last');
  const target = String(value);
  const width = target.length;
  const pad = (v) => String(v).padStart(width, ' ');
  const from = prev == null ? null : pad(prev);
  const to = pad(target);
  el.innerHTML = [...to].map(() => '<span class="fd"><span class="fd-n"></span></span>').join('');
  const cards = [...el.children];
  cards.forEach((card, i) => {
    const n = card.firstElementChild;
    const final = to[i] === ' ' ? '' : to[i];
    const start = from ? (from[i] === ' ' ? '' : from[i]) : '0';
    n.textContent = start;
    if (from && start === final) { n.textContent = final; return; }
    // сколько раз «перекинуть»: при первом показе — побольше, с задержкой по разрядам
    const steps = from ? 4 + i * 2 : 8 + i * 4;
    let k = 0;
    const tick = () => {
      k++;
      card.classList.remove('flip'); void card.offsetWidth; card.classList.add('flip');
      setTimeout(() => { n.textContent = k >= steps ? final : String((Number(n.textContent) || 0) + 1).slice(-1); }, 90);
      if (k < steps) setTimeout(tick, 180);
    };
    setTimeout(tick, 150 + i * 120);
  });
  ss.set('fb-last', target);
}

async function pageAdmin(tab) {
  const pass = ss.get(PASS_KEY);
  if (!pass) return adminLogin();
  loading();
  let st;
  try { st = await api.adminState(pass); }
  catch (e) {
    if (/парол/i.test(e.message)) { ss.del(PASS_KEY); return adminLogin(e.message); }
    throw e;
  }
  if (!TABS[tab]) tab = 'works';
  st.groups = groupsOf(st.settings);
  st.stats = aggregate(st.votes.filter((v) => st.works.some((w) => w.id === v.work_id && w.status === 'approved')));
  const pending = st.works.filter((w) => w.status === 'pending').length;
  const R = st.settings.round;
  const tiesLeft = R < 4 ? 0 : tieGroups(categories(st.nominations, st.groups, st.works.filter((w) => w.status === 'approved')), statMap(st.stats), st.settings.max_score).filter((g) => g.open).length;
  const main = shell(st.settings.title + ' — управление', `
    <div class="admin-tabs">${Object.entries(TABS).map(([k, v]) =>
      `<a href="#/admin/${k}" class="${k === tab ? 'on' : ''}">${v}${k === 'works' && pending ? ` <span class="pill">${pending}</span>` : ''}${k === 'results' && tiesLeft ? ` <span class="pill">⚖ ${tiesLeft}</span>` : ''}${k === 'rounds' && R >= 1 && R <= 3 && !st.vote_block ? ' <span class="dot"></span>' : ''}</a>`).join('')}
      <div class="admin-actions"><button class="btn small" id="vote">🗳 Голосовать</button>
      <div class="flipboard" title="Принято заявок"><span class="fb-label">Принято<br>заявок</span><span class="fb-digits" id="fbDigits"></span></div>
      <button class="btn ghost small" id="logout">Выйти</button></div></div>
    ${tiesLeft && tab !== 'results' ? `<p class="card ties"><b>⚖ Равные баллы: нужно выбрать победителя (${tiesLeft}).</b> <a class="btn" href="#/admin/results">Выбрать</a></p>` : ''}
    <div id="tab"></div>`, { live: st.settings.live_public });
  flipCounter($('#fbDigits', main), st.works.filter((w) => w.status === 'approved').length);
  $('#logout').onclick = () => { ss.del(PASS_KEY); location.hash = '#/'; };
  // «Голосовать»: администратор переходит в свой кабинет жюри (если он сам в жюри)
  $('#vote').onclick = () => {
    const js = st.jurors;
    if (!js.length) { toast('Сначала добавьте себя и других членов жюри во вкладке «Жюри»'); location.hash = '#/admin/jury'; return; }
    const saved = js.find((j) => String(j.id) === localStorage.getItem(storeKey('konkurs-me')));
    if (saved) { location.hash = '#/jury/' + saved.token; return; }
    const m = modal(`<h2>Голосовать как…</h2><p class="muted">Выберите себя в списке жюри — откроется кабинет жюри с крупными фото и кнопками голосования.</p>
      <div class="chips">${js.map((j) => `<button class="chip" data-j="${j.id}">${esc(j.name)}</button>`).join('')}</div>`);
    m.el.onclick = (e) => {
      const b = e.target.closest('[data-j]'); if (!b) return;
      const j = js.find((x) => String(x.id) === b.dataset.j);
      localStorage.setItem(storeKey('konkurs-me'), j.id); m.close(); location.hash = '#/jury/' + j.token;
    };
  };
  const ctx = { pass, st, el: $('#tab', main), reload: () => pageAdmin(tab) };
  ({ works: adminWorks, import: adminImport, noms: adminNoms, jury: adminJury, rounds: adminRounds, results: adminResults, settings: adminSettings })[tab](ctx);
}

function adminLogin(err) {
  const main = shell('Вход для организаторов', `<form class="card narrow" id="login"><h1>Вход для организаторов</h1>
    ${err ? `<p class="error">${esc(err)}</p>` : ''}
    <label>Пароль администратора<input type="password" name="p" required autofocus></label>
    <button class="btn big">Войти</button></form>`);
  $('#login', main).onsubmit = async (e) => {
    e.preventDefault();
    const p = e.target.p.value;
    try { await api.adminState(p); ss.set(PASS_KEY, p); route(); }
    catch (er) { showErr(er); }
  };
}

// ---------- Работы
function adminWorks({ pass, st, el, reload }) {
  const f = { status: ss.get('aw-status') || '', nom: '', grp: '', q: '' };
  const R = st.settings.round;
  const nomTitle = (id) => st.nominations.find((n) => n.id === id)?.title || '?';
  el.innerHTML = `<div class="toolbar wrap">
      <button class="btn" id="add">＋ Добавить работу</button>
      <select id="fs"><option value="">Все статусы</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
        <option value="incomplete">⚠ Неполные данные</option><option value="dq">«Д» — дисквалифицированы</option>
        <option value="dup">⚠ Повторы (один автор)</option></select>
      <select id="fn"><option value="">Все номинации</option><option value="-1">Без номинации</option>
        ${st.nominations.map((n) => `<option value="${n.id}">${esc(n.title)}</option>`).join('')}</select>
      <select id="fg"><option value="">Все группы</option><option value="-1">Без группы</option>
        ${st.groups.map((g) => `<option>${esc(g)}</option>`).join('')}</select>
      <input id="fq" type="search" placeholder="Поиск: автор, название, №">
      <button class="btn ghost" id="approveAll">✔ Принять все непросмотренные</button>
    </div><p class="muted" id="cnt"></p><div id="list" class="wlist"></div>`;
  $('#fs').value = f.status;

  const draw = () => {
    const q = f.q.toLowerCase();
    const dupOf = new Map(st.works.map((w) => [w.id, sameAuthor(st.works, w.author, w.id)]));
    const list = st.works.filter((w) => (!f.status || (f.status === 'incomplete' ? w.incomplete : f.status === 'dq' ? w.dq
        : f.status === 'dup' ? dupOf.get(w.id).length : w.status === f.status))
      && (!f.nom || (f.nom === '-1' ? !w.nominations.length : w.nominations.includes(Number(f.nom))))
      && (!f.grp || (f.grp === '-1' ? !st.groups.includes(w.age_group) : w.age_group === f.grp))
      && (!q || `${w.id} ${w.author} ${w.title} ${w.contact}`.toLowerCase().includes(q)));
    $('#cnt').textContent = `Показано работ: ${list.length} из ${st.works.length}`;
    $('#list').innerHTML = list.map((w) => `<div class="wrow st-${w.status} ${w.incomplete ? 'incomplete' : ''} ${w.dq ? 'is-dq' : ''}" data-id="${w.id}">
      <img loading="lazy" ${tsrc(w.photo1)} data-zoom="${esc(w.photo1)}" alt="">
      ${w.photo2 ? `<img loading="lazy" ${tsrc(w.photo2)} data-zoom="${esc(w.photo2)}" alt="">` : KIDS ? '' : '<span class="noimg">нет 2-го фото</span>'}
      <div class="winfo"><b>№${w.id} ${esc(w.author)}${w.title ? ` <span class="muted">«${esc(w.title)}»</span>` : ''}</b>
        <span>${w.age ? esc(w.age) : ''}${w.contact ? (w.age ? ' · ' : '') + esc(w.contact) : ''}</span>
        <span>${w.nominations.map((n) => `<span class="tag">${esc(nomTitle(n))}</span>`).join(' ') || (st.nominations.length ? '<span class="tag warn">нет номинации</span>' : '')}
          ${w.age_group ? `<span class="tag">${esc(w.age_group)}</span>` : st.groups.length ? '<span class="tag warn">нет группы</span>' : ''}
          ${w.status === 'approved' || w.dq ? stageHtml(w, R) : ''}
          ${w.incomplete ? '<span class="tag bad">⚠ неполные данные</span>' : ''}
          ${dupOf.get(w.id).length ? `<span class="tag bad" title="Работы с тем же автором">⚠ повтор: ${dupOf.get(w.id).map((d) => '№' + d.id).join(', ')}</span>` : ''}</span></div>
      <div class="wact"><span class="status">${STATUS[w.status]}</span>
        ${w.status !== 'approved' ? '<button class="btn small" data-a="approved">Принять</button>' : ''}
        ${w.status !== 'rejected' ? '<button class="btn ghost small" data-a="rejected">Отклонить</button>' : ''}
        <button class="btn ghost small ${w.dq ? 'on-dq' : ''}" data-a="dq" title="Дисквалификация: работа снимается с голосования">${w.dq ? 'Снять «Д»' : '«Д»'}</button>
        <button class="btn ghost small" data-a="edit">Изменить</button>
        <button class="btn ghost small danger" data-a="del">Удалить</button></div></div>`).join('') || '<p class="muted">Нет работ.</p>';
  };
  draw();
  $('#fs').onchange = (e) => { f.status = e.target.value; ss.set('aw-status', f.status); draw(); };
  $('#fn').onchange = (e) => { f.nom = e.target.value; draw(); };
  $('#fg').onchange = (e) => { f.grp = e.target.value; draw(); };
  $('#fq').oninput = (e) => { f.q = e.target.value; draw(); };
  $('#add').onclick = () => editWork(null);
  $('#approveAll').onclick = async () => {
    const ids = st.works.filter((w) => w.status === 'pending').map((w) => w.id);
    if (!ids.length) return toast('Нет работ на проверке');
    if (!confirm(`Принять все непросмотренные работы (${ids.length})?`)) return;
    try { await api.adminSetStatus(pass, ids, 'approved'); toast('Готово'); reload(); } catch (e) { showErr(e); }
  };
  $('#list').onclick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const id = Number(b.closest('[data-id]').dataset.id);
    const w = st.works.find((x) => x.id === id);
    try {
      if (b.dataset.a === 'edit') return editWork(w);
      if (b.dataset.a === 'dq') {
        if (!w.dq && !confirm(`Дисквалифицировать работу №${id}? Она пропадёт у жюри и не пройдёт дальше. Отметку можно снять.`)) return;
        await api.adminSetFlag(pass, [id], 'dq', !w.dq);
        w.dq = !w.dq; toast(w.dq ? '«Д» поставлена' : '«Д» снята');
        return draw();
      }
      if (b.dataset.a === 'del') {
        if (!confirm(`Удалить работу №${id} вместе с голосами жюри?`)) return;
        await api.adminDeleteWork(pass, id);
        st.works = st.works.filter((x) => x.id !== id);
      } else {
        await api.adminSetStatus(pass, [id], b.dataset.a);
        w.status = b.dataset.a;
      }
      draw();
    } catch (er) { showErr(er); }
  };

  function editWork(w) {
    const m = modal(`<h2>${w ? 'Работа №' + w.id : 'Новая работа'}</h2>${workFormHtml(w, st.nominations, st.groups, { admin: true })}`, { wide: true });
    const form = $('form', m.el);
    bindPhotoPreviews(form);
    $$('[required]', form).forEach((x) => x.name?.startsWith('file') && w && x.removeAttribute('required'));
    const dupsNow = () => sameAuthor(st.works, form.author.value, w?.id);
    const dupText = (ds) => ds.map((d) => `№${d.id}${d.title ? ' «' + d.title + '»' : ''}${d.nominations.length ? ' (' + d.nominations.map(nomTitle).join(', ') + ')' : ''}`).join('; ');
    const hint = () => {
      const ds = dupsNow();
      $('.dup-hint', form).innerHTML = ds.length ? `<span class="error">⚠ Этот автор уже есть: ${ds.map((d) =>
        `<span class="dup"><img ${tsrc(d.photo1)} data-zoom="${esc(d.photo1)}" alt="">№${d.id}</span>`).join(' ')}</span>` : '';
    };
    form.author.addEventListener('input', hint);
    hint();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const ds = dupsNow();
      if (ds.length && (!w || normName(w.author) !== normName(form.author.value))
        && !confirm(`Похоже, эта работа уже добавлена.\n\nАвтор «${form.author.value.trim()}» уже есть: ${dupText(ds)}.\n\nВсё равно сохранить?`)) return;
      try {
        const data = await readWorkForm(form, w || {});
        if (!data.photo1) throw new Error('Добавьте фотографию');
        const id = await api.adminSaveWork(pass, data);
        for (const k of ['incomplete', 'dq']) {
          const v = form[k].checked;
          if (v !== !!w?.[k]) await api.adminSetFlag(pass, [w?.id ?? id], k, v);
        }
        m.close(); toast('Сохранено'); reload();
      } catch (er) { showErr(er); }
    };
  }
}

// ---------- Загрузка пачкой
function adminImport({ pass, st, el }) {
  el.innerHTML = `<div class="card">
    <h2>Загрузка многих работ сразу</h2>
    <p>Удобно, если работы уже собраны (например, пришли по почте, в мессенджер или опубликованы постами в группе).</p>
    <ol class="steps">
      <li>Переименуйте фото так, чтобы в начале имени был <b>номер работы</b>: <code>1_1.jpg</code>, <code>1_2.jpg</code>, <code>2_1.jpg</code>, <code>2_2.jpg</code>… (подойдёт и <code>001-а.jpg</code>, <code>001-б.jpg</code>).</li>
      <li>Необязательно: таблица (Excel → «Сохранить как CSV») с колонками
        <code>номер; автор; возраст; группа; номинация; название; описание; контакт</code>.
        Группа — одна из: ${st.groups.map((g) => `<b>${esc(g)}</b>`).join(', ') || '—'}. Новые номинации создадутся сами.
        <a href="#" id="tpl">Скачать образец таблицы</a></li>
      <li>Выберите файлы ниже и нажмите «Загрузить». Работы получат статус «Не просмотрена»: затем примите или отклоните их во вкладке «Работы».</li>
    </ol>
    <label>Таблица CSV (необязательно)<input type="file" id="csv" accept=".csv,.txt,text/csv"></label>
    <label>Фотографии (можно выбрать сразу все)<input type="file" id="pics" accept="image/*" multiple></label>
    <div id="preview" class="muted"></div>
    <div class="progress hidden" id="ip"><div></div></div>
    <button class="btn big" id="go" disabled>Загрузить</button>
    <pre id="log" class="log hidden"></pre></div>`;

  // ---- резервная копия и откат загрузки
  el.insertAdjacentHTML('afterbegin', `<div class="card backup-box"><h2>💾 Резервная копия</h2>
    <p>Перед загрузкой пачкой скачайте копию — если результат не понравится, сайт удалит всё, что добавили после неё.
      <small class="muted">В копии есть контакты участников — не пересылайте её посторонним.</small></p>
    <p><button class="btn" id="bkSave">💾 Скачать резервную копию</button>
      <label class="btn ghost file-btn">↩ Откатить к копии…<input type="file" id="bkLoad" accept=".json,application/json" hidden></label></p>
    <pre id="bkLog" class="log hidden"></pre></div>`);
  $('#bkSave').onclick = async () => {
    try {
      const data = await api.adminState(pass);
      const now = new Date();
      const stamp = now.toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify({ backup_of: 'photo-konkurs', saved_at: now.toISOString(), ...data }, null, 1)], { type: 'application/json' }));
      a.download = `konkurs-kopiya_${stamp}.json`;
      a.click();
      toast(`Копия сохранена: работ ${data.works.length}`);
    } catch (e) { showErr(e); }
  };
  $('#bkLoad').onchange = async (ev) => {
    const f = ev.target.files[0]; ev.target.value = '';
    if (!f) return;
    try {
      const bk = JSON.parse(await f.text());
      if (bk.backup_of !== 'photo-konkurs' || !Array.isArray(bk.works)) throw new Error('Это не резервная копия конкурса');
      const cur = await api.adminState(pass);
      const had = new Set(bk.works.map((w) => w.id));
      const hadNom = new Set((bk.nominations || []).map((n) => n.id));
      const extra = cur.works.filter((w) => !had.has(w.id));
      const extraNoms = cur.nominations.filter((n) => !hadNom.has(n.id));
      const when = new Date(bk.saved_at).toLocaleString('ru-RU');
      if (!extra.length && !extraNoms.length) { toast(`С момента копии (${when}) ничего не добавлено`); return; }
      if (!confirm(`Откат к копии от ${when}.\n\nБудут удалены работы, добавленные после неё: ${extra.length}` +
        (extra.length ? ` (№${extra.map((w) => w.id).join(', №')})` : '') +
        (extraNoms.length ? `\nи новые номинации: ${extraNoms.map((n) => '«' + n.title + '»').join(', ')}` : '') +
        `\n\nРаботы, которые были в копии, не затрагиваются. Продолжить?`)) return;
      const log = $('#bkLog'); log.classList.remove('hidden'); log.textContent = '';
      for (const w of extra) {
        try { await api.adminDeleteWork(pass, w.id); log.textContent += `✔ удалена №${w.id} ${w.author}\n`; }
        catch (e) { log.textContent += `✖ №${w.id}: ${e.message}\n`; }
      }
      for (const n of extraNoms) {
        try { await api.adminDeleteNomination(pass, n.id); log.textContent += `✔ удалена номинация «${n.title}»\n`; }
        catch (e) { log.textContent += `✖ номинация «${n.title}»: ${e.message}\n`; }
      }
      log.textContent += 'Готово — откат выполнен.';
      toast('Откат выполнен');
    } catch (e) { showErr(e); }
  };

  $('#tpl').onclick = (e) => {
    e.preventDefault();
    downloadCsv('obrazec.csv', [['номер', 'автор', 'возраст', 'группа', 'номинация', 'название', 'описание', 'контакт'],
      ['1', 'Иванова Мария', '9 лет', st.groups[1] || 'Школьники', st.nominations[0]?.title || 'Город и село', 'Родная улица', '', '+7 900 000-00-00']]);
  };

  const groupLc = new Map(st.groups.map((g) => [g.toLowerCase(), g]));
  let plan = [];
  async function build() {
    const files = [...$('#pics').files];
    const byNumFiles = new Map();
    const bad = [];
    for (const f of files) {
      const m = f.name.match(/^\s*0*(\d+)/);
      if (!m) { bad.push(f.name); continue; }
      const n = Number(m[1]);
      if (!byNumFiles.has(n)) byNumFiles.set(n, []);
      byNumFiles.get(n).push(f);
    }
    byNumFiles.forEach((g) => g.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true })));
    let rows = [];
    const csvF = $('#csv').files[0];
    if (csvF) {
      let text = await csvF.text();
      if (text.includes('�')) { // вероятно, Windows-1251 из Excel
        text = new TextDecoder('windows-1251').decode(await csvF.arrayBuffer());
      }
      const all = parseCsv(text);
      const head = all[0].map((h) => h.trim().toLowerCase());
      const col = (names) => head.findIndex((h) => names.some((n) => h.startsWith(n)));
      const c = { num: col(['номер', '№', 'n', 'id']), author: col(['автор', 'фио', 'имя']), age: col(['возраст', 'класс']),
        group: col(['групп', 'категор']), title: col(['назв']), desc: col(['опис']), noms: col(['номин']),
        contact: col(['контакт', 'телефон', 'почта', 'e-mail', 'email']) };
      if (c.num < 0) throw new Error('В таблице нет колонки «номер»');
      rows = all.slice(1).map((r) => {
        const g = (r[c.group] || '').trim();
        return { num: Number(String(r[c.num] || '').replace(/\D/g, '')), author: r[c.author]?.trim() || '', age: r[c.age]?.trim() || '',
          group: groupLc.get(g.toLowerCase()) || g, title: r[c.title]?.trim() || '', description: r[c.desc]?.trim() || '',
          contact: r[c.contact]?.trim() || '', noms: (r[c.noms] || '').split(/[|,;]/).map((x) => x.trim()).filter(Boolean) };
      }).filter((r) => r.num);
    }
    const byNum = new Map(rows.map((r) => [r.num, r]));
    const nums = [...new Set([...byNumFiles.keys(), ...byNum.keys()])].sort((a, b) => a - b);
    plan = nums.map((n) => ({ num: n, row: byNum.get(n) || { author: '', noms: [], group: '' }, files: byNumFiles.get(n) || [] }));
    const noPhoto = plan.filter((p) => !p.files.length).map((p) => p.num);
    const many = plan.filter((p) => p.files.length > 2).map((p) => p.num);
    const badGroup = rows.filter((r) => r.group && !st.groups.includes(r.group)).map((r) => r.num);
    const seen = new Map();
    const dupRows = plan.filter((p) => p.files.length && p.row.author).map((p) => {
      const k = normName(p.row.author);
      const old = sameAuthor(st.works, p.row.author).map((d) => '№' + d.id);
      if (seen.has(k)) old.push('номер ' + seen.get(k) + ' в этой загрузке');
      else seen.set(k, p.num);
      return old.length ? `${esc(p.row.author)} (номер ${p.num}) — уже есть: ${old.join(', ')}` : '';
    }).filter(Boolean);
    $('#preview').innerHTML = plan.length ? `Будет загружено работ: <b>${plan.filter((p) => p.files.length).length}</b>
      (фото: ${files.length - bad.length}${rows.length ? `, строк в таблице: ${rows.length}` : ''}).
      ${noPhoto.length ? `<br><span class="error">Нет фото для номеров: ${noPhoto.join(', ')} — пропустим.</span>` : ''}
      ${many.length ? `<br>Больше двух фото у номеров ${many.join(', ')} — возьмём первые два.` : ''}
      ${dupRows.length ? `<br><span class="error">⚠ Возможные повторы — эти авторы уже добавлены:<br>${dupRows.join('<br>')}</span>` : ''}
      ${badGroup.length ? `<br><span class="error">Неизвестная возрастная группа у номеров: ${badGroup.join(', ')} — исправьте потом в карточке работы.</span>` : ''}
      ${bad.length ? `<br><span class="error">Имя файла не начинается с номера: ${esc(bad.slice(0, 10).join(', '))}${bad.length > 10 ? '…' : ''}</span>` : ''}` : '';
    $('#go').disabled = !plan.some((p) => p.files.length);
  }
  $('#pics').onchange = () => build().catch(showErr);
  $('#csv').onchange = () => build().catch(showErr);

  $('#go').onclick = async () => {
    const todo = plan.filter((p) => p.files.length);
    if (!confirm(`Загрузить ${todo.length} работ?

Если ещё не скачали резервную копию (кнопка «💾» вверху) — нажмите «Отмена» и скачайте.`)) return;
    $('#go').disabled = true;
    const log = $('#log'); log.classList.remove('hidden'); log.textContent = '';
    const bar = $('#ip'); bar.classList.remove('hidden');
    const nomIds = new Map(st.nominations.map((n) => [n.title.trim().toLowerCase(), n.id]));
    let ok = 0;
    for (let k = 0; k < todo.length; k++) {
      const p = todo[k];
      try {
        const ids = [];
        for (const t of p.row.noms) {
          const key = t.toLowerCase();
          if (!nomIds.has(key)) {
            nomIds.set(key, await api.adminSaveNomination(pass, { title: t, sort: nomIds.size + 1 }));
            log.textContent += `+ новая номинация «${t}»\n`;
          }
          ids.push(nomIds.get(key));
        }
        const urls = [];
        for (const f of p.files.slice(0, 2)) urls.push(await api.uploadPhoto(f));
        const id = await api.adminSaveWork(pass, { author: p.row.author || `Участник №${p.num}`, age: p.row.age, contact: p.row.contact,
          age_group: p.row.group, title: p.row.title, description: p.row.description, photo1: urls[0], photo2: urls[1] || null,
          status: 'pending', nominations: ids });
        ok++;
        log.textContent += `✔ №${p.num} → работа №${id}\n`;
      } catch (e) {
        log.textContent += `✖ №${p.num}: ${e.message}\n`;
      }
      bar.firstElementChild.style.width = ((k + 1) / todo.length) * 100 + '%';
      log.scrollTop = log.scrollHeight;
    }
    toast(`Загружено работ: ${ok} из ${todo.length}`, ok === todo.length ? 'ok' : 'err');
    const again = document.createElement('button');
    again.className = 'btn'; again.textContent = 'Перейти к списку работ';
    again.onclick = () => { location.hash = '#/admin/works'; };
    log.after(again);
  };
}

// ---------- Номинации и группы
function adminNoms({ pass, st, el, reload }) {
  const approved = st.works.filter((w) => w.status === 'approved');
  const count = (id) => approved.filter((w) => w.nominations.includes(id)).length;
  const gcount = (g) => approved.filter((w) => w.age_group === g).length;
  el.innerHTML = `<div class="card"><h2>Номинации</h2>
    <p class="muted">Участник при подаче выбирает одну номинацию; вы можете поменять её в карточке работы.</p>
    <table class="tbl"><thead><tr><th>Порядок</th><th>Название</th><th>Пояснение</th><th>Работ</th><th></th></tr></thead><tbody>
    ${st.nominations.map((n) => `<tr data-id="${n.id}"><td><input type="number" class="w60" name="sort" value="${n.sort}"></td>
      <td><input name="title" value="${esc(n.title)}"></td><td><input name="description" value="${esc(n.description)}"></td>
      <td>${count(n.id)}</td><td class="nowrap"><button class="btn small" data-a="save">Сохранить</button>
      <button class="btn ghost small danger" data-a="del">Удалить</button></td></tr>`).join('')}
    <tr class="new"><td><input type="number" class="w60" name="sort" value="${st.nominations.length + 1}"></td>
      <td><input name="title" placeholder="Новая номинация"></td><td><input name="description" placeholder="Пояснение (необязательно)"></td>
      <td></td><td><button class="btn small" data-a="save">＋ Добавить</button></td></tr>
    </tbody></table></div>
    <form class="card" id="gf"><h2>Возрастные группы</h2>
      <p class="muted">Каждая работа относится к номинации и к группе. Места считаются отдельно в каждой
        номинации каждой возрастной группы. По одной группе на строку.</p>
      <textarea name="g" rows="5">${esc(st.groups.join('\n'))}</textarea>
      <p class="muted small">${st.groups.map((g) => `${esc(g)}: ${gcount(g)}`).join(' · ')}</p>
      <button class="btn">Сохранить группы</button></form>`;
  $('table', el).onclick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const tr = b.closest('tr');
    const id = tr.dataset.id ? Number(tr.dataset.id) : null;
    try {
      if (b.dataset.a === 'del') {
        if (!confirm('Удалить номинацию? Работы останутся, но без этой номинации.')) return;
        await api.adminDeleteNomination(pass, id);
      } else {
        await api.adminSaveNomination(pass, { id, title: $('[name=title]', tr).value, description: $('[name=description]', tr).value,
          sort: Number($('[name=sort]', tr).value) || 0 });
      }
      toast('Сохранено'); reload();
    } catch (er) { showErr(er); }
  };
  $('#gf').onsubmit = async (e) => {
    e.preventDefault();
    try { await api.adminSaveSettings(pass, { age_groups: e.target.g.value }); publicCache = null; toast('Группы сохранены'); reload(); }
    catch (er) { showErr(er); }
  };
}

// ---------- Жюри
function adminJury({ pass, st, el, reload }) {
  const R = st.settings.round, r = curRound(st.settings);
  const eligible = st.works.filter((w) => w.status === 'approved' && w.reached >= r);
  const ids = new Set(eligible.map((w) => w.id));
  const mine = (jid) => st.votes.filter((v) => v.juror_id === jid && v.round === r && ids.has(v.work_id));
  const N = eligible.length;
  const prog = (jid) => {
    const m = mine(jid);
    const seen = m.length, voted = m.filter((v) => v.value != null).length, ones = m.filter((v) => v.value === 1).length;
    const d = voted;
    return `${r === 3 ? 'оценено' : 'решено'} ${d} / ${N}${r < 3 ? ` · проходят: ${ones}` : ''}
      <div class="bar"><div style="width:${N ? (d / N) * 100 : 0}%"></div></div>`;
  };
  el.innerHTML = `<div class="card"><h2>Члены жюри</h2>
    <p>Каждому члену жюри — <b>личная ссылка</b>. Ни регистрации, ни паролей: открыл ссылку — и голосует.
    Отправьте ссылку в мессенджер. Не публикуйте её в общих чатах.</p>
    <p>${R >= 1 && R <= 3 ? `${roundTitle(R)}. ${st.vote_block ? `<span class="warn-text">${esc(st.vote_block)}</span>` : '<span class="ok-text">Голосование открыто.</span>'}`
      : `<span class="warn-text">${roundTitle(R)}.</span>`} Управление — во вкладке <a href="#/admin/rounds">«Туры»</a>.</p>
    <form id="addj" class="toolbar"><input name="n" placeholder="Имя члена жюри, например: о. Николай" required>
      <button class="btn">＋ Добавить</button></form>
    <table class="tbl"><thead><tr><th>Имя</th><th>${R >= 1 ? roundShort(r) : 'Прогресс'}</th><th>Ссылка</th><th></th></tr></thead><tbody>
    ${st.jurors.map((j) => `<tr data-id="${j.id}" data-t="${esc(j.token)}"><td>${esc(j.name)}</td>
      <td class="nowrap">${R >= 1 ? prog(j.id) : '—'}</td>
      <td><input readonly value="${esc(juryLink(j.token))}" onclick="this.select()"></td>
      <td class="nowrap"><button class="btn small" data-a="copy">Копировать</button>
      ${navigator.share ? '<button class="btn ghost small" data-a="share">Отправить</button>' : ''}
      <a class="btn ghost small" href="${esc(juryLink(j.token))}" target="_blank">Открыть</a>
      <button class="btn ghost small danger" data-a="del">Удалить</button></td></tr>`).join('') || '<tr><td colspan="4" class="muted">Пока никого нет.</td></tr>'}
    </tbody></table></div>`;
  $('#addj').onsubmit = async (e) => {
    e.preventDefault();
    try { const j = await api.adminAddJuror(pass, e.target.n.value); toast('Добавлен'); await reload(); copy(juryLink(j.token)); }
    catch (er) { showErr(er); }
  };
  el.querySelector('tbody').onclick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const tr = b.closest('tr'); const link = juryLink(tr.dataset.t);
    if (b.dataset.a === 'copy') return copy(link);
    if (b.dataset.a === 'share') return navigator.share({ title: 'Ссылка для жюри', text: 'Ваша личная ссылка для голосования:', url: link }).catch(() => {});
    if (b.dataset.a === 'del') {
      if (!confirm('Удалить члена жюри? Все его голоса тоже удалятся.')) return;
      try { await api.adminDeleteJuror(pass, Number(tr.dataset.id)); reload(); } catch (er) { showErr(er); }
    }
  };
}

// ---------- Туры
function adminRounds({ pass, st, el, reload }) {
  const s = st.settings, R = s.round;
  const sm = statMap(st.stats);
  const approved = st.works.filter((w) => w.status === 'approved');
  const cats = categories(st.nominations, st.groups, approved);
  const T = R >= 1 && R <= 2 ? st.thresholds[R] : null;
  let preview = '';
  if (T != null) {
    let tin = 0, tpass = 0;
    const rows = cats.map((c) => {
      const inR = c.works.filter((w) => w.reached >= R);
      const pass = inR.filter((w) => { const x = statOf(sm, w, R); return x.votes >= T; }).length;
      tin += inR.length; tpass += pass;
      return `<tr><td>${esc(c.title)}</td><td>${inR.length}</td><td><b>${pass}</b></td><td>${inR.length - pass}</td></tr>`;
    }).join('');
    preview = `<div class="card"><h2>Если завершить ${R} тур сейчас</h2>
      <p class="muted">Дальше пройдут работы, у которых «проходит» не меньше <b>${T}</b>.
        Если в категории проходит слишком мало работ, во вкладке «Итоги» можно перевести работы дальше вручную.</p>
      <div class="scroll"><table class="tbl"><thead><tr><th>Категория</th><th>В туре</th><th>Пройдут</th><th>Выбудут</th></tr></thead>
      <tbody>${rows}<tr><td><b>Всего</b></td><td>${tin}</td><td><b>${tpass}</b></td><td>${tin - tpass}</td></tr></tbody></table></div></div>`;
  }
  const btn = (a, label, cls = '') => `<button class="btn ${cls}" data-r="${a}">${label}</button>`;
  let actions = '';
  if (R <= 0) actions = btn('start', '▶ Начать 1 тур');
  else if (R <= 3) {
    actions = (s.voting_open ? btn('pause', '⏸ Приостановить голосование', 'ghost') : btn('start', `▶ Открыть голосование: ${roundShort(R)}`))
      + btn('close', R < 3 ? `✔ Завершить ${R} тур и перевести работы дальше` : '🏁 Завершить финал и подвести итоги')
      + btn('back', '↩ Вернуться к предыдущему туру', 'ghost danger');
  } else actions = btn('back', '↩ Вернуть финал', 'ghost danger');

  el.innerHTML = `<div class="card"><h2>Туры голосования</h2>
    <p style="font-size:1.15rem"><b>${roundTitle(R)}</b>${R >= 1 && R <= 3
      ? (st.vote_block ? ` · <span class="warn-text">${esc(st.vote_block)}</span>` : ' · <span class="ok-text"><span class="dot"></span>жюри может голосовать</span>') : ''}</p>
    ${st.round_done && R >= 1 && R <= 3 ? `<p class="ok-text"><b>✔ Все члены жюри проголосовали по всем работам — голосование ${R} тура закрылось само.
      Нажмите «${R < 3 ? `Завершить ${R} тур и перевести работы дальше` : 'Завершить финал и подвести итоги'}».</b></p>` : ''}
    <div class="round-box">${actions}</div>
    <details><summary>Как устроены туры</summary><ol class="steps">
      <li><b>1 тур — отбор.</b> Каждый член жюри ставит работе «проходит» или «не проходит».
        Нажмите «Завершить 1 тур» — во 2 тур пройдут работы, набравшие нужное число «проходит» (сейчас ${st.thresholds[1]}), остальные выбудут.</li>
      <li><b>2 тур — полуфинал.</b> Так же, как в 1 туре: каждой работе «проходит в финал» или «не проходит». В финал выходят работы, набравшие ${st.thresholds[2]} «проходит».</li>
      <li><b>Финал (3 тур).</b> Жюри ставит финалистам баллы от 1 до ${s.max_score}. Итог — среднее без самой высокой и самой низкой оценки.
        В каждой категории одно 1-е, одно 2-е и одно 3-е место; место дают при итоге не ниже ${MIN_PRIZE}.
        Одному автору — не больше одного места в категории. При равном итоге выше тот, у кого больше среднее по всем оценкам,
        потом — больше оценок «${s.max_score}», потом «${s.max_score - 1}»; если и это равно — победителя выбирает председатель во вкладке «Итоги».</li>
      <li>Категория — это возрастная группа и номинация: например, «Школьники 7–12 лет · Храмы». В каждой свои 1, 2 и 3 место.
        Маленькую категорию можно сразу перевести в финал во вкладке «Итоги».</li>
      <li>Голосование идёт с момента, когда тур открыт. Когда все члены жюри проголосуют по всем работам тура
        (во 2 туре — просмотрят все работы), голосование закроется само; останется нажать «Завершить тур».</li>
      <li>Голосовать можно только когда тур открыт${s.time_limit ? ` и только с ${s.vote_from}:00 до ${s.vote_to}:00 по Москве` : ''}.</li>
      <li>Ошиблись — «Вернуться к предыдущему туру»: голоса сохранятся, работы вернутся в прошлый тур.</li></ol></details></div>
    ${preview}
    <form class="card" id="rf"><h2>Правила и время</h2>
      <div class="kv">
        <label>Дата текущего тура (необязательно)<input type="date" name="round_date" value="${esc(s.round_date || '')}"></label>
        <label>Голосование с (час, МСК)<input type="number" name="vote_from" min="0" max="23" value="${s.vote_from}"></label>
        <label>до (час, МСК)<input type="number" name="vote_to" min="1" max="24" value="${s.vote_to}"></label>
      </div>
      <label class="check"><input type="checkbox" name="time_limit" ${s.time_limit ? 'checked' : ''}> Ограничивать время голосования этими часами (и датой, если указана)</label>
      <div class="kv">
        <label>«Проходит» для выхода во 2 тур<input type="number" name="pass1" min="0" value="${s.pass1}">
          <small class="muted">0 = больше половины жюри (сейчас ${st.thresholds[1]})</small></label>
        <label>«Проходит» для выхода в финал<input type="number" name="pass2" min="0" value="${s.pass2}">
          <small class="muted">0 = больше половины жюри (сейчас ${st.thresholds[2]})</small></label>
        <label>Баллы в финале: от 1 до<input type="number" name="max_score" min="3" max="100" value="${s.max_score}"></label>
      </div>
      <button class="btn">Сохранить</button></form>`;

  $('.round-box', el).onclick = async (e) => {
    const b = e.target.closest('[data-r]'); if (!b) return;
    const a = b.dataset.r;
    if (a === 'close') {
      const msg = R < 3 ? `Завершить ${R} тур? Работы с ${T} и более голосами «проходит» перейдут в ${R === 2 ? 'финал' : '2 тур'}, остальные выбудут.`
        : 'Завершить финал? Голосование закроется, места будут подсчитаны (среднее без самой высокой и самой низкой оценки).';
      if (!confirm(msg)) return;
    }
    if (a === 'back' && !confirm('Вернуться к предыдущему туру? Голосование закроется, работы вернутся в прошлый тур (голоса сохранятся).')) return;
    try {
      const res = await api.adminRound(pass, a);
      publicCache = null;
      toast(a === 'close' && R < 3 ? `Тур завершён. Дальше прошло работ: ${res.moved}` : 'Готово');
      reload();
    } catch (er) { showErr(er); }
  };
  $('#rf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api.adminSaveSettings(pass, { round_date: f.round_date.value, vote_from: Number(f.vote_from.value), vote_to: Number(f.vote_to.value),
        time_limit: f.time_limit.checked, pass1: Number(f.pass1.value) || 0, pass2: Number(f.pass2.value) || 0, max_score: Number(f.max_score.value) || 10 });
      toast('Сохранено'); reload();
    } catch (er) { showErr(er); }
  };
}

// ---------- Равные баллы: председатель выбирает, кому место
// Группы работ с одинаковым результатом: [{title, rows, chosen: [id по порядку], open, place — какое место сейчас решается}]
function tieGroups(cats, sm, max) {
  return cats.flatMap((c) => {
    const rows = finalPlaces(c.works, sm, max), seen = new Set(), out = [];
    rows.forEach((r) => {
      if (!r.tied || seen.has(r)) return;
      r.tied.forEach((x) => seen.add(x));
      const chosen = r.tied.filter((x) => x.w.tie).map((x) => x.w.id);
      const open = r.tied.some((x) => x.chair);
      out.push({ title: c.title, rows: r.tied, chosen, open, place: r.tied.find((x) => x.place && (open ? !x.w.tie : true))?.place });
    });
    return out;
  });
}
function tiesHtml(ties) {
  if (!ties.length) return '';
  const left = ties.filter((g) => g.open).length;
  return `<div class="card ties"><h2>⚖ Равные баллы: выберите победителя</h2>
    <p class="${left ? 'warn-text' : 'ok-text'}"><b>${left ? `Осталось решить: ${left}` : '✔ Всё решено'}</b></p>
    ${ties.map((g, i) => `<section class="tie"><h3>${esc(g.title)}${g.open ? ` — кому ${g.place} место?` : ''}</h3>
      <div class="tie-row">${g.rows.map((r) => {
        const won = r.place && !r.chair, w = r.w;
        return `<div class="tie-card ${won ? 'won' : ''}">
          <div class="tie-ph">${[w.photo1, w.photo2].filter(Boolean).map((p) => `<img loading="lazy" ${tsrc(p)} data-zoom="${esc(p)}" alt="">`).join('')}</div>
          <b>${esc(w.author)}</b><span class="muted small">№${w.id} ${esc(w.title || '')}${w.age ? ' · ' + esc(w.age) : ''}<br>итог ${fmt(r.score)}</span>
          ${won ? `<b class="ok-text">${medal(r.place)} ${r.place} место</b>`
            : g.open && !w.tie && !r.note ? `<button class="btn" data-tie="${i}" data-id="${w.id}">Выбрать: ${g.place} место</button>` : '<span class="muted">Без места</span>'}</div>`;
      }).join('')}</div>
      ${g.chosen.length ? `<button class="btn ghost small" data-tie="${i}">↩ Отменить выбор</button>` : ''}</section>`).join('')}</div>`;
}

// ---------- Итоги
function adminResults({ pass, st, el, reload }) {
  const R = st.settings.round;
  const sm = statMap(st.stats);
  const approved = st.works.filter((w) => w.status === 'approved');
  const cats = categories(st.nominations, st.groups, approved);
  const jurors = st.jurors;
  const voteOf = (jid, wid, r) => st.votes.find((v) => v.juror_id === jid && v.work_id === wid && v.round === r);
  // Отметка члена жюри в туре r: «1», 👁 (открыл без «1»), — (не открывал), балл в финале
  const markOf = (jid, w, r) => {
    if (w.reached < r || R < r) return '';
    const v = voteOf(jid, w.id, r);
    if (!v) return '—';
    return r < 3 ? markText(v, r) : (v.value ?? '👁');
  };
  const jurorCell = (jid, w) => [1, 2, 3].filter((r) => w.reached >= r && R >= r)
    .map((r) => { const c = voteOf(jid, w.id, r)?.comment;
      return `<span class="nowrap"><small class="muted">${r === 3 ? 'ф' : r + 'т'}</small> <b>${markOf(jid, w, r)}</b></span>${c ? `<br><i class="small muted">«${esc(c)}»</i>` : ''}`; }).join('<br>');
  const sorted = (c) => {
    const fin = new Map(finalPlaces(c.works, sm, st.settings.max_score).map((r) => [r.w.id, r]));
    return [...c.works].map((w) => { const f = fin.get(w.id); return { w, f, place: f?.place ?? null }; })
      .sort((a, b) => b.w.reached - a.w.reached || (a.place ?? 1e9) - (b.place ?? 1e9) || (a.f?.rank ?? 1e9) - (b.f?.rank ?? 1e9)
        || statOf(sm, b.w, b.w.reached).votes - statOf(sm, a.w, a.w.reached).votes || a.w.id - b.w.id);
  };
  const ties = tieGroups(cats, sm, st.settings.max_score);
  el.innerHTML = `${R >= 4 ? tiesHtml(ties) : ''}<div class="toolbar"><button class="btn" id="csv">⬇ Скачать таблицу (Excel)</button>
    <span class="muted">${roundTitle(R)}. «Дошла до» можно поправить вручную.<br>${FINAL_RULE(st.settings.max_score)}<br>
      В колонках жюри: <b>1т</b> — 1 тур (✔ — проходит, ✖ — не проходит), <b>2т</b> — 2 тур (✔ — проходит, ✖ — не проходит); 👁 — открыл без решения, — — не открывал, <b>ф</b> — балл в финале.</span></div>
    ${cats.map((c) => `<div class="card"><h2>${esc(c.title)} <span class="muted small">${c.works.length} работ</span>
        ${R <= 2 && c.works.some((w) => w.reached < 3 && !w.dq) ? `<button class="btn ghost small" data-tofinal="${esc(c.key)}">⏩ Всю категорию — в финал</button>` : ''}</h2>
      <div class="scroll"><table class="tbl res"><thead><tr><th>Место</th><th></th><th>Работа</th><th>Дошла до</th>
        <th>1 тур ✔</th><th>2 тур ✔</th><th>Финал: итог<br><small class="muted">(среднее по всем)</small></th>
        ${jurors.map((j) => `<th class="small">${esc(j.name)}</th>`).join('')}</tr></thead><tbody>
      ${sorted(c).map(({ w, f, place }) => {
        const s1 = statOf(sm, w, 1), s2 = statOf(sm, w, 2), s3 = statOf(sm, w, 3);
        return `<tr class="${place ? 'top' : ''}"><td>${f?.chair ? '⚖' : place ? medal(place) + ' ' + place : '—'}${f?.note ? `<br><small class="muted">${f.note}</small>` : ''}${f?.chair ? '<br><small class="warn-text">равные баллы — нужен выбор</small>' : f?.tied ? '<br><small class="muted">выбор председателя</small>' : ''}</td>
        <td><img class="thumb" loading="lazy" ${tsrc(w.photo1)} data-zoom="${esc(w.photo1)}" alt=""></td>
        <td><b>№${w.id} ${esc(w.title)}</b><br><span class="muted small">${esc(w.author)}${w.age ? ', ' + esc(w.age) : ''} · ${esc(nomTitles(w, st.nominations))}</span>
          <br>${stageHtml(w, R)}</td>
        <td><select data-reach="${w.id}" class="w60">${[1, 2, 3].map((x) => `<option value="${x}" ${w.reached === x ? 'selected' : ''}>${roundShort(x)}</option>`).join('')}</select></td>
        <td>${s1.votes} <span class="muted small">/ ${s1.views}👁</span></td>
        <td>${w.reached >= 2 ? `${s2.votes} <span class="muted small">/ ${s2.views}👁</span>` : ''}</td>
        <td>${w.reached >= 3 ? `<b>${fmt(f?.score)}</b> <span class="muted small">(${fmt(f?.full)}; оценок ${s3.votes})</span>` : ''}</td>
        ${jurors.map((j) => `<td>${jurorCell(j.id, w)}</td>`).join('')}</tr>`;
      }).join('')}
      </tbody></table></div></div>`).join('') || '<div class="card muted">Нет принятых работ.</div>'}`;
  el.onclick = async (e) => {
    const t = e.target.closest('[data-tie]');
    if (t) {
      const g = ties[Number(t.dataset.tie)], id = Number(t.dataset.id) || 0, r = g.rows.find((x) => x.w.id === id);
      if (!confirm(r ? `${g.place} место — ${r.w.author}, №${id}?` : 'Отменить выбор?')) return;
      t.disabled = true;
      try { await api.adminSetTie(pass, g.rows.map((x) => x.w.id), r ? [...g.chosen, id] : []); publicCache = null; toast(r ? 'Победитель выбран' : 'Выбор отменён'); reload(); }
      catch (er) { t.disabled = false; showErr(er); }
      return;
    }
    const b = e.target.closest('[data-tofinal]'); if (!b) return;
    const c = cats.find((x) => x.key === b.dataset.tofinal);
    const ids = c.works.filter((w) => w.reached < 3 && !w.dq).map((w) => w.id);
    if (!confirm(`Перевести в финал все работы категории «${c.title}» (${ids.length})?`)) return;
    try { await api.adminSetReached(pass, ids, 3); toast('Работы переведены в финал'); reload(); } catch (er) { showErr(er); }
  };
  el.onchange = async (e) => {
    const sel = e.target.closest('[data-reach]'); if (!sel) return;
    try { await api.adminSetReached(pass, [Number(sel.dataset.reach)], Number(sel.value)); toast('Сохранено'); reload(); }
    catch (er) { showErr(er); }
  };
  $('#csv').onclick = () => {
    const out = [['Категория', 'Место', 'Примечание', '№ работы', 'Название', 'Автор', 'Возраст', 'Номинация', 'Контакт', 'Дошла до тура',
      '«Проходит» в 1 туре', '«Проходит» во 2 туре', 'Итог финала (без высшей и низшей)', 'Средний по всем оценкам', 'Оценок в финале', ...jurors.flatMap((j) => [`${j.name}: 1 тур`, `${j.name}: 2 тур`, `${j.name}: финал`])]];
    cats.forEach((c) => sorted(c).forEach(({ w, f, place }) => {
      const s3 = statOf(sm, w, 3);
      out.push([c.title, f?.chair ? '' : place ?? '', [f?.note, f?.chair ? 'равные баллы — нужен выбор председателя' : f?.tied ? 'выбор председателя при равных баллах' : ''].filter(Boolean).join('; '),
        w.id, w.title, w.author, w.age, nomTitles(w, st.nominations), w.contact, w.reached,
        statOf(sm, w, 1).votes, w.reached >= 2 ? statOf(sm, w, 2).votes : '', f?.score == null ? '' : fmt(f.score), f?.full == null ? '' : fmt(f.full),
        w.reached >= 3 ? s3.votes : '', ...jurors.flatMap((j) => [1, 2, 3].map((r) => String(markOf(j.id, w, r)).replace('👁', 'открыл').replace('—', 'не открыл').replace('✔', 'проходит').replace('✖', 'не проходит')))]);
    }));
    downloadCsv(`itogi-${new Date().toISOString().slice(0, 10)}.csv`, out);
  };
}

// ---------- Настройки
function adminSettings({ pass, st, el, reload }) {
  const s = st.settings;
  const sw = (k, label, hint) => `<label class="switch"><input type="checkbox" name="${k}" ${s[k] ? 'checked' : ''}>
    <span><b>${label}</b><br><small class="muted">${hint}</small></span></label>`;
  const liveUrl = baseUrl() + '#/live';
  const embed = `<iframe src="${baseUrl()}#/live/embed" width="100%" height="900" style="border:0" loading="lazy"></iframe>`;
  el.innerHTML = `<form class="card" id="sf"><h2>Настройки конкурса</h2>
    <label>Название конкурса<input name="title" value="${esc(s.title)}" required></label>
    <label>Текст на главной странице (условия, сроки)<textarea name="intro" rows="5">${esc(s.intro)}</textarea></label>
    <div class="switches">
      ${sw('submissions_open', 'Приём работ открыт', 'Участники могут отправлять работы через сайт')}
      <label>Приём работ закрыть автоматически (дата и время по Москве; пусто — не закрывать)
        <input type="datetime-local" name="submit_until" value="${subUntil(s) ? mskLocal(subUntil(s)) : ''}"></label>
      ${subUntil(s) ? `<small class="${subOpen(s) ? 'muted' : 'warn-text'}">${subOpen(s) ? esc(untilText(s)) : 'Срок приёма прошёл — участники больше не могут отправлять работы.'}</small>` : ''}
      ${sw('jury_see_others', 'Жюри видит голоса друг друга', 'В кабинете жюри под каждой работой видно, кто из жюри как проголосовал (или балл в финале)')}
      ${sw('live_public', 'Показывать ход голосования всем', 'Страница-«зеркало»: принятые работы, голоса и выбывшие; участник может найти свою работу по имени и фамилии. Обновляется сама')}
      ${sw('blind_judging', 'Скрыть имена авторов от жюри', 'Жюри видит только работу, возраст и описание')}
      ${sw('gallery_open', 'Показывать принятые работы всем', 'Галерея на главной странице')}
      ${sw('results_public', 'Опубликовать итоги', 'На главной появятся призёры каждой категории')}
    </div>
    <button class="btn big">Сохранить</button></form>
    <div class="card"><h2>Ссылки</h2>
      <p>Страница для участников: <a href="${esc(baseUrl())}#/submit">${esc(baseUrl())}#/submit</a>
      <button class="btn ghost small" id="cpSubmit">Копировать</button></p>
      <p>Ход голосования (для всех): <a href="${esc(liveUrl)}">${esc(liveUrl)}</a>
      <button class="btn ghost small" id="cpLive">Копировать</button>
      ${s.live_public ? '' : '<br><small class="warn-text">Сейчас закрыта — включите «Показывать ход голосования всем».</small>'}</p>
      <label>Виджет для вставки на другой сайт<textarea readonly rows="2" onclick="this.select()">${esc(embed)}</textarea></label>
      ${isDemo ? '<p><button class="btn ghost danger" id="resetDemo">Сбросить демо-данные</button></p>' : ''}</div>
    <form class="card" id="pf"><h2>Пароль администратора</h2>
      <label>Новый пароль<input type="password" name="np" minlength="6" required autocomplete="new-password"></label>
      <button class="btn">Сменить пароль</button></form>`;
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const data = { title: f.title.value.trim(), intro: f.intro.value, submit_until: f.submit_until.value ? f.submit_until.value + ':00+03:00' : '' };
    ['submissions_open', 'jury_see_others', 'live_public', 'blind_judging', 'gallery_open', 'results_public'].forEach((k) => (data[k] = f[k].checked));
    try { await api.adminSaveSettings(pass, data); publicCache = null; toast('Настройки сохранены'); reload(); } catch (er) { showErr(er); }
  };
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    const np = e.target.np.value;
    try { await api.adminChangePassword(pass, np); ss.set(PASS_KEY, np); toast('Пароль изменён'); e.target.reset(); }
    catch (er) { showErr(er); }
  };
  $('#cpSubmit').onclick = () => copy(baseUrl() + '#/submit');
  $('#cpLive').onclick = () => copy(liveUrl);
  if ($('#resetDemo')) $('#resetDemo').onclick = () => { if (confirm('Сбросить все демо-данные?')) { api.resetDemo(); location.hash = '#/'; location.reload(); } };
}

route();
