import { api, isDemo, aggregate } from './api.js';

// ============================================================ утилиты
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app');
const mem = {};
const ss = { // sessionStorage, который не падает в «песочницах»
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return mem[k] ?? null; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { mem[k] = String(v); } },
  del: (k) => { try { sessionStorage.removeItem(k); } catch { delete mem[k]; } },
};
const STATUS = { pending: 'На проверке', approved: 'Принята', rejected: 'Отклонена' };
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

// Таблица мест: [{nomination, rows:[{work, avg, count, sum, place}]}]
function rankings(nominations, works, agg) {
  const m = new Map(agg.map((a) => [a.nomination_id + ':' + a.work_id, a]));
  return nominations.map((n) => {
    const rows = works.filter((w) => w.status === 'approved' && w.nominations.includes(n.id)).map((w) => {
      const a = m.get(n.id + ':' + w.id);
      return { work: w, avg: a ? Number(a.avg) : null, count: a ? Number(a.count) : 0, sum: a ? Number(a.sum) : 0 };
    });
    rows.sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1) || b.count - a.count || a.work.id - b.work.id);
    let place = 0, prev;
    rows.forEach((r, i) => { if (r.avg !== prev) place = i + 1; prev = r.avg; r.place = r.avg == null ? null : place; });
    return { nomination: n, rows };
  });
}

const workName = (w) => w.title ? `«${w.title}»` : `Работа №${w.id}`;
const medal = (p) => ({ 1: '🥇', 2: '🥈', 3: '🥉' }[p] || '');

// ============================================================ оболочка
let publicCache = null;

function shell(title, inner, { nav = true } = {}) {
  const demo = isDemo ? `<div class="demo-bar">Демо-режим: данные хранятся только в этом браузере.
    Попробуйте: <a href="#/jury/demo">кабинет жюри</a> · <a href="#/admin">администратор</a> (пароль <b>admin</b>)</div>` : '';
  app.innerHTML = `${demo}
    <header class="top"><a href="#/" class="brand">📷 ${esc(title)}</a>
      ${nav ? `<nav><a href="#/">Главная</a><a href="#/submit">Подать работу</a></nav>` : ''}</header>
    <main>${inner}</main>
    <footer><a href="#/admin">Вход для организаторов</a></footer>`;
  document.title = title;
  window.scrollTo(0, 0);
  return $('main');
}

function loading() { app.innerHTML = '<div class="loading">Загрузка…</div>'; }

async function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [page, arg] = h.split('/');
  try {
    if (page === 'submit') return await pageSubmit();
    if (page === 'jury') return await pageJury(decodeURIComponent(arg || ''));
    if (page === 'admin') return await pageAdmin(arg || 'works');
    return await pageHome();
  } catch (e) {
    shell('Конкурс', `<div class="card error-box"><h2>Что-то пошло не так</h2><p>${esc(e.message)}</p>
      <button class="btn" onclick="location.reload()">Обновить страницу</button></div>`);
    console.error(e);
  }
}
window.addEventListener('hashchange', route);

// ============================================================ главная
async function pageHome() {
  loading();
  const st = publicCache = await api.publicState();
  const s = st.settings;
  let body = `<section class="hero card"><h1>${esc(s.title)}</h1>
    ${s.intro ? `<p class="intro">${esc(s.intro)}</p>` : ''}
    ${s.submissions_open ? `<a class="btn big" href="#/submit">📤 Подать работу</a>` : `<p class="muted">Приём работ закрыт.</p>`}</section>`;

  if (s.results_public && st.results) {
    const rk = rankings(st.nominations, st.works, st.results);
    body += `<h2>Итоги конкурса</h2>` + rk.map(({ nomination, rows }) => `
      <section class="card"><h3>${esc(nomination.title)}</h3>
      <div class="podium">${rows.filter((r) => r.place && r.place <= 3).map((r) => `
        <div class="pod" data-work="${r.work.id}"><img loading="lazy" src="${esc(r.work.photo1)}" alt="">
          <div><b>${medal(r.place)} ${r.place} место</b><br>${esc(workName(r.work))}<br>
          <span class="muted">${esc(r.work.author)}${r.work.age ? ', ' + esc(r.work.age) : ''}</span></div></div>`).join('') || '<p class="muted">Пока нет оценок.</p>'}
      </div></section>`).join('');
  } else if (s.gallery_open && st.works.length) {
    body += `<h2>Работы участников</h2>
      <div class="chips" id="nomFilter"><button class="chip on" data-n="">Все (${st.works.length})</button>
      ${st.nominations.map((n) => `<button class="chip" data-n="${n.id}">${esc(n.title)}</button>`).join('')}</div>
      <div class="grid" id="gallery"></div>`;
  }
  const main = shell(s.title, body);

  const gal = $('#gallery', main);
  const drawGallery = (nid) => {
    const list = st.works.filter((w) => !nid || w.nominations.includes(nid));
    gal.innerHTML = list.map((w) => `<div class="tile" data-work="${w.id}">
      <img loading="lazy" src="${esc(w.photo1)}" alt=""><div class="tile-cap"><b>${esc(workName(w))}</b>
      <span>${esc(w.author)}${w.age ? ', ' + esc(w.age) : ''}</span></div></div>`).join('');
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
  return `<div class="photos">${[w.photo1, w.photo2].filter(Boolean).map((p) =>
      `<img src="${esc(p)}" data-zoom="${esc(p)}" alt="" title="Нажмите, чтобы увеличить">`).join('')}</div>
    <h2>${esc(workName(w))} <span class="muted small">№${w.id}</span></h2>
    <p class="muted">${showAuthor && w.author ? esc(w.author) : ''}${w.age ? (showAuthor && w.author ? ', ' : '') + 'возраст: ' + esc(w.age) : ''}</p>
    ${nn ? `<p>${nn}</p>` : ''}
    ${w.description ? `<p class="desc">${esc(w.description)}</p>` : ''}`;
}
function showWork(w, noms) { if (w) modal(workDetailsHtml(w, noms), { wide: true }); }

// ============================================================ форма работы
function workFormHtml(w, noms, { admin = false } = {}) {
  w = w || { nominations: [] };
  const photo = (i, url, req) => `
    <label class="photo-pick ${url ? 'has' : ''}">
      <input type="file" accept="image/*" name="file${i}" ${req && !url ? 'required' : ''}>
      <img class="preview" ${url ? `src="${esc(url)}"` : ''} alt="">
      <span class="ph">📷 ${i === 1 ? 'Фото 1' : 'Фото 2'}${req ? ' *' : ''}<br><small>нажмите, чтобы выбрать</small></span>
    </label>`;
  return `<form class="work-form">
    <div class="row2">
      <label>Автор (имя и фамилия) *<input name="author" required maxlength="200" value="${esc(w.author)}"></label>
      <label>Возраст<input name="age" maxlength="50" value="${esc(w.age)}" placeholder="например, 9 лет"></label>
    </div>
    <label>Контакт для связи (телефон или e-mail)<input name="contact" maxlength="300" value="${esc(w.contact)}">
      <small class="muted">Виден только организаторам</small></label>
    <label>Название работы<input name="title" maxlength="300" value="${esc(w.title)}"></label>
    <label>Описание<textarea name="description" rows="4" maxlength="5000">${esc(w.description)}</textarea></label>
    ${noms.length ? `<fieldset><legend>Номинации ${admin ? '' : '*'}</legend>
      ${noms.map((n) => `<label class="check"><input type="checkbox" name="nom" value="${n.id}" ${w.nominations.includes(n.id) ? 'checked' : ''}>
        ${esc(n.title)}${n.description ? ` <small class="muted">— ${esc(n.description)}</small>` : ''}</label>`).join('')}
    </fieldset>` : ''}
    <div class="row2 photos-pick">${photo(1, w.photo1, true)}${photo(2, w.photo2, false)}</div>
    ${admin ? `<label>Статус<select name="status">${Object.entries(STATUS).map(([k, v]) =>
      `<option value="${k}" ${(w.status || 'approved') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`
    : `<label class="check"><input type="checkbox" required> Я согласен(на) с условиями конкурса и публикацией работы</label>`}
    <div class="progress hidden"><div></div></div>
    <button class="btn big" type="submit">${admin ? 'Сохранить' : 'Отправить работу'}</button>
  </form>`;
}

function bindPhotoPreviews(form) {
  $$('.photo-pick input', form).forEach((inp) => inp.addEventListener('change', () => {
    const f = inp.files[0]; const pick = inp.closest('.photo-pick'); const img = $('.preview', pick);
    if (f) { img.src = URL.createObjectURL(f); pick.classList.add('has'); }
  }));
}

async function readWorkForm(form, existing = {}, { requireNom = false } = {}) {
  const fd = new FormData(form);
  const noms = fd.getAll('nom').map(Number);
  if (requireNom && $$('input[name=nom]', form).length && !noms.length) throw new Error('Выберите хотя бы одну номинацию');
  const bar = $('.progress', form);
  const btn = $('button[type=submit]', form);
  btn.disabled = true;
  try {
    const files = [form.file1.files[0], form.file2.files[0]];
    const urls = [existing.photo1 || null, existing.photo2 || null];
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
      author: fd.get('author').trim(), age: fd.get('age').trim(), contact: fd.get('contact').trim(),
      title: fd.get('title').trim(), description: fd.get('description').trim(),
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
  if (!s.submissions_open) {
    shell(s.title, `<div class="card"><h2>Приём работ закрыт</h2><p><a href="#/">На главную</a></p></div>`);
    return;
  }
  const main = shell(s.title, `<div class="card narrow"><h1>Подать работу</h1>
    <p class="muted">Заполните форму и прикрепите фотографии работы. Поля со звёздочкой обязательны.</p>
    ${workFormHtml(null, st.nominations)}</div>`);
  const form = $('form', main);
  bindPhotoPreviews(form);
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
async function pageJury(token) {
  loading();
  if (!token) throw new Error('Откройте личную ссылку, которую прислал организатор.');
  const st = await api.juryState(token);
  const s = st.settings;
  const max = s.max_score;
  const my = new Map(st.scores.map((x) => [x.nomination_id + ':' + x.work_id, x]));
  const noms = st.nominations;
  const worksIn = (nid) => st.works.filter((w) => w.nominations.includes(nid));
  const state = { nom: Number(ss.get('jury-nom')) || noms[0]?.id, mode: 'one', idx: {}, auto: true };
  if (!noms.find((n) => n.id === state.nom)) state.nom = noms[0]?.id;

  const main = shell(s.title, `<div class="jury-head card">
      <div><h1>Кабинет жюри</h1><p class="muted">${esc(st.juror.name)} · оценки сохраняются автоматически</p></div>
      <div class="jury-total" id="total"></div></div>
    ${s.voting_open ? '' : '<div class="card warn">Голосование сейчас закрыто — оценки можно только просматривать.</div>'}
    <div class="chips" id="noms"></div>
    <div class="toolbar"><div class="seg"><button data-mode="one">По одной</button><button data-mode="grid">Все работы</button></div>
      <label class="check small"><input type="checkbox" id="auto" checked> переходить к следующей после оценки</label></div>
    <div id="pane"></div>`, { nav: false });

  const doneCount = (nid) => worksIn(nid).filter((w) => my.has(nid + ':' + w.id)).length;
  function drawHead() {
    const total = noms.reduce((a, n) => a + worksIn(n.id).length, 0);
    const done = noms.reduce((a, n) => a + doneCount(n.id), 0);
    $('#total').innerHTML = `<b>${done}</b> из ${total}<div class="bar"><div style="width:${total ? (done / total) * 100 : 0}%"></div></div>`;
    $('#noms').innerHTML = noms.map((n) => {
      const all = worksIn(n.id).length, d = doneCount(n.id);
      return `<button class="chip ${n.id === state.nom ? 'on' : ''} ${all && d === all ? 'done' : ''}" data-n="${n.id}">
        ${esc(n.title)} <small>${d}/${all}</small></button>`;
    }).join('') || '<p class="muted">Номинации ещё не созданы.</p>';
    $$('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  }

  function drawPane() {
    drawHead();
    const pane = $('#pane');
    const list = worksIn(state.nom);
    if (!list.length) { pane.innerHTML = '<div class="card muted">В этой номинации пока нет работ.</div>'; return; }
    if (state.mode === 'grid') {
      pane.innerHTML = `<div class="grid">${list.map((w, i) => {
        const sc = my.get(state.nom + ':' + w.id);
        return `<div class="tile ${sc ? 'scored' : ''}" data-i="${i}"><img loading="lazy" src="${esc(w.photo1)}" alt="">
          <span class="badge">${sc ? sc.score : '—'}</span>
          <div class="tile-cap"><b>№${w.id} ${esc(w.title || '')}</b></div></div>`;
      }).join('')}</div>`;
      pane.onclick = (e) => {
        const t = e.target.closest('[data-i]'); if (!t) return;
        state.idx[state.nom] = Number(t.dataset.i); state.mode = 'one'; drawPane();
      };
      return;
    }
    pane.onclick = null;
    let i = state.idx[state.nom];
    if (i == null) { i = list.findIndex((w) => !my.has(state.nom + ':' + w.id)); if (i < 0) i = 0; }
    i = Math.max(0, Math.min(i, list.length - 1));
    state.idx[state.nom] = i;
    const w = list[i];
    const cur = my.get(state.nom + ':' + w.id);
    const nomTitle = noms.find((n) => n.id === state.nom)?.title;
    pane.innerHTML = `<div class="card jury-card">
      <div class="jury-nav"><button class="btn ghost" id="prev" ${i === 0 ? 'disabled' : ''}>← Назад</button>
        <span><b>${i + 1}</b> / ${list.length}</span>
        <button class="btn ghost" id="next" ${i === list.length - 1 ? 'disabled' : ''}>Далее →</button></div>
      ${workDetailsHtml(w, noms, { showAuthor: !s.blind_judging })}
      <div class="score-box"><div class="score-title">Ваша оценка в номинации «${esc(nomTitle)}»:</div>
        <div class="scores">${Array.from({ length: max }, (_, k) => k + 1).map((v) =>
          `<button class="sc ${cur?.score === v ? 'on' : ''}" data-v="${v}" ${s.voting_open ? '' : 'disabled'}>${v}</button>`).join('')}</div>
        <textarea id="comment" rows="2" placeholder="Комментарий (необязательно)" ${s.voting_open ? '' : 'disabled'}>${esc(cur?.comment || '')}</textarea>
        <div class="row-btns">
          ${cur && s.voting_open ? '<button class="btn ghost small" id="clear">Сбросить оценку</button>' : '<span></span>'}
          <button class="btn ghost small" id="nextUnscored">К следующей неоценённой ⏭</button></div>
      </div></div>`;

    const go = (d) => { state.idx[state.nom] = i + d; drawPane(); };
    $('#prev').onclick = () => go(-1);
    $('#next').onclick = () => go(1);
    $('#nextUnscored').onclick = () => {
      const order = [...list.slice(i + 1), ...list.slice(0, i + 1)];
      const nxt = order.find((x) => !my.has(state.nom + ':' + x.id));
      if (!nxt) {
        const other = noms.find((n) => doneCount(n.id) < worksIn(n.id).length);
        if (other) { toast(`В этой номинации всё оценено. Переходим в «${other.title}»`); state.nom = other.id; delete state.idx[other.id]; drawPane(); }
        else toast('🎉 Вы оценили все работы во всех номинациях. Спасибо!');
        return;
      }
      state.idx[state.nom] = list.indexOf(nxt); drawPane();
    };
    const save = async (score) => {
      const comment = $('#comment').value.trim();
      try {
        await api.juryScore(token, w.id, state.nom, score, comment);
        const k = state.nom + ':' + w.id;
        if (score == null) my.delete(k); else my.set(k, { work_id: w.id, nomination_id: state.nom, score, comment });
        return true;
      } catch (e) { showErr(e); return false; }
    };
    $$('.sc', pane).forEach((b) => (b.onclick = async () => {
      const v = Number(b.dataset.v);
      $$('.sc', pane).forEach((x) => x.classList.toggle('on', x === b));
      if (!(await save(v))) return drawPane();
      toast(`Оценка ${v} сохранена`);
      drawHead();
      if (state.auto && i < list.length - 1) setTimeout(() => { if (state.idx[state.nom] === i) go(1); }, 350);
      else if (state.auto) setTimeout(() => $('#nextUnscored')?.click(), 350);
    }));
    $('#comment').onchange = async () => { const c = my.get(state.nom + ':' + w.id); if (c && await save(c.score)) toast('Комментарий сохранён'); };
    if ($('#clear')) $('#clear').onclick = async () => { if (await save(null)) drawPane(); };
  }

  $('#noms').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    state.nom = Number(b.dataset.n); ss.set('jury-nom', state.nom); drawPane();
  };
  $('.seg').onclick = (e) => { const b = e.target.closest('button'); if (b) { state.mode = b.dataset.mode; drawPane(); } };
  $('#auto').onchange = (e) => (state.auto = e.target.checked);
  document.onkeydown = (e) => {
    if (!location.hash.startsWith('#/jury') || state.mode !== 'one' || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || $('.lightbox,.modal-bg')) return;
    if (e.key === 'ArrowLeft') $('#prev')?.click();
    if (e.key === 'ArrowRight') $('#next')?.click();
    const n = e.key === '0' ? 10 : Number(e.key);
    if (n >= 1 && n <= max) $(`.sc[data-v="${n}"]`)?.click();
  };
  drawPane();
}

// ============================================================ администратор
const PASS_KEY = 'konkurs-admin-pass';
const TABS = { works: 'Работы', import: 'Загрузка пачкой', noms: 'Номинации', jury: 'Жюри', results: 'Итоги', settings: 'Настройки' };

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
  const pending = st.works.filter((w) => w.status === 'pending').length;
  const main = shell(st.settings.title + ' — управление', `
    <div class="admin-tabs">${Object.entries(TABS).map(([k, v]) =>
      `<a href="#/admin/${k}" class="${k === tab ? 'on' : ''}">${v}${k === 'works' && pending ? ` <span class="pill">${pending}</span>` : ''}</a>`).join('')}
      <button class="btn ghost small" id="logout">Выйти</button></div>
    <div id="tab"></div>`);
  $('#logout').onclick = () => { ss.del(PASS_KEY); location.hash = '#/'; };
  const ctx = { pass, st, el: $('#tab', main), reload: () => pageAdmin(tab) };
  ({ works: adminWorks, import: adminImport, noms: adminNoms, jury: adminJury, results: adminResults, settings: adminSettings })[tab](ctx);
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
  const f = { status: ss.get('aw-status') || '', nom: '', q: '' };
  const nomTitle = (id) => st.nominations.find((n) => n.id === id)?.title || '?';
  el.innerHTML = `<div class="toolbar wrap">
      <button class="btn" id="add">＋ Добавить работу</button>
      <select id="fs"><option value="">Все статусы</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <select id="fn"><option value="">Все номинации</option><option value="-1">Без номинации</option>
        ${st.nominations.map((n) => `<option value="${n.id}">${esc(n.title)}</option>`).join('')}</select>
      <input id="fq" type="search" placeholder="Поиск: автор, название, №">
      <button class="btn ghost" id="approveAll">✔ Принять все на проверке</button>
    </div><p class="muted" id="cnt"></p><div id="list" class="wlist"></div>`;
  $('#fs').value = f.status;

  const draw = () => {
    const q = f.q.toLowerCase();
    const list = st.works.filter((w) => (!f.status || w.status === f.status)
      && (!f.nom || (f.nom === '-1' ? !w.nominations.length : w.nominations.includes(Number(f.nom))))
      && (!q || `${w.id} ${w.author} ${w.title} ${w.contact}`.toLowerCase().includes(q)));
    $('#cnt').textContent = `Показано работ: ${list.length} из ${st.works.length}`;
    $('#list').innerHTML = list.map((w) => `<div class="wrow st-${w.status}" data-id="${w.id}">
      <img loading="lazy" src="${esc(w.photo1)}" data-zoom="${esc(w.photo1)}" alt="">
      ${w.photo2 ? `<img loading="lazy" src="${esc(w.photo2)}" data-zoom="${esc(w.photo2)}" alt="">` : '<span class="noimg">нет 2-го фото</span>'}
      <div class="winfo"><b>№${w.id} ${esc(w.title || 'без названия')}</b>
        <span>${esc(w.author)}${w.age ? ', ' + esc(w.age) : ''}${w.contact ? ' · ' + esc(w.contact) : ''}</span>
        <span>${w.nominations.map((n) => `<span class="tag">${esc(nomTitle(n))}</span>`).join(' ') || '<span class="tag warn">нет номинации</span>'}</span></div>
      <div class="wact"><span class="status">${STATUS[w.status]}</span>
        ${w.status !== 'approved' ? '<button class="btn small" data-a="approved">Принять</button>' : ''}
        ${w.status !== 'rejected' ? '<button class="btn ghost small" data-a="rejected">Отклонить</button>' : ''}
        <button class="btn ghost small" data-a="edit">Изменить</button>
        <button class="btn ghost small danger" data-a="del">Удалить</button></div></div>`).join('') || '<p class="muted">Нет работ.</p>';
  };
  draw();
  $('#fs').onchange = (e) => { f.status = e.target.value; ss.set('aw-status', f.status); draw(); };
  $('#fn').onchange = (e) => { f.nom = e.target.value; draw(); };
  $('#fq').oninput = (e) => { f.q = e.target.value; draw(); };
  $('#add').onclick = () => editWork(null);
  $('#approveAll').onclick = async () => {
    const ids = st.works.filter((w) => w.status === 'pending').map((w) => w.id);
    if (!ids.length) return toast('Нет работ на проверке');
    if (!confirm(`Принять все работы на проверке (${ids.length})?`)) return;
    try { await api.adminSetStatus(pass, ids, 'approved'); toast('Готово'); reload(); } catch (e) { showErr(e); }
  };
  $('#list').onclick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const id = Number(b.closest('[data-id]').dataset.id);
    const w = st.works.find((x) => x.id === id);
    try {
      if (b.dataset.a === 'edit') return editWork(w);
      if (b.dataset.a === 'del') {
        if (!confirm(`Удалить работу №${id} вместе с оценками?`)) return;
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
    const m = modal(`<h2>${w ? 'Работа №' + w.id : 'Новая работа'}</h2>${workFormHtml(w, st.nominations, { admin: true })}`, { wide: true });
    const form = $('form', m.el);
    bindPhotoPreviews(form);
    $$('[required]', form).forEach((x) => x.name?.startsWith('file') && w && x.removeAttribute('required'));
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const data = await readWorkForm(form, w || {});
        if (!data.photo1) throw new Error('Добавьте фотографию');
        await api.adminSaveWork(pass, data);
        m.close(); toast('Сохранено'); reload();
      } catch (er) { showErr(er); }
    };
  }
}

// ---------- Загрузка пачкой
function adminImport({ pass, st, el, reload }) {
  el.innerHTML = `<div class="card">
    <h2>Загрузка многих работ сразу</h2>
    <p>Удобно, если работы уже собраны (например, пришли по почте или в мессенджер).</p>
    <ol class="steps">
      <li>Переименуйте фото так, чтобы в начале имени был <b>номер работы</b>: <code>1_1.jpg</code>, <code>1_2.jpg</code>, <code>2_1.jpg</code>, <code>2_2.jpg</code>… (подойдёт и <code>001-а.jpg</code>, <code>001-б.jpg</code>).</li>
      <li>Необязательно: таблица (Excel → «Сохранить как CSV») с колонками
        <code>номер; автор; возраст; название; описание; номинации; контакт</code>.
        Номинации пишите через запятую или «|». Новые номинации создадутся сами.
        <a href="#" id="tpl">Скачать образец таблицы</a></li>
      <li>Выберите файлы ниже и нажмите «Загрузить». Работы сразу получат статус «Принята».</li>
    </ol>
    <label>Таблица CSV (необязательно)<input type="file" id="csv" accept=".csv,.txt,text/csv"></label>
    <label>Фотографии (можно выбрать сразу все)<input type="file" id="pics" accept="image/*" multiple></label>
    <div id="preview" class="muted"></div>
    <div class="progress hidden" id="ip"><div></div></div>
    <button class="btn big" id="go" disabled>Загрузить</button>
    <pre id="log" class="log hidden"></pre></div>`;

  $('#tpl').onclick = (e) => {
    e.preventDefault();
    downloadCsv('obrazec.csv', [['номер', 'автор', 'возраст', 'название', 'описание', 'номинации', 'контакт'],
      ['1', 'Иванова Мария', '9 лет', 'Летний луг', 'Рисунок гуашью', st.nominations[0]?.title || 'Природа', '+7 900 000-00-00']]);
  };

  let plan = [];
  async function build() {
    const files = [...$('#pics').files];
    const groups = new Map();
    const bad = [];
    for (const f of files) {
      const m = f.name.match(/^\s*0*(\d+)/);
      if (!m) { bad.push(f.name); continue; }
      const n = Number(m[1]);
      if (!groups.has(n)) groups.set(n, []);
      groups.get(n).push(f);
    }
    groups.forEach((g) => g.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true })));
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
        title: col(['назв']), desc: col(['опис']), noms: col(['номин']), contact: col(['контакт', 'телефон', 'почта', 'e-mail', 'email']) };
      if (c.num < 0) throw new Error('В таблице нет колонки «номер»');
      rows = all.slice(1).map((r) => ({
        num: Number(String(r[c.num] || '').replace(/\D/g, '')), author: r[c.author]?.trim() || '', age: r[c.age]?.trim() || '',
        title: r[c.title]?.trim() || '', description: r[c.desc]?.trim() || '', contact: r[c.contact]?.trim() || '',
        noms: (r[c.noms] || '').split(/[|,;]/).map((x) => x.trim()).filter(Boolean),
      })).filter((r) => r.num);
    }
    const byNum = new Map(rows.map((r) => [r.num, r]));
    const nums = [...new Set([...groups.keys(), ...byNum.keys()])].sort((a, b) => a - b);
    plan = nums.map((n) => ({ num: n, row: byNum.get(n) || { author: '', noms: [] }, files: groups.get(n) || [] }));
    const noPhoto = plan.filter((p) => !p.files.length).map((p) => p.num);
    const many = plan.filter((p) => p.files.length > 2).map((p) => p.num);
    $('#preview').innerHTML = plan.length ? `Будет загружено работ: <b>${plan.filter((p) => p.files.length).length}</b>
      (фото: ${files.length - bad.length}${rows.length ? `, строк в таблице: ${rows.length}` : ''}).
      ${noPhoto.length ? `<br><span class="error">Нет фото для номеров: ${noPhoto.join(', ')} — пропустим.</span>` : ''}
      ${many.length ? `<br>Больше двух фото у номеров ${many.join(', ')} — возьмём первые два.` : ''}
      ${bad.length ? `<br><span class="error">Имя файла не начинается с номера: ${esc(bad.slice(0, 10).join(', '))}${bad.length > 10 ? '…' : ''}</span>` : ''}` : '';
    $('#go').disabled = !plan.some((p) => p.files.length);
  }
  $('#pics').onchange = () => build().catch(showErr);
  $('#csv').onchange = () => build().catch(showErr);

  $('#go').onclick = async () => {
    const todo = plan.filter((p) => p.files.length);
    if (!confirm(`Загрузить ${todo.length} работ?`)) return;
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
          title: p.row.title, description: p.row.description, photo1: urls[0], photo2: urls[1] || null, status: 'approved', nominations: ids });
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

// ---------- Номинации
function adminNoms({ pass, st, el, reload }) {
  const count = (id) => st.works.filter((w) => w.nominations.includes(id) && w.status === 'approved').length;
  el.innerHTML = `<div class="card"><h2>Номинации</h2>
    <p class="muted">Участник при подаче выбирает номинации сам; вы можете поменять их в карточке работы.</p>
    <table class="tbl"><thead><tr><th>Порядок</th><th>Название</th><th>Пояснение</th><th>Работ</th><th></th></tr></thead><tbody>
    ${st.nominations.map((n) => `<tr data-id="${n.id}"><td><input type="number" class="w60" name="sort" value="${n.sort}"></td>
      <td><input name="title" value="${esc(n.title)}"></td><td><input name="description" value="${esc(n.description)}"></td>
      <td>${count(n.id)}</td><td class="nowrap"><button class="btn small" data-a="save">Сохранить</button>
      <button class="btn ghost small danger" data-a="del">Удалить</button></td></tr>`).join('')}
    <tr class="new"><td><input type="number" class="w60" name="sort" value="${st.nominations.length + 1}"></td>
      <td><input name="title" placeholder="Новая номинация"></td><td><input name="description" placeholder="Пояснение (необязательно)"></td>
      <td></td><td><button class="btn small" data-a="save">＋ Добавить</button></td></tr>
    </tbody></table></div>`;
  el.onclick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const tr = b.closest('tr');
    const id = tr.dataset.id ? Number(tr.dataset.id) : null;
    try {
      if (b.dataset.a === 'del') {
        if (!confirm('Удалить номинацию? Оценки жюри в ней тоже удалятся.')) return;
        await api.adminDeleteNomination(pass, id);
      } else {
        await api.adminSaveNomination(pass, { id, title: $('[name=title]', tr).value, description: $('[name=description]', tr).value,
          sort: Number($('[name=sort]', tr).value) || 0 });
      }
      toast('Сохранено'); reload();
    } catch (er) { showErr(er); }
  };
}

// ---------- Жюри
function adminJury({ pass, st, el, reload }) {
  const approved = st.works.filter((w) => w.status === 'approved');
  const need = approved.reduce((a, w) => a + w.nominations.length, 0);
  const done = (jid) => st.scores.filter((s) => s.juror_id === jid && approved.some((w) => w.id === s.work_id && w.nominations.includes(s.nomination_id))).length;
  el.innerHTML = `<div class="card"><h2>Члены жюри</h2>
    <p>Каждому члену жюри — <b>личная ссылка</b>. Ни регистрации, ни паролей: открыл ссылку — и оценивает.
    Отправьте ссылку в мессенджер. Не публикуйте её в общих чатах.</p>
    ${st.settings.voting_open ? '<p class="ok-text">Голосование открыто.</p>' : '<p class="warn-text">Голосование закрыто — включите его во вкладке «Настройки», когда работы будут готовы.</p>'}
    <form id="addj" class="toolbar"><input name="n" placeholder="Имя члена жюри, например: о. Николай" required>
      <button class="btn">＋ Добавить</button></form>
    <table class="tbl"><thead><tr><th>Имя</th><th>Оценено</th><th>Ссылка</th><th></th></tr></thead><tbody>
    ${st.jurors.map((j) => { const d = done(j.id); return `<tr data-id="${j.id}" data-t="${esc(j.token)}"><td>${esc(j.name)}</td>
      <td class="nowrap">${d} / ${need}<div class="bar"><div style="width:${need ? (d / need) * 100 : 0}%"></div></div></td>
      <td><input readonly value="${esc(juryLink(j.token))}" onclick="this.select()"></td>
      <td class="nowrap"><button class="btn small" data-a="copy">Копировать</button>
      ${navigator.share ? '<button class="btn ghost small" data-a="share">Отправить</button>' : ''}
      <a class="btn ghost small" href="${esc(juryLink(j.token))}" target="_blank">Открыть</a>
      <button class="btn ghost small danger" data-a="del">Удалить</button></td></tr>`; }).join('') || '<tr><td colspan="4" class="muted">Пока никого нет.</td></tr>'}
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
    if (b.dataset.a === 'share') return navigator.share({ title: 'Ссылка для жюри', text: 'Ваша личная ссылка для оценки работ:', url: link }).catch(() => {});
    if (b.dataset.a === 'del') {
      if (!confirm('Удалить члена жюри? Все его оценки тоже удалятся.')) return;
      try { await api.adminDeleteJuror(pass, Number(tr.dataset.id)); reload(); } catch (er) { showErr(er); }
    }
  };
}

// ---------- Итоги
function adminResults({ st, el }) {
  const rk = rankings(st.nominations, st.works, aggregate(st.scores));
  const jurors = st.jurors;
  const scoreOf = (jid, wid, nid) => st.scores.find((s) => s.juror_id === jid && s.work_id === wid && s.nomination_id === nid);
  el.innerHTML = `<div class="toolbar"><button class="btn" id="csv">⬇ Скачать таблицу (Excel)</button>
    <span class="muted">Место считается по среднему баллу. При равенстве выше та работа, у которой больше оценок.</span></div>
    ${rk.map(({ nomination, rows }) => `<div class="card"><h2>${esc(nomination.title)} <span class="muted small">${rows.length} работ</span></h2>
      <div class="scroll"><table class="tbl res"><thead><tr><th>Место</th><th></th><th>Работа</th><th>Средний</th><th>Оценок</th>
        ${jurors.map((j) => `<th class="small">${esc(j.name)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((r) => `<tr class="${r.place && r.place <= 3 ? 'top' : ''}"><td>${r.place ? medal(r.place) + ' ' + r.place : '—'}</td>
        <td><img class="thumb" loading="lazy" src="${esc(r.work.photo1)}" data-zoom="${esc(r.work.photo1)}" alt=""></td>
        <td><b>№${r.work.id} ${esc(r.work.title)}</b><br><span class="muted small">${esc(r.work.author)}${r.work.age ? ', ' + esc(r.work.age) : ''}</span></td>
        <td><b>${r.avg ?? '—'}</b></td><td>${r.count} / ${jurors.length}</td>
        ${jurors.map((j) => { const s = scoreOf(j.id, r.work.id, nomination.id); return `<td title="${esc(s?.comment || '')}">${s ? s.score + (s.comment ? ' 💬' : '') : ''}</td>`; }).join('')}
      </tr>`).join('') || `<tr><td colspan="${5 + jurors.length}" class="muted">Нет принятых работ.</td></tr>`}
      </tbody></table></div></div>`).join('') || '<div class="card muted">Создайте номинации.</div>'}`;
  $('#csv').onclick = () => {
    const out = [['Номинация', 'Место', '№ работы', 'Название', 'Автор', 'Возраст', 'Контакт', 'Средний балл', 'Оценок',
      ...jurors.map((j) => j.name), 'Комментарии']];
    rk.forEach(({ nomination, rows }) => rows.forEach((r) => {
      const ss = jurors.map((j) => scoreOf(j.id, r.work.id, nomination.id));
      out.push([nomination.title, r.place ?? '', r.work.id, r.work.title, r.work.author, r.work.age, r.work.contact,
        r.avg == null ? '' : String(r.avg).replace('.', ','), r.count, ...ss.map((s) => s?.score ?? ''),
        ss.map((s, i) => s?.comment ? `${jurors[i].name}: ${s.comment}` : '').filter(Boolean).join(' | ')]);
    }));
    downloadCsv(`itogi-${new Date().toISOString().slice(0, 10)}.csv`, out);
  };
}

// ---------- Настройки
function adminSettings({ pass, st, el, reload }) {
  const s = st.settings;
  const sw = (k, label, hint) => `<label class="switch"><input type="checkbox" name="${k}" ${s[k] ? 'checked' : ''}>
    <span><b>${label}</b><br><small class="muted">${hint}</small></span></label>`;
  el.innerHTML = `<form class="card" id="sf"><h2>Настройки конкурса</h2>
    <label>Название конкурса<input name="title" value="${esc(s.title)}" required></label>
    <label>Текст на главной странице (условия, сроки)<textarea name="intro" rows="5">${esc(s.intro)}</textarea></label>
    <div class="switches">
      ${sw('submissions_open', 'Приём работ открыт', 'Участники могут отправлять работы через сайт')}
      ${sw('voting_open', 'Голосование жюри открыто', 'Жюри может ставить и менять оценки')}
      ${sw('blind_judging', 'Скрыть имена авторов от жюри', 'Жюри видит только работу, возраст и описание')}
      ${sw('gallery_open', 'Показывать принятые работы всем', 'Галерея на главной странице')}
      ${sw('results_public', 'Опубликовать итоги', 'На главной появятся победители каждой номинации')}
    </div>
    <label>Шкала оценок: от 1 до <input type="number" name="max_score" min="3" max="100" class="w60" value="${s.max_score}"></label>
    <button class="btn big">Сохранить</button></form>
    <form class="card" id="pf"><h2>Пароль администратора</h2>
      <label>Новый пароль<input type="password" name="np" minlength="6" required></label>
      <button class="btn">Сменить пароль</button></form>
    <div class="card"><h2>Ссылки</h2>
      <p>Страница для участников: <a href="${esc(baseUrl())}#/submit">${esc(baseUrl())}#/submit</a>
      <button class="btn ghost small" id="cpSubmit">Копировать</button></p>
      ${isDemo ? '<p><button class="btn ghost danger" id="resetDemo">Сбросить демо-данные</button></p>' : ''}</div>`;
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const data = { title: f.title.value.trim(), intro: f.intro.value, max_score: Number(f.max_score.value) || 10 };
    ['submissions_open', 'voting_open', 'blind_judging', 'gallery_open', 'results_public'].forEach((k) => (data[k] = f[k].checked));
    try { await api.adminSaveSettings(pass, data); publicCache = null; toast('Настройки сохранены'); reload(); } catch (er) { showErr(er); }
  };
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    const np = e.target.np.value;
    try { await api.adminChangePassword(pass, np); ss.set(PASS_KEY, np); toast('Пароль изменён'); e.target.reset(); }
    catch (er) { showErr(er); }
  };
  $('#cpSubmit').onclick = () => copy(baseUrl() + '#/submit');
  if ($('#resetDemo')) $('#resetDemo').onclick = () => { if (confirm('Сбросить все демо-данные?')) { api.resetDemo();  location.hash = '#/'; location.reload(); } };
}

route();
