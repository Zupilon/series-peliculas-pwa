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
