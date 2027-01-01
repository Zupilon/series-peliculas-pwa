-- SeriesApp (series-peliculas-pwa): sincronización de Mi lista y progreso.
-- Ejecutar una vez en el SQL Editor del proyecto Supabase propio de
-- SeriesApp (separado del de la app de la compra). Es idempotente.
-- Solo guarda datos propios del usuario (lista, favoritas, progreso y
-- marcas de borrado). Nunca tokens de TMDB ni de Plex.

create table if not exists public.series_user_data (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.series_user_data enable row level security;

drop policy if exists "series_user_data_select_own" on public.series_user_data;
create policy "series_user_data_select_own"
  on public.series_user_data
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "series_user_data_insert_own" on public.series_user_data;
create policy "series_user_data_insert_own"
  on public.series_user_data
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "series_user_data_update_own" on public.series_user_data;
create policy "series_user_data_update_own"
  on public.series_user_data
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "series_user_data_delete_own" on public.series_user_data;
create policy "series_user_data_delete_own"
  on public.series_user_data
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- Permisos para la Data API (PostgREST): el RLS de arriba limita
-- cada fila a su dueño; sin sesión no se puede leer ni escribir.
grant select, insert, update, delete on public.series_user_data to authenticated;

-- Eliminar la propia cuenta desde la app (Ajustes → Eliminar cuenta).
-- Borra solo a quien llama: no recibe ningún identificador.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Hace falta iniciar sesión' using errcode = '42501';
  end if;
  delete from public.series_user_data where user_id = uid;
  delete from auth.users where id = uid;
end;
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Enlace con Plex recordado en la cuenta: cifrado en Vault. La tabla no es
-- accesible desde la app; solo a través de las funciones, y cada usuario
-- únicamente a lo suyo.
create table if not exists public.series_plex_links (
  user_id uuid primary key references auth.users (id) on delete cascade,
  secret_id uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.series_plex_links enable row level security;
revoke all on public.series_plex_links from public, anon, authenticated;

create or replace function public.drop_plex_link_secret() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.secret_id;
  return old;
end;
$$;
revoke all on function public.drop_plex_link_secret() from public, anon, authenticated;
drop trigger if exists series_plex_links_drop_secret on public.series_plex_links;
create trigger series_plex_links_drop_secret after delete on public.series_plex_links
  for each row execute function public.drop_plex_link_secret();

create or replace function public.save_plex_link(link jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); sid uuid;
begin
  if uid is null then raise exception 'Hace falta iniciar sesión' using errcode = '42501'; end if;
  if link is null or jsonb_typeof(link) <> 'object' or octet_length(link::text) > 20000 then
    raise exception 'Enlace no válido' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  select secret_id into sid from public.series_plex_links where user_id = uid;
  if sid is null then
    sid := vault.create_secret(link::text);
    insert into public.series_plex_links (user_id, secret_id) values (uid, sid);
  else
    perform vault.update_secret(sid, link::text);
    update public.series_plex_links set updated_at = now() where user_id = uid;
  end if;
end;
$$;

create or replace function public.get_plex_link() returns jsonb
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret::jsonb
  from public.series_plex_links l join vault.decrypted_secrets s on s.id = l.secret_id
  where l.user_id = auth.uid();
$$;

create or replace function public.delete_plex_link() returns void
language sql security definer set search_path = '' as $$
  delete from public.series_plex_links where user_id = auth.uid();
$$;

revoke all on function public.save_plex_link(jsonb), public.get_plex_link(), public.delete_plex_link() from public, anon;
grant execute on function public.save_plex_link(jsonb), public.get_plex_link(), public.delete_plex_link() to authenticated;
