begin;

create table if not exists public.configuracoes_sistema (
  id integer primary key default 1 check (id = 1),
  textos jsonb not null default '{}'::jsonb,
  templates_whatsapp jsonb not null default '{}'::jsonb,
  padroes_operacao jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.configuracoes_sistema enable row level security;
revoke all on table public.configuracoes_sistema from public, anon, authenticated;
insert into public.configuracoes_sistema(id) values (1) on conflict (id) do nothing;

create or replace function public.ler_textos_sistema() returns jsonb
language sql stable security definer set search_path = '' as $$
  select textos from public.configuracoes_sistema where id = 1
$$;

create or replace function public.ler_configuracoes_sistema() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  return (select to_jsonb(c) - 'id' from public.configuracoes_sistema c where id = 1);
end;
$$;

create or replace function public.salvar_configuracoes_sistema(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  t jsonb := dados->'textos';
  m jsonb := dados->'templates_whatsapp';
  p jsonb := dados->'padroes_operacao';
  resultado jsonb;
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  if jsonb_typeof(t) is distinct from 'object' or jsonb_typeof(m) is distinct from 'object'
    or jsonb_typeof(p) is distinct from 'object' or octet_length(dados::text) > 65536
  then raise exception 'Configurações inválidas.'; end if;

  if t - array['marca','sem_barca','aguarde','fechada','produtos','promocao','revisar','pagar'] <> '{}'
    or m - array['divulgacao','meta','cobranca'] <> '{}'
    or exists (select from jsonb_each(t || m) where jsonb_typeof(value) <> 'string'
      or btrim(value #>> '{}') = '' or length(value #>> '{}') > case when t ? key then 300 else 3000 end)
    or p - array['descricao','entrega','copiar','abrir'] <> '{}'
    or (p ? 'descricao' and (jsonb_typeof(p->'descricao') <> 'string' or length(p->>'descricao') > 500))
    or (p ? 'copiar' and jsonb_typeof(p->'copiar') <> 'boolean')
    or (p ? 'abrir' and jsonb_typeof(p->'abrir') <> 'boolean')
    or (p ? 'entrega' and (jsonb_typeof(p->'entrega') <> 'string'
      or p->>'entrega' !~ '^([0-9]{1,6}([.,][0-9]{1,2})?)?$'))
  then raise exception 'Confira os campos das configurações.'; end if;

  update public.configuracoes_sistema c
    set textos=t, templates_whatsapp=m, padroes_operacao=p, updated_at=clock_timestamp()
    where id=1 and updated_at=(dados->>'updated_at')::timestamptz
    returning to_jsonb(c) - 'id' into resultado;
  if not found then raise exception 'Configurações alteradas. Recarregue a página.'; end if;
  return resultado;
end;
$$;

revoke all on function public.ler_textos_sistema(), public.ler_configuracoes_sistema(),
  public.salvar_configuracoes_sistema(jsonb) from public, anon, authenticated;
grant execute on function public.ler_textos_sistema() to anon, authenticated;
grant execute on function public.ler_configuracoes_sistema(),
  public.salvar_configuracoes_sistema(jsonb) to authenticated;

commit;
