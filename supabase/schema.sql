-- =====================================================================
--  Конкурс работ: схема базы данных для Supabase
--  Выполните ВЕСЬ этот файл один раз: Supabase → SQL Editor → New query
--  → вставить → Run.
--
--  ВАЖНО: перед запуском замените пароль администратора в строке
--  с надписью  СМЕНИТЕ_ПАРОЛЬ  (её потом можно поменять в приложении).
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- Таблицы ----------

create table if not exists settings (
  id               int primary key default 1 check (id = 1),
  title            text    not null default 'Фотоконкурс',
  intro            text    not null default '',
  submissions_open boolean not null default true,   -- приём работ открыт
  voting_open      boolean not null default false,  -- жюри может ставить оценки
  gallery_open     boolean not null default false,  -- принятые работы видны всем
  results_public   boolean not null default false,  -- итоги видны всем
  blind_judging    boolean not null default true,   -- жюри не видит имя автора
  max_score        int     not null default 10 check (max_score between 3 and 100)
);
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

create table if not exists scores (
  juror_id      bigint references jurors      on delete cascade,
  work_id       bigint references works       on delete cascade,
  nomination_id bigint references nominations on delete cascade,
  score         int  not null,
  comment       text not null default '',
  updated_at    timestamptz not null default now(),
  primary key (juror_id, work_id, nomination_id)
);

-- Прямой доступ к таблицам закрыт. Всё идёт через функции ниже.
alter table settings         enable row level security;
alter table admin_secret     enable row level security;
alter table nominations      enable row level security;
alter table works            enable row level security;
alter table work_contacts    enable row level security;
alter table work_nominations enable row level security;
alter table jurors           enable row level security;
alter table scores           enable row level security;

-- ---------- Хранилище фотографий ----------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "photos upload" on storage.objects;
create policy "photos upload" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'photos');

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

create or replace function _works_json(p_all boolean, p_contacts boolean, p_hide_author boolean)
returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
    'id', w.id,
    'author', case when p_hide_author then null else w.author end,
    'age', w.age,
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
  where p_all or w.status = 'approved';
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

revoke execute on function _check_admin(text)                    from public, anon, authenticated;
revoke execute on function _juror(text)                          from public, anon, authenticated;
revoke execute on function _works_json(boolean, boolean, boolean) from public, anon, authenticated;
revoke execute on function _nominations_json()                   from public, anon, authenticated;
revoke execute on function _set_nominations(bigint, bigint[])    from public, anon, authenticated;

-- ---------- Публичная часть ----------

create or replace function public_state() returns json
language plpgsql stable security definer set search_path = public as $$
declare s settings;
begin
  select * into s from settings where id = 1;
  return json_build_object(
    'settings', row_to_json(s),
    'nominations', _nominations_json(),
    'works', case when s.gallery_open or s.results_public then _works_json(false, false, false) else '[]'::json end,
    'results', case when s.results_public then (
      select coalesce(json_agg(r), '[]'::json) from (
        select sc.nomination_id, sc.work_id,
               round(avg(sc.score)::numeric, 2) as avg, count(*) as count, sum(sc.score) as sum
        from scores sc join works w on w.id = sc.work_id
        where w.status = 'approved'
        group by sc.nomination_id, sc.work_id) r)
      else null end
  );
end $$;

create or replace function submit_work(
  p_author text, p_age text, p_contact text, p_title text, p_description text,
  p_photo1 text, p_photo2 text, p_nominations bigint[]
) returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  if not (select submissions_open from settings where id = 1) then
    raise exception 'Приём работ закрыт';
  end if;
  if coalesce(trim(p_author), '') = '' then raise exception 'Укажите автора'; end if;
  if coalesce(p_photo1, '') = '' then raise exception 'Нужна хотя бы одна фотография'; end if;
  insert into works (author, age, title, description, photo1, photo2)
  values (left(trim(p_author), 200), left(coalesce(p_age, ''), 50), left(coalesce(p_title, ''), 300),
          left(coalesce(p_description, ''), 5000), p_photo1, nullif(p_photo2, ''))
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
    'nominations', _nominations_json(),
    'works', _works_json(false, false, s.blind_judging),
    'scores', (select coalesce(json_agg(json_build_object(
                 'work_id', work_id, 'nomination_id', nomination_id, 'score', score, 'comment', comment)), '[]'::json)
               from scores where juror_id = j.id)
  );
end $$;

create or replace function jury_score(
  p_token text, p_work bigint, p_nomination bigint, p_score int, p_comment text
) returns void
language plpgsql security definer set search_path = public as $$
declare j jurors; s settings;
begin
  j := _juror(p_token);
  select * into s from settings where id = 1;
  if not s.voting_open then raise exception 'Голосование сейчас закрыто'; end if;
  if not exists (select 1 from work_nominations wn join works w on w.id = wn.work_id
                 where wn.work_id = p_work and wn.nomination_id = p_nomination and w.status = 'approved') then
    raise exception 'Работа не участвует в этой номинации';
  end if;
  if p_score is null then
    delete from scores where juror_id = j.id and work_id = p_work and nomination_id = p_nomination;
    return;
  end if;
  if p_score < 1 or p_score > s.max_score then
    raise exception 'Оценка должна быть от 1 до %', s.max_score;
  end if;
  insert into scores (juror_id, work_id, nomination_id, score, comment, updated_at)
  values (j.id, p_work, p_nomination, p_score, left(coalesce(p_comment, ''), 2000), now())
  on conflict (juror_id, work_id, nomination_id)
  do update set score = excluded.score, comment = excluded.comment, updated_at = now();
end $$;

-- ---------- Администратор ----------

create or replace function admin_state(p_pass text) returns json
language plpgsql security definer set search_path = public as $$
begin
  perform _check_admin(p_pass);
  return json_build_object(
    'settings', (select row_to_json(s) from settings s where id = 1),
    'nominations', _nominations_json(),
    'works', _works_json(true, true, false),
    'jurors', (select coalesce(json_agg(j order by j.id), '[]'::json) from jurors j),
    'scores', (select coalesce(json_agg(sc), '[]'::json) from scores sc)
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
    blind_judging    = coalesce((p->>'blind_judging')::boolean, blind_judging),
    max_score        = coalesce((p->>'max_score')::int, max_score)
  where id = 1;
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
  p_description text, p_photo1 text, p_photo2 text, p_status text, p_nominations bigint[]
) returns bigint
language plpgsql security definer set search_path = public as $$
declare rid bigint;
begin
  perform _check_admin(p_pass);
  if coalesce(trim(p_author), '') = '' then raise exception 'Укажите автора'; end if;
  if coalesce(p_photo1, '') = '' then raise exception 'Нужна хотя бы одна фотография'; end if;
  if p_id is null then
    insert into works (author, age, title, description, photo1, photo2, status)
    values (trim(p_author), coalesce(p_age, ''), coalesce(p_title, ''), coalesce(p_description, ''),
            p_photo1, nullif(p_photo2, ''), coalesce(p_status, 'approved'))
    returning id into rid;
  else
    update works set author = trim(p_author), age = coalesce(p_age, ''), title = coalesce(p_title, ''),
           description = coalesce(p_description, ''), photo1 = p_photo1, photo2 = nullif(p_photo2, ''),
           status = coalesce(p_status, status)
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
