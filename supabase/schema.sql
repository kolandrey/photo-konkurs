-- =====================================================================
--  Конкурс работ: схема базы данных для Supabase (версия 2: туры)
--  Выполните ВЕСЬ этот файл: Supabase → SQL Editor → New query
--  → вставить → Run.
--
--  Первый запуск: замените пароль администратора в строке
--  с надписью  СМЕНИТЕ_ПАРОЛЬ  (её потом можно поменять в приложении).
--
--  Повторный запуск (обновление сайта) безопасен: работы, жюри и пароль
--  сохраняются, пароль в этом файле менять НЕ нужно.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- Таблицы ----------

create table if not exists settings (
  id               int primary key default 1 check (id = 1),
  title            text    not null default 'Фотоконкурс «Связь времён»',
  intro            text    not null default '',
  submissions_open boolean not null default true,   -- приём работ открыт
  voting_open      boolean not null default false,  -- текущий тур открыт для жюри
  gallery_open     boolean not null default false,  -- принятые работы видны всем
  results_public   boolean not null default false,  -- итоги видны всем
  blind_judging    boolean not null default true,   -- жюри не видит имя автора
  max_score        int     not null default 10 check (max_score between 3 and 100)
);
-- поля версии 2 (добавятся и в уже созданную базу)
alter table settings add column if not exists round       int     not null default 0;     -- 0 не начат, 1–3 тур, 4 завершён
alter table settings add column if not exists round_date  date;                           -- дата текущего тура (необязательно)
alter table settings add column if not exists submit_until timestamptz;                    -- приём работ закрывается сам в это время
alter table settings add column if not exists time_limit  boolean not null default false; -- true = голосовать только в часы ниже
alter table settings add column if not exists vote_from   int     not null default 8;     -- с (час, МСК)
alter table settings add column if not exists vote_to     int     not null default 20;    -- до (час, МСК)
alter table settings add column if not exists pass1       int     not null default 0;     -- «проходит» для выхода во 2 тур (0 = большинство жюри)
alter table settings add column if not exists pass2       int     not null default 0;     -- голосов «1» для выхода в финал (0 = большинство жюри)
alter table settings add column if not exists live_public boolean not null default false; -- открыта страница «Ход голосования»
alter table settings add column if not exists jury_see_others boolean not null default true; -- жюри видит голоса друг друга
alter table settings add column if not exists age_groups  text    not null
  default E'Дошкольники\nШкольники\nВзрослые\nСемейная работа';
insert into settings default values on conflict do nothing;

create table if not exists admin_secret (
  id   int primary key default 1 check (id = 1),
  hash text not null
);
insert into admin_secret (hash)
values (extensions.crypt('СМЕНИТЕ_ПАРОЛЬ', extensions.gen_salt('bf')))
on conflict do nothing;

create table if not exists nominations (
  id          bigserial primary key,
  title       text not null,
  description text not null default '',
  sort        int  not null default 0
);
-- номинации по умолчанию (только если их ещё нет)
insert into nominations (title, sort)
select t, s from (values ('Город и село', 1), ('Храмы', 2)) v(t, s)
where not exists (select 1 from nominations);

create table if not exists works (
  id          bigserial primary key,
  author      text not null,
  age         text not null default '',
  title       text not null default '',
  description text not null default '',
  photo1      text not null,
  photo2      text,
  status      text not null default 'pending'
              check (status in ('pending', 'approved', 'rejected')),
  created_at  timestamptz not null default now()
);
alter table works add column if not exists age_group text not null default '';
alter table works add column if not exists reached   int  not null default 1;  -- до какого тура дошла работа
alter table works add column if not exists dq         boolean not null default false; -- «Д»: дисквалифицирована администратором
alter table works add column if not exists incomplete boolean not null default false; -- «Неполные данные» (видно только администратору)

-- контакты держим отдельно: их видит только администратор
create table if not exists work_contacts (
  work_id bigint primary key references works on delete cascade,
  contact text not null default ''
);

create table if not exists work_nominations (
  work_id       bigint references works       on delete cascade,
  nomination_id bigint references nominations on delete cascade,
  primary key (work_id, nomination_id)
);

create table if not exists jurors (
  id         bigserial primary key,
  name       text not null,
  token      uuid not null default gen_random_uuid() unique,
  created_at timestamptz not null default now()
);

-- Голоса жюри. Строка есть = член жюри открыл работу в этом туре («лайк»).
-- value: 1 и 2 тур — 1 («проходит дальше») или пусто; финал — балл.
create table if not exists votes (
  juror_id   bigint references jurors on delete cascade,
  work_id    bigint references works  on delete cascade,
  round      int  not null check (round between 1 and 3),
  value      int,
  updated_at timestamptz not null default now(),
  primary key (juror_id, work_id, round)
);
alter table votes add column if not exists comment text not null default ''; -- комментарий члена жюри


-- оценки версии 1 больше не используются
drop function if exists jury_score(text, bigint, bigint, int, text);
drop table if exists scores;

-- Прямой доступ к таблицам закрыт. Всё идёт через функции ниже.
alter table settings         enable row level security;
alter table admin_secret     enable row level security;
alter table nominations      enable row level security;
alter table works            enable row level security;
alter table work_contacts    enable row level security;
alter table work_nominations enable row level security;
alter table jurors           enable row level security;
alter table votes            enable row level security;

-- ---------- Хранилище фотографий ----------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "photos upload" on storage.objects;
create policy "photos upload" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'photos');

-- ---------- Старые версии функций (сменились параметры) ----------

drop function if exists submit_work(text, text, text, text, text, text, text, bigint[]);
drop function if exists admin_save_work(text, bigint, text, text, text, text, text, text, text, text, bigint[]);

-- ---------- Вспомогательные (внутренние) функции ----------

create or replace function _check_admin(p_pass text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from admin_secret where hash = crypt(coalesce(p_pass, ''), hash)) then
    perform pg_sleep(1);
    raise exception 'Неверный пароль администратора';
  end if;
end $$;

create or replace function _juror(p_token text) returns jurors
language plpgsql security definer set search_path = public as $$
declare j jurors;
begin
  select * into j from jurors where token::text = p_token;
  if j.id is null then
    raise exception 'Ссылка члена жюри недействительна. Обратитесь к организатору.';
  end if;
  return j;
end $$;

-- Почему сейчас нельзя голосовать (null = можно).
create or replace function _vote_block(s settings) returns text
language plpgsql stable security definer set search_path = public as $$
declare t timestamp := now() at time zone 'Europe/Moscow';
begin
  if s.round < 1 then return 'Голосование ещё не началось'; end if;
  if s.round > 3 then return 'Голосование завершено'; end if;
  if not s.voting_open then return 'Голосование ' || s.round || ' тура сейчас закрыто'; end if;
  if s.time_limit then
    if s.round_date is not null and t::date <> s.round_date then
      return s.round || ' тур проходит ' || to_char(s.round_date, 'DD.MM.YYYY')
             || ' с ' || s.vote_from || ':00 до ' || s.vote_to || ':00 по Москве';
    end if;
    if extract(hour from t) < s.vote_from or extract(hour from t) >= s.vote_to then
      return 'Голосование идёт с ' || s.vote_from || ':00 до ' || s.vote_to || ':00 по Москве';
    end if;
  end if;
  return null;
end $$;

-- Все члены жюри проголосовали по всем работам текущего тура?
-- 1 тур и финал — у каждой работы есть решение/оценка; 2 тур — каждая работа просмотрена.
create or replace function _round_done(s settings) returns boolean
language sql stable security definer set search_path = public as $$
  select s.round between 1 and 3
    and exists (select 1 from jurors)
    and exists (select 1 from works w where w.status = 'approved' and not w.dq and w.reached >= s.round)
    and not exists (
      select 1 from jurors j cross join works w
      where w.status = 'approved' and not w.dq and w.reached >= s.round
        and not exists (select 1 from votes v where v.juror_id = j.id and v.work_id = w.id and v.round = s.round
                        and (s.round = 2 or v.value is not null)));
$$;

-- Когда проголосовали все — голосование тура закрывается само.
create or replace function _auto_close() returns void
language plpgsql security definer set search_path = public as $$
declare s settings;
begin
  select * into s from settings where id = 1;
  if s.voting_open and _round_done(s) then update settings set voting_open = false where id = 1; end if;
end $$;

-- Сколько голосов «1» нужно, чтобы пройти дальше из тура p_round.
create or replace function _threshold(s settings, p_round int) returns int
language sql stable security definer set search_path = public as $$
  select case when (case when p_round = 1 then s.pass1 else s.pass2 end) > 0
              then (case when p_round = 1 then s.pass1 else s.pass2 end)
              else (select count(*)::int / 2 + 1 from jurors) end;
$$;

create or replace function _works_json(p_all boolean, p_contacts boolean, p_hide_author boolean, p_min_reached int)
returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
    'id', w.id,
    'author', case when p_hide_author then null else w.author end,
    'age', w.age,
    'age_group', w.age_group,
    'reached', w.reached,
    'dq', w.dq,
    'incomplete', case when p_contacts then w.incomplete end,
    'contact', case when p_contacts then c.contact end,
    'title', w.title,
    'description', w.description,
    'photo1', w.photo1,
    'photo2', w.photo2,
    'status', w.status,
    'created_at', w.created_at,
    'nominations', coalesce((select json_agg(wn.nomination_id order by wn.nomination_id)
                             from work_nominations wn where wn.work_id = w.id), '[]'::json)
  ) order by w.id), '[]'::json)
  from works w left join work_contacts c on c.work_id = w.id
  where (p_all or w.status = 'approved') and w.reached >= p_min_reached;
$$;

-- Сводка голосов: [{work_id, round, votes, avg, views, no, scores}]; scores — оценки финала без имён жюри
create or replace function _stats_json() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(x), '[]'::json) from (
    select v.work_id, v.round, count(nullif(v.value, 0))::int as votes,
           round(avg(nullif(v.value, 0))::numeric, 2) as avg, count(*)::int as views,
           count(*) filter (where v.value = 0)::int as no,
           case when v.round = 3 then coalesce(json_agg(v.value order by v.value desc) filter (where v.value > 0), '[]'::json) end as scores
    from votes v join works w on w.id = v.work_id
    where w.status = 'approved'
    group by v.work_id, v.round) x;
$$;

create or replace function _nominations_json() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(n order by n.sort, n.id), '[]'::json) from nominations n;
$$;

create or replace function _set_nominations(p_work bigint, p_noms bigint[]) returns void
language sql security definer set search_path = public as $$
  delete from work_nominations where work_id = p_work;
  insert into work_nominations (work_id, nomination_id)
  select p_work, n.id from nominations n where n.id = any(coalesce(p_noms, '{}'));
$$;

drop function if exists _works_json(boolean, boolean, boolean);
revoke execute on function _check_admin(text)                          from public, anon, authenticated;
revoke execute on function _juror(text)                                from public, anon, authenticated;
revoke execute on function _vote_block(settings)                       from public, anon, authenticated;
revoke execute on function _threshold(settings, int)                   from public, anon, authenticated;
revoke execute on function _works_json(boolean, boolean, boolean, int) from public, anon, authenticated;
revoke execute on function _stats_json()                               from public, anon, authenticated;
revoke execute on function _nominations_json()                         from public, anon, authenticated;
revoke execute on function _set_nominations(bigint, bigint[])          from public, anon, authenticated;
revoke execute on function _round_done(settings)                       from public, anon, authenticated;
revoke execute on function _auto_close()                               from public, anon, authenticated;

-- ---------- Публичная часть ----------

create or replace function public_state() returns json
language plpgsql stable security definer set search_path = public as $$
declare s settings;
begin
  select * into s from settings where id = 1;
  return json_build_object(
    'settings', row_to_json(s),
    'vote_block', _vote_block(s),
    'jurors_count', (select count(*) from jurors),
    'nominations', _nominations_json(),
    -- пока «Ход голосования» и «Итоги» закрыты, посетители не видят, кто проходит дальше
    'works', case when s.results_public or s.live_public then _works_json(false, false, false, 1)
                  when s.gallery_open then (select coalesce(json_agg(x::jsonb - 'reached' - 'dq'), '[]'::json)
                                            from json_array_elements(_works_json(false, false, false, 1)) x)
                  else '[]'::json end,
    'stats', case when s.results_public or s.live_public then _stats_json() else null end
  );
end $$;

create or replace function submit_work(
  p_author text, p_age text, p_contact text, p_title text, p_description text,
  p_photo1 text, p_photo2 text, p_nominations bigint[], p_group text
) returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint; s settings;
begin
  select * into s from settings where id = 1;
  if not s.submissions_open then raise exception 'Приём работ закрыт'; end if;
  if s.submit_until is not null and now() >= s.submit_until then raise exception 'Приём работ закрыт'; end if;
  if coalesce(trim(p_author), '') = '' then raise exception 'Укажите автора'; end if;
  if coalesce(p_photo1, '') = '' then raise exception 'Нужна хотя бы одна фотография'; end if;
  if trim(s.age_groups) <> '' and not exists (
       select 1 from unnest(string_to_array(s.age_groups, E'\n')) g where trim(g) = trim(coalesce(p_group, ''))) then
    raise exception 'Выберите возрастную группу';
  end if;
  insert into works (author, age, age_group, title, description, photo1, photo2)
  values (left(trim(p_author), 200), left(coalesce(p_age, ''), 50), left(trim(coalesce(p_group, '')), 100),
          left(coalesce(p_title, ''), 300), left(coalesce(p_description, ''), 5000), p_photo1, nullif(p_photo2, ''))
  returning id into new_id;
  insert into work_contacts (work_id, contact) values (new_id, left(coalesce(p_contact, ''), 500));
  perform _set_nominations(new_id, p_nominations);
  return new_id;
end $$;

-- ---------- Жюри ----------

create or replace function jury_state(p_token text) returns json
language plpgsql stable security definer set search_path = public as $$
declare j jurors; s settings;
begin
  j := _juror(p_token);
  select * into s from settings where id = 1;
  return json_build_object(
    'juror', json_build_object('id', j.id, 'name', j.name),
    'settings', row_to_json(s),
    'vote_block', _vote_block(s),
    'nominations', _nominations_json(),
    'works', _works_json(false, false, s.blind_judging, least(greatest(s.round, 1), 3)),
    'votes', (select coalesce(json_agg(json_build_object(
                 'work_id', work_id, 'round', round, 'value', value, 'comment', comment)), '[]'::json)
              from votes where juror_id = j.id)
  );
end $$;

-- Голоса других членов жюри в текущем туре (если это разрешено в настройках).
create or replace function jury_others(p_token text) returns json
language plpgsql stable security definer set search_path = public as $$
declare j jurors; s settings;
begin
  j := _juror(p_token);
  select * into s from settings where id = 1;
  if not s.jury_see_others then return json_build_object('jurors', '[]'::json, 'votes', '[]'::json); end if;
  return json_build_object(
    'jurors', (select coalesce(json_agg(json_build_object('id', x.id, 'name', x.name) order by x.id), '[]'::json)
               from jurors x where x.id <> j.id),
    'votes', (select coalesce(json_agg(json_build_object('juror_id', v.juror_id, 'work_id', v.work_id, 'value', v.value, 'comment', v.comment)), '[]'::json)
              from votes v where v.round = least(greatest(s.round, 1), 3) and v.juror_id <> j.id));
end $$;

-- Отметить, что член жюри открыл работу (аналог «лайка» под постом).
create or replace function jury_view(p_token text, p_work bigint) returns void
language plpgsql security definer set search_path = public as $$
declare j jurors; s settings;
begin
  j := _juror(p_token);
  select * into s from settings where id = 1;
  if _vote_block(s) is not null then return; end if;
  if not exists (select 1 from works where id = p_work and status = 'approved' and not dq and reached >= s.round) then return; end if;
  insert into votes (juror_id, work_id, round) values (j.id, p_work, s.round)
  on conflict do nothing;
  if s.round = 2 then perform _auto_close(); end if;
end $$;

-- Голос в текущем туре. p_value: 1/2 тур — 1 или null; финал — балл или null.
create or replace function jury_vote(p_token text, p_work bigint, p_value int) returns void
language plpgsql security definer set search_path = public as $$
declare j jurors; s settings; b text;
begin
  j := _juror(p_token);
  select * into s from settings where id = 1;
  b := _vote_block(s);
  if b is not null then raise exception '%', b; end if;
  if not exists (select 1 from works where id = p_work and status = 'approved' and not dq and reached >= s.round) then
    raise exception 'Работа не участвует в % туре', s.round;
  end if;
  if p_value is not null then
    -- 1 тур: 1 = «проходит во 2 тур», 0 = «не проходит»
    if s.round = 1 and p_value not in (0, 1) then raise exception 'В 1 туре: «проходит» или «не проходит»'; end if;
    if s.round = 2 and p_value <> 1 then raise exception 'В этом туре можно поставить только «1»'; end if;
    if s.round = 3 and (p_value < 1 or p_value > s.max_score) then
      raise exception 'Оценка должна быть от 1 до %', s.max_score;
    end if;
  end if;
  insert into votes (juror_id, work_id, round, value, updated_at)
  values (j.id, p_work, s.round, p_value, now())
  on conflict (juror_id, work_id, round) do update set value = excluded.value, updated_at = now();
  perform _auto_close();
end $$;

-- Комментарий члена жюри к работе в текущем туре (например, почему «не проходит»).
create or replace function jury_comment(p_token text, p_work bigint, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare j jurors; s settings; b text;
begin
  j := _juror(p_token);
  select * into s from settings where id = 1;
  b := _vote_block(s);
  if b is not null then raise exception '%', b; end if;
  if not exists (select 1 from works where id = p_work and status = 'approved' and not dq and reached >= s.round) then
    raise exception 'Работа не участвует в % туре', s.round;
  end if;
  insert into votes (juror_id, work_id, round, comment, updated_at)
  values (j.id, p_work, s.round, left(coalesce(p_text, ''), 2000), now())
  on conflict (juror_id, work_id, round) do update set comment = excluded.comment, updated_at = now();
end $$;

-- ---------- Администратор ----------

create or replace function admin_state(p_pass text) returns json
language plpgsql security definer set search_path = public as $$
declare s settings;
begin
  perform _check_admin(p_pass);
  select * into s from settings where id = 1;
  return json_build_object(
    'settings', row_to_json(s),
    'vote_block', _vote_block(s),
    'round_done', _round_done(s),
    'thresholds', json_build_object('1', _threshold(s, 1), '2', _threshold(s, 2)),
    'nominations', _nominations_json(),
    'works', _works_json(true, true, false, 0),
    'jurors', (select coalesce(json_agg(j order by j.id), '[]'::json) from jurors j),
    'votes', (select coalesce(json_agg(json_build_object(
                'juror_id', juror_id, 'work_id', work_id, 'round', round, 'value', value, 'comment', comment)), '[]'::json) from votes)
  );
end $$;

create or replace function admin_save_settings(p_pass text, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _check_admin(p_pass);
  update settings set
    title            = coalesce(p->>'title', title),
    intro            = coalesce(p->>'intro', intro),
    submissions_open = coalesce((p->>'submissions_open')::boolean, submissions_open),
    voting_open      = coalesce((p->>'voting_open')::boolean, voting_open),
    gallery_open     = coalesce((p->>'gallery_open')::boolean, gallery_open),
    results_public   = coalesce((p->>'results_public')::boolean, results_public),
    live_public      = coalesce((p->>'live_public')::boolean, live_public),
    jury_see_others  = coalesce((p->>'jury_see_others')::boolean, jury_see_others),
    blind_judging    = coalesce((p->>'blind_judging')::boolean, blind_judging),
    max_score        = coalesce((p->>'max_score')::int, max_score),
    time_limit       = coalesce((p->>'time_limit')::boolean, time_limit),
    vote_from        = least(greatest(coalesce((p->>'vote_from')::int, vote_from), 0), 23),
    vote_to          = least(greatest(coalesce((p->>'vote_to')::int, vote_to), 1), 24),
    pass1            = greatest(coalesce((p->>'pass1')::int, pass1), 0),
    pass2            = greatest(coalesce((p->>'pass2')::int, pass2), 0),
    round_date       = case when p ? 'round_date' then nullif(p->>'round_date', '')::date else round_date end,
    submit_until     = case when p ? 'submit_until' then nullif(p->>'submit_until', '')::timestamptz else submit_until end,
    age_groups       = case when p ? 'age_groups' then
                         coalesce((select string_agg(trim(g), E'\n' order by o)
                                   from unnest(string_to_array(replace(p->>'age_groups', E'\r', ''), E'\n'))
                                        with ordinality as u(g, o) where trim(g) <> ''), '')
                       else age_groups end
  where id = 1;
end $$;

-- Управление турами: start (начать/открыть), pause, close (подвести итог тура), back (вернуться на тур назад).
create or replace function admin_round(p_pass text, p_action text) returns json
language plpgsql security definer set search_path = public as $$
declare s settings; r int; t int; moved int := 0;
begin
  perform _check_admin(p_pass);
  select * into s from settings where id = 1 for update;
  r := s.round;
  if p_action = 'start' then
    if r > 3 then raise exception 'Конкурс уже завершён'; end if;
    update settings set round = greatest(r, 1), voting_open = true where id = 1;
  elsif p_action = 'pause' then
    update settings set voting_open = false where id = 1;
  elsif p_action = 'close' then
    if r < 1 or r > 3 then raise exception 'Сейчас нет идущего тура'; end if;
    if r < 3 then
      t := _threshold(s, r);
      update works w set reached = r + 1
      where w.status = 'approved' and not w.dq and w.reached = r
        -- 1 тур: «проходит» (value = 1) не меньше порога; 2 тур: «1» не меньше порога
        and (select count(*) filter (where v.value = 1) from votes v where v.work_id = w.id and v.round = r) >= t;
      get diagnostics moved = row_count;
    end if;
    update settings set round = r + 1, voting_open = false, round_date = null where id = 1;
  elsif p_action = 'back' then
    if r < 1 then raise exception 'Голосование ещё не начиналось'; end if;
    if r between 2 and 3 then
      update works set reached = r - 1 where reached >= r;
      get diagnostics moved = row_count;
    end if;
    update settings set round = r - 1, voting_open = false where id = 1;
  else
    raise exception 'Неизвестное действие';
  end if;
  return json_build_object('moved', moved, 'threshold', t);
end $$;

-- Вручную поменять, до какого тура дошли работы.
create or replace function admin_set_reached(p_pass text, p_ids bigint[], p_reached int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _check_admin(p_pass);
  update works set reached = least(greatest(p_reached, 1), 3) where id = any(p_ids);
end $$;

create or replace function admin_change_password(p_pass text, p_new text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _check_admin(p_pass);
  if length(coalesce(p_new, '')) < 6 then raise exception 'Пароль должен быть не короче 6 символов'; end if;
  update admin_secret set hash = crypt(p_new, gen_salt('bf')) where id = 1;
end $$;

create or replace function admin_save_nomination(p_pass text, p_id bigint, p_title text, p_description text, p_sort int)
returns bigint
language plpgsql security definer set search_path = public as $$
declare rid bigint;
begin
  perform _check_admin(p_pass);
  if coalesce(trim(p_title), '') = '' then raise exception 'Укажите название номинации'; end if;
  if p_id is null then
    insert into nominations (title, description, sort)
    values (trim(p_title), coalesce(p_description, ''), coalesce(p_sort, 0)) returning id into rid;
  else
    update nominations set title = trim(p_title), description = coalesce(p_description, ''),
                           sort = coalesce(p_sort, sort)
    where id = p_id returning id into rid;
  end if;
  return rid;
end $$;

create or replace function admin_delete_nomination(p_pass text, p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _check_admin(p_pass);
  delete from nominations where id = p_id;
end $$;

create or replace function admin_save_work(
  p_pass text, p_id bigint, p_author text, p_age text, p_contact text, p_title text,
  p_description text, p_photo1 text, p_photo2 text, p_status text, p_nominations bigint[], p_group text
) returns bigint
language plpgsql security definer set search_path = public as $$
declare rid bigint;
begin
  perform _check_admin(p_pass);
  if coalesce(trim(p_author), '') = '' then raise exception 'Укажите автора'; end if;
  if coalesce(p_photo1, '') = '' then raise exception 'Нужна хотя бы одна фотография'; end if;
  if p_id is null then
    insert into works (author, age, age_group, title, description, photo1, photo2, status)
    values (trim(p_author), coalesce(p_age, ''), trim(coalesce(p_group, '')), coalesce(p_title, ''),
            coalesce(p_description, ''), p_photo1, nullif(p_photo2, ''), coalesce(p_status, 'approved'))
    returning id into rid;
  else
    update works set author = trim(p_author), age = coalesce(p_age, ''), age_group = trim(coalesce(p_group, '')),
           title = coalesce(p_title, ''), description = coalesce(p_description, ''),
           photo1 = p_photo1, photo2 = nullif(p_photo2, ''), status = coalesce(p_status, status)
    where id = p_id returning id into rid;
    if rid is null then raise exception 'Работа не найдена'; end if;
  end if;
  insert into work_contacts (work_id, contact) values (rid, coalesce(p_contact, ''))
  on conflict (work_id) do update set contact = excluded.contact;
  perform _set_nominations(rid, p_nominations);
  return rid;
end $$;

create or replace function admin_set_status(p_pass text, p_ids bigint[], p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _check_admin(p_pass);
  update works set status = p_status where id = any(p_ids);
end $$;

-- Отметки администратора: p_flag = 'dq' («Д») или 'incomplete' («Неполные данные»).
create or replace function admin_set_flag(p_pass text, p_ids bigint[], p_flag text, p_value boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _check_admin(p_pass);
  if p_flag = 'dq' then update works set dq = p_value where id = any(p_ids);
  elsif p_flag = 'incomplete' then update works set incomplete = p_value where id = any(p_ids);
  else raise exception 'Неизвестная отметка'; end if;
end $$;

create or replace function admin_delete_work(p_pass text, p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _check_admin(p_pass);
  delete from works where id = p_id;
end $$;

create or replace function admin_add_juror(p_pass text, p_name text) returns json
language plpgsql security definer set search_path = public as $$
declare j jurors;
begin
  perform _check_admin(p_pass);
  if coalesce(trim(p_name), '') = '' then raise exception 'Укажите имя'; end if;
  insert into jurors (name) values (trim(p_name)) returning * into j;
  return row_to_json(j);
end $$;

create or replace function admin_delete_juror(p_pass text, p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _check_admin(p_pass);
  delete from jurors where id = p_id;
end $$;

-- Сообщить API о новых функциях
notify pgrst, 'reload schema';
