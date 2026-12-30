-- Aplicar depois de migration_etiquetas_e_grupo_pagos.sql, como postgres.
begin;

alter table privado.gestores add column if not exists ambiente text
  check (ambiente ~ '^[a-z][a-z0-9_-]{0,62}$');
create unique index if not exists gestores_ambiente on privado.gestores(ambiente);

-- O e-mail identifica o titular só na primeira execução. Depois vale o UID.
do $$
declare titular uuid;
begin
  if not exists(select from privado.gestores where ambiente='principal') then
    select g.id into strict titular from privado.gestores g
      join auth.users u on u.id=g.id where lower(u.email)='magaiver@live.com';
    update privado.gestores set ambiente='principal' where id=titular;
  end if;
exception when no_data_found or too_many_rows then
  raise exception 'Confirme o UID de magaiver@live.com em auth.users e privado.gestores antes de migrar.';
end $$;

alter table public.barcas add column if not exists tenant_id uuid references privado.gestores(id);
alter table public.configuracoes_sistema add column if not exists tenant_id uuid references privado.gestores(id);
alter table privado.contadores_pedidos_dia add column if not exists tenant_id uuid references privado.gestores(id);
alter table public.pedidos add column if not exists tenant_id uuid;
alter table public.checklist_operacional add column if not exists tenant_id uuid;

do $$
declare titular uuid;
begin
  select id into strict titular from privado.gestores where ambiente='principal';
  update public.barcas set tenant_id=titular where tenant_id is null;
  update public.configuracoes_sistema set tenant_id=titular where tenant_id is null;
  update privado.contadores_pedidos_dia set tenant_id=titular where tenant_id is null;
  update public.pedidos p set tenant_id=b.tenant_id from public.barcas b
    where p.barca_id=b.id and p.tenant_id is null;
  update public.checklist_operacional c set tenant_id=b.tenant_id from public.barcas b
    where c.barca_id=b.id and c.tenant_id is null;
end $$;

alter table public.barcas alter column tenant_id set not null;
alter table public.pedidos alter column tenant_id set not null;
alter table public.checklist_operacional alter column tenant_id set not null;
alter table public.configuracoes_sistema alter column tenant_id set not null;
alter table privado.contadores_pedidos_dia alter column tenant_id set not null;

create unique index if not exists barcas_tenant_id on public.barcas(tenant_id,id);
create unique index if not exists barcas_ativa_por_tenant on public.barcas(tenant_id)
  where status in ('ABERTA','FECHADA');
drop index if exists public.barcas_unica_ativa;
create unique index if not exists pedidos_localizador_tenant
  on public.pedidos(tenant_id,data_pedido,numero_pedido);
drop index if exists public.pedidos_localizador_diario;

do $$
begin
  if not exists(select from pg_constraint where conrelid='public.pedidos'::regclass and conname='pedidos_tenant_barca') then
    alter table public.pedidos add constraint pedidos_tenant_barca foreign key(tenant_id,barca_id)
      references public.barcas(tenant_id,id) on delete cascade;
    alter table public.checklist_operacional add constraint checklist_tenant_barca foreign key(tenant_id,barca_id)
      references public.barcas(tenant_id,id) on delete cascade;
    alter table public.configuracoes_sistema drop constraint configuracoes_sistema_pkey,
      add primary key(tenant_id);
    alter table privado.contadores_pedidos_dia drop constraint contadores_pedidos_dia_pkey,
      add primary key(tenant_id,data_pedido);
  end if;
end $$;

create or replace function privado.iniciar_configuracoes() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.configuracoes_sistema(tenant_id) values(new.id) on conflict do nothing;
  return new;
end $$;
drop trigger if exists iniciar_configuracoes on privado.gestores;
create trigger iniciar_configuracoes after insert or update of ambiente on privado.gestores
  for each row when (new.ambiente is not null) execute function privado.iniciar_configuracoes();
insert into public.configuracoes_sistema(tenant_id)
  select id from privado.gestores where ambiente is not null on conflict do nothing;

create or replace function privado.tenant_atual() returns uuid
language sql stable security definer set search_path='' as $$
  select id from privado.gestores where id=auth.uid() and ambiente is not null
$$;

create or replace function public.e_gestor() returns boolean
language sql stable security definer set search_path='' as $$
  select privado.tenant_atual() is not null
$$;

create or replace function public.meu_ambiente() returns text
language sql stable security definer set search_path='' as $$
  select ambiente from privado.gestores where id=auth.uid()
$$;

-- O slug só seleciona a loja anônima. Uma sessão nunca pode trocar de titular.
create or replace function privado.tenant_loja(slug text) returns uuid
language sql stable security definer set search_path='' as $$
  select id from privado.gestores where ambiente is not null and
    case when auth.uid() is null then ambiente=coalesce(slug,'principal')
         else id=auth.uid() and (slug is null or ambiente=slug) end
$$;

revoke all on function privado.tenant_atual(), privado.tenant_loja(text), privado.iniciar_configuracoes(),
  public.meu_ambiente() from public,anon,authenticated;
grant execute on function public.meu_ambiente() to authenticated;

-- Os itens herdam o titular da barca pelas FKs existentes, inclusive as FKs
-- compostas de itens_pedido. Acesso direto continua revogado.
do $$
declare t text; filtro text;
begin
  foreach t in array array['barcas','pedidos','checklist_operacional','itens_barca','itens_pedido','configuracoes_sistema'] loop
    filtro := case when t in ('itens_barca','itens_pedido') then
      'exists(select from public.barcas b where b.id=barca_id and b.tenant_id=(select auth.uid()))'
      else 'tenant_id=(select auth.uid())' end;
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('drop policy if exists gestor on public.%I',t);
    execute format('create policy gestor on public.%I for all to authenticated
      using ((select public.e_gestor()) and %s) with check ((select public.e_gestor()) and %s)',t,filtro,filtro);
  end loop;
end $$;

create or replace function privado.localizar_pedido() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if new.data_pedido is distinct from old.data_pedido or new.numero_pedido is distinct from old.numero_pedido
       or new.created_at is distinct from old.created_at then
      raise exception 'O localizador e a data de criação são permanentes.';
    end if;
    return new;
  end if;
  select tenant_id into strict new.tenant_id from public.barcas where id=new.barca_id;
  new.data_pedido := (new.created_at at time zone 'America/Sao_Paulo')::date;
  insert into privado.contadores_pedidos_dia as c(tenant_id,data_pedido,ultimo_numero)
    values(new.tenant_id,new.data_pedido,1)
    on conflict(tenant_id,data_pedido) do update set ultimo_numero=c.ultimo_numero+1
    returning ultimo_numero into new.numero_pedido;
  return new;
end $$;

create or replace function privado.pedido(p public.pedidos) returns jsonb
language sql stable set search_path = '' as $$
  select (to_jsonb(p) - 'token_pix' - 'tenant_id') || jsonb_build_object(
    'numero_pedido_dia',p.numero_pedido,
    'codigo_pedido',to_char(p.data_pedido,'YYYYMMDD') || '-' || p.numero_pedido,
    'itens',coalesce((select jsonb_agg(to_jsonb(l) - 'barca_id' order by l.id)
      from public.itens_pedido l where l.pedido_id=p.id),'[]'::jsonb))
$$;

-- Troca de assinatura sem deixar sobrecargas antigas acessíveis.
drop function if exists public.ler_barca(uuid);
drop function if exists public.ler_textos_sistema();
drop function if exists public.criar_pedido(jsonb,timestamptz);
drop function if exists public.editar_pedido(uuid,uuid,jsonb);
drop function if exists public.cancelar_meu_pedido(uuid,uuid);
drop function if exists public.alterar_status(uuid,text,uuid);

create or replace function privado.detalhe_barca(p_token uuid, arquivo uuid, p_ambiente text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select (to_jsonb(b) - 'tenant_id') || coalesce((
    select jsonb_build_object('link_grupo_pagos',c.link_grupo_pagos)
    from public.configuracoes_sistema c
    where c.tenant_id=b.tenant_id and c.link_grupo_pagos is not null and (
      (public.e_gestor() and p_token is null) or exists (
        select 1 from public.pedidos p
        where p.barca_id=b.id and p.token_pix=p_token
          and (p.status='PAGO' or (p.status='AGUARDANDO_CONFIRMACAO'
            and c.modo_liberacao_grupo_pagos='ao_informar'))
      )
    )
  ),'{}'::jsonb) || jsonb_build_object(
    'itens', coalesce((select jsonb_agg(to_jsonb(i) - 'ordem' order by i.ordem,i.id)
      from public.itens_barca i where i.barca_id=b.id and (i.ativo or public.e_gestor()
        or exists(select 1 from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
          where l.item_barca_id=i.id and p.token_pix=p_token and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')))),'[]'::jsonb),
    'pedidos', coalesce((select jsonb_agg(privado.pedido(p) order by p.created_at)
      from public.pedidos p where p.barca_id=b.id and (public.e_gestor()
        or (p.token_pix=p_token and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')))),'[]'::jsonb),
    'pedido_token_id', (select p.id from public.pedidos p where p.barca_id=b.id and p.token_pix=p_token
      and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')),
    'reservas', (select coalesce(jsonb_object_agg(i.id,
      jsonb_build_object('quantidade_na_lista',coalesce(t.total_lista,0)) ||
      case when public.e_gestor() then jsonb_build_object('quantidade_pago',coalesce(t.pago,0),
        'quantidade_anotada',coalesce(t.anotado,0),'quantidade_aguardando_confirmacao',coalesce(t.aguardando,0))
        else '{}'::jsonb end),'{}')
      from public.itens_barca i left join privado.totais_lista t on t.item_barca_id=i.id
      where i.barca_id=b.id and (i.ativo or public.e_gestor()))
  ) || case when public.e_gestor() then jsonb_build_object(
    'checklist',(select to_jsonb(c)-'barca_id'-'tenant_id' from public.checklist_operacional c where c.barca_id=b.id),
    'total_pagos',(select count(*) from public.pedidos p where p.barca_id=b.id and p.status='PAGO')
  ) else '{}'::jsonb end from public.barcas b
  where b.tenant_id=privado.tenant_loja(p_ambiente) and ((arquivo is null and b.status in ('ABERTA','FECHADA'))
     or (b.id=arquivo and b.status='ENCERRADA' and public.e_gestor()))
$$;

create or replace function privado.detalhe_barca(p_token uuid, arquivo uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select privado.detalhe_barca(p_token,arquivo,null)
$$;
revoke all on function privado.detalhe_barca(uuid,uuid,text), privado.detalhe_barca(uuid,uuid)
  from public,anon,authenticated;

create or replace function public.ler_barca(p_token uuid default null,p_ambiente text default null) returns jsonb
language sql stable security definer set search_path='' as $$
  select privado.detalhe_barca(p_token,null,p_ambiente)
$$;

-- O painel não deve cair na vitrine principal se a sessão expirar.
create or replace function public.ler_barca_admin() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  return privado.detalhe_barca(null,null,null);
end $$;
revoke all on function public.ler_barca_admin() from public,anon,authenticated;
grant execute on function public.ler_barca_admin() to authenticated;

create or replace function public.ler_textos_sistema(p_ambiente text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select textos || jsonb_strip_nulls(jsonb_build_object(
    'comprovante_cliente', templates_whatsapp->>'comprovante_cliente'
  ))
  from public.configuracoes_sistema where tenant_id=privado.tenant_loja(p_ambiente)
$$;

create or replace function public.ler_configuracoes_sistema() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  return (select to_jsonb(c) - 'id' - 'tenant_id' from public.configuracoes_sistema c where tenant_id=privado.tenant_atual());
end;
$$;

create or replace function public.salvar_configuracoes_sistema(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  t jsonb := dados->'textos';
  m jsonb := dados->'templates_whatsapp';
  p jsonb := dados->'padroes_operacao';
  link text := nullif(btrim(dados->>'link_grupo_pagos'),'');
  resultado jsonb;
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  if jsonb_typeof(t) is distinct from 'object' or jsonb_typeof(m) is distinct from 'object'
    or jsonb_typeof(p) is distinct from 'object' or octet_length(dados::text) > 65536
  then raise exception 'Configurações inválidas.'; end if;

  if t - array['marca','sem_barca','aguarde','fechada','produtos','promocao','revisar','pagar'] <> '{}'
    or m - array['divulgacao','meta','cobranca','comprovante_cliente'] <> '{}'
    or exists (select from jsonb_each(t || m) where jsonb_typeof(value) <> 'string'
      or btrim(value #>> '{}') = '' or length(value #>> '{}') > case when t ? key then 300 else 3000 end)
    or p - array['descricao','entrega','copiar','abrir'] <> '{}'
    or (p ? 'descricao' and (jsonb_typeof(p->'descricao') <> 'string' or length(p->>'descricao') > 500))
    or (p ? 'copiar' and jsonb_typeof(p->'copiar') <> 'boolean')
    or (p ? 'abrir' and jsonb_typeof(p->'abrir') <> 'boolean')
    or (p ? 'entrega' and (jsonb_typeof(p->'entrega') <> 'string'
      or p->>'entrega' !~ '^([0-9]{1,6}([.,][0-9]{1,2})?)?$'))
  then raise exception 'Confira os campos das configurações.'; end if;

  if link is not null and link !~* '^https?://[[:alnum:]]([[:alnum:].-]*[[:alnum:]])?(:[0-9]{1,5})?([/?#][^[:space:]]*)?$'
    then raise exception 'Informe uma URL HTTP ou HTTPS válida para o grupo.'; end if;

  update public.configuracoes_sistema c
    set link_grupo_pagos=case when dados ? 'link_grupo_pagos' then link else c.link_grupo_pagos end,
        modo_liberacao_grupo_pagos=coalesce(dados->>'modo_liberacao_grupo_pagos',c.modo_liberacao_grupo_pagos),
        textos=t, padroes_operacao=p, updated_at=clock_timestamp(),
        -- Preserva o modelo quando um painel antigo envia só os três campos originais.
        templates_whatsapp=(templates_whatsapp - array['divulgacao','meta','cobranca']) || m
    where tenant_id=privado.tenant_atual() and updated_at=(dados->>'updated_at')::timestamptz
    returning to_jsonb(c) - 'id' - 'tenant_id' into resultado;
  if not found then raise exception 'Configurações alteradas. Recarregue a página.'; end if;
  return resultado;
end;
$$;

create or replace function public.criar_pedido(dados jsonb, versao timestamptz default null, p_ambiente text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where tenant_id=privado.tenant_loja(p_ambiente) and id=(dados->>'barca_id')::uuid for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Barca fechada.'; end if;
  if versao is not null and versao <> b.updated_at then raise exception 'A barca mudou. Revise o pedido.'; end if;
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix,valor_entrega,endereco,observacao)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0,b.valor_entrega,nullif(btrim(dados->>'endereco', E' \t\r\n'),''),left(btrim(coalesce(dados->>'observacao','')),200)) returning * into p;
  perform privado.substituir_itens(b,p,dados);
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return jsonb_build_object('pedido',privado.pedido(p),'token',p.token_pix);
end $$;

create or replace function public.editar_pedido(p_id uuid,p_token uuid,dados jsonb, p_ambiente text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where tenant_id=privado.tenant_loja(p_ambiente) and id=(select barca_id from public.pedidos
    where id=p_id and token_pix=p_token) for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Pedido indisponível ou barca fechada.'; end if;
  select * into p from public.pedidos where id=p_id and token_pix=p_token and barca_id=b.id for update;
  if not found or p.status <> 'AGUARDANDO_PIX' then raise exception 'Pedido bloqueado para alterações.'; end if;
  perform privado.substituir_itens(b,p,dados);
  update public.pedidos set endereco=case when dados ? 'endereco' then nullif(btrim(dados->>'endereco', E' \t\r\n'),'') else p.endereco end,
    observacao=case when dados ? 'observacao' then left(btrim(coalesce(dados->>'observacao','')),200) else p.observacao end,
    nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    updated_at=clock_timestamp() where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return privado.pedido(p);
end $$;

create or replace function public.cancelar_meu_pedido(p_id uuid,p_token uuid, p_ambiente text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where tenant_id=privado.tenant_loja(p_ambiente) and id=(select barca_id from public.pedidos
    where id=p_id and token_pix=p_token) for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Pedido indisponível ou barca fechada.'; end if;
  select * into p from public.pedidos where id=p_id and token_pix=p_token and barca_id=b.id for update;
  if not found or p.status <> 'AGUARDANDO_PIX' then raise exception 'Pedido bloqueado para alterações.'; end if;
  update public.pedidos set status='CANCELADO',updated_at=clock_timestamp() where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return privado.pedido(p);
end $$;

create or replace function public.alterar_status(p_id uuid, destino text, p_token uuid default null, p_ambiente text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.pedidos; b public.barcas;
begin
  select * into b from public.barcas where tenant_id=privado.tenant_loja(p_ambiente) and id=(select barca_id from public.pedidos
    where id=p_id and (token_pix=p_token or public.e_gestor())) for update;
  if b.status='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
  if not found then raise exception 'Pedido indisponível.'; end if;
  select * into strict p from public.pedidos where id=p_id and barca_id=b.id for update;
  if destino='AGUARDANDO_CONFIRMACAO' then
    if p_token is distinct from p.token_pix then raise exception 'Pedido indisponível.'; end if;
    if p.status=destino then return privado.pedido(p); end if;
    if p.status <> 'AGUARDANDO_PIX' then raise exception 'Confirmação indisponível.'; end if;
    if exists(select 1 from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
      left join privado.totais_lista r on r.item_barca_id=i.id where l.pedido_id=p.id
      and (coalesce(r.total_lista,0)>i.quantidade_disponivel))
      then raise exception 'Estoque insuficiente. Contate o organizador.'; end if;
  elsif not public.e_gestor() or not (
    (p.status='AGUARDANDO_CONFIRMACAO' and destino in ('PAGO','CANCELADO','AGUARDANDO_PIX'))
    or (p.status='AGUARDANDO_PIX' and destino in ('PAGO','CANCELADO')))
    then raise exception 'Transição não permitida.'; end if;
  if p.status='AGUARDANDO_PIX' and destino in ('AGUARDANDO_CONFIRMACAO','PAGO') then
    perform privado.recalcular_lista(b.id);
  end if;
  update public.pedidos set status=destino,updated_at=clock_timestamp() where id=p.id returning * into p;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  if destino in ('CANCELADO','AGUARDANDO_PIX') then perform privado.recalcular_lista(b.id); end if;
  return privado.pedido(p);
end $$;

create or replace function public.criar_pedido_admin(dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  b public.barcas;
  p public.pedidos;
  estado text;
  entrega numeric;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito ao gestor.'; end if;
  select * into b from public.barcas where tenant_id=privado.tenant_atual() and id=(dados->>'barca_id')::uuid for update;
  if not found then raise exception 'Barca inválida.'; end if;
  if b.status='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
  estado := coalesce(dados->>'status_inicial',dados->>'status','AGUARDANDO_PIX');
  if estado not in ('AGUARDANDO_PIX','PAGO') then raise exception 'Status inicial inválido.'; end if;
  if jsonb_typeof(dados->'valor_entrega') <> 'number' then raise exception 'Valor de entrega inválido.'; end if;
  entrega := coalesce((dados->>'valor_entrega')::numeric,b.valor_entrega);
  if entrega < 0 then raise exception 'Valor de entrega inválido.'; end if;

  -- Primeiro anota para incluir as próprias quantidades na meta antes de travar o valor.
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix,valor_entrega,endereco,observacao)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0,entrega,nullif(btrim(dados->>'endereco', E' \t\r\n'),''),left(btrim(coalesce(dados->>'observacao','')),200))
    returning * into p;
  perform privado.substituir_itens(b,p,dados);
  perform privado.recalcular_lista(b.id);
  update public.pedidos set status=estado where id=p.id returning * into p;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  return privado.pedido(p);
end $$;

create or replace function public.editar_pedido_admin(p_id uuid, dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  b public.barcas;
  p public.pedidos;
  entrega numeric(12,2);
  subtotal numeric;
  mudou boolean := false;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito ao gestor.'; end if;
  select * into b from public.barcas where tenant_id=privado.tenant_atual() and id=(select barca_id from public.pedidos where id=p_id) for update;
  if b.status='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  select * into strict p from public.pedidos where id=p_id and barca_id=b.id for update;
  if p.status='CANCELADO' then raise exception 'Pedido cancelado não pode ser editado.'; end if;
  if dados ? 'updated_at' and (dados->>'updated_at')::timestamptz is distinct from p.updated_at
    then raise exception 'Pedido alterado. Recarregue antes de editar.'; end if;
  if jsonb_typeof(dados->'itens') is distinct from 'array' or jsonb_array_length(dados->'itens')=0
    then raise exception 'Pedido sem itens.'; end if;

  entrega := p.valor_entrega;
  if dados ? 'valor_entrega' then
    if jsonb_typeof(dados->'valor_entrega') is distinct from 'number' or (dados->>'valor_entrega')::numeric < 0
      then raise exception 'Valor de entrega inválido.'; end if;
    entrega := round((dados->>'valor_entrega')::numeric,2);
  end if;

  -- Não refazer linhas, descontos históricos ou marcações se só os dados pessoais ou a entrega mudaram.
  select (select jsonb_agg(jsonb_build_array(l.item_barca_id,l.quantidade) order by l.item_barca_id)
          from public.itens_pedido l where l.pedido_id=p.id)
    is distinct from
         (select jsonb_agg(jsonb_build_array(j->'item_barca_id',j->'quantidade') order by j->>'item_barca_id')
          from jsonb_array_elements(dados->'itens') j) into mudou;

  subtotal := p.valor_pix - p.valor_entrega;
  if mudou then
    perform privado.substituir_itens(b,p,dados);
    select total into strict subtotal from privado.subtotais_pedido where pedido_id=p.id;
  else
    -- Só a embalagem mudou. Preservar preços, IDs e as demais marcações.
    with alteradas as (
      update public.itens_pedido l set divisao_separacao=x.divisao
      from (
        select i.id, privado.validar_divisao(j->'divisao_separacao',
          (j->>'quantidade')::numeric,i.passo_quantidade) divisao
        from jsonb_array_elements(dados->'itens') j
        join public.itens_barca i on i.id=(j->>'item_barca_id')::uuid
      ) x
      where l.pedido_id=p.id and l.item_barca_id=x.id
        and l.divisao_separacao is distinct from x.divisao
      returning l.id
    )
    update public.checklist_operacional c set embalados=array(
      select id from unnest(c.embalados) id where id not in (select id from alteradas)
    ) where c.barca_id=b.id;
  end if;

  update public.pedidos set endereco=case when dados ? 'endereco' then nullif(btrim(dados->>'endereco', E' \t\r\n'),'') else p.endereco end,
    observacao=case when dados ? 'observacao' then left(btrim(coalesce(dados->>'observacao','')),200) else p.observacao end,
    nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    valor_entrega=entrega, valor_pix=subtotal+entrega, updated_at=clock_timestamp()
    where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return privado.pedido(p);
end $$;

create or replace function public.salvar_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; item jsonb; pos int := 0; produto uuid;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where tenant_id=privado.tenant_atual() and id=(dados->>'id')::uuid for update;
  if b.status='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
  if coalesce(dados->>'status','') not in ('ABERTA','FECHADA') then
    raise exception 'Use encerrar_barca para arquivar.';
  end if;
  if not found or b.updated_at is distinct from (dados->>'updated_at')::timestamptz
    then raise exception 'Barca alterada. Recarregue a página.'; end if;
  if jsonb_typeof(dados->'itens') is distinct from 'array' then raise exception 'Catálogo inválido.'; end if;
  if dados ? 'valor_entrega' then
    if jsonb_typeof(dados->'valor_entrega') is distinct from 'number' then
      raise exception 'Valor de entrega inválido.';
    end if;
    if (dados->>'valor_entrega')::numeric < 0 then
      raise exception 'Valor de entrega inválido.';
    end if;
    b.valor_entrega := round((dados->>'valor_entrega')::numeric,2);
  end if;
  update public.barcas set valor_entrega=b.valor_entrega, titulo=dados->>'titulo', descricao=dados->>'descricao', status=dados->>'status',
    pix=dados->'pix', encerramento_em=(dados->>'encerramento_em')::timestamptz,
    updated_at=clock_timestamp() where id=b.id;
  delete from public.itens_barca i where i.barca_id=b.id and not exists
    (select 1 from jsonb_array_elements(dados->'itens') j where (j->>'id')::uuid=i.id);
  for item in select value from jsonb_array_elements(dados->'itens') loop
    produto := (item->>'id')::uuid;
    if exists(select 1 from public.itens_barca i where i.id=produto and
      (i.barca_id<>b.id or (i.unidade<>item->>'unidade' and exists
       (select 1 from public.itens_pedido l where l.item_barca_id=i.id))))
      then raise exception 'Produto vinculado a outra barca ou unidade em uso.'; end if;
    if exists(select 1 from privado.totais_lista where item_barca_id=produto
      and total_lista>(item->>'quantidade_disponivel')::numeric)
      then raise exception 'Estoque abaixo das reservas.'; end if;
    pos := pos+1;
    insert into public.itens_barca(id,barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
      quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,ativo,ordem)
    values(produto,b.id,item->>'nome',item->>'unidade',(item->>'passo_quantidade')::numeric,
      (item->>'quantidade_base_preco')::numeric,(item->>'quantidade_disponivel')::numeric,
      (item->>'meta_quantidade')::numeric,(item->>'preco_normal')::numeric,
      (item->>'preco_desconto')::numeric,(item->>'ativo')::boolean,pos)
    on conflict(id) do update set nome=excluded.nome,unidade=excluded.unidade,
      passo_quantidade=excluded.passo_quantidade,quantidade_base_preco=excluded.quantidade_base_preco,
      quantidade_disponivel=excluded.quantidade_disponivel,meta_quantidade=excluded.meta_quantidade,
      preco_normal=excluded.preco_normal,preco_desconto=excluded.preco_desconto,ativo=excluded.ativo,ordem=excluded.ordem
      where public.itens_barca.barca_id=excluded.barca_id;
    if not found then raise exception 'Produto inválido.'; end if;
  end loop;
  perform privado.recalcular_lista(b.id);
  return public.ler_barca();
end $$;

create or replace function public.marcar_checklist(p_barca uuid, acao jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare alvo uuid := (acao->>'id')::uuid; marcado boolean := (acao->>'marcado')::boolean;
  incluir boolean := coalesce(acao->>'incluir','false') in ('true','todos'); qtd numeric;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  perform 1 from public.barcas where tenant_id=privado.tenant_atual() and id=p_barca for update;
  if (select status from public.barcas where tenant_id=privado.tenant_atual() and id=p_barca)='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
  if not found then raise exception 'Barca inválida.'; end if;
  insert into public.checklist_operacional(barca_id,tenant_id) values(p_barca,privado.tenant_atual()) on conflict do nothing;
  if acao->>'tipo'='limpar' then
    delete from public.checklist_operacional where barca_id=p_barca;
  elsif acao->>'tipo'='compra' then
    select case when acao->>'incluir'='todos' then r.total_lista else r.pago + case when incluir then r.aguardando else 0 end end into qtd
      from privado.totais_lista r join public.itens_barca i on i.id=r.item_barca_id
      where i.barca_id=p_barca and i.id=alvo;
    if not found or qtd<=0 or qtd is distinct from (acao->>'quantidade')::numeric then raise exception 'Lista alterada.'; end if;
    update public.checklist_operacional set compras=case when marcado then
      compras || jsonb_build_object(alvo::text,qtd) else compras - alvo::text end where barca_id=p_barca;
  elsif acao->>'tipo'='embalar' then
    if not exists(select 1 from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
      where l.id=alvo and p.barca_id=p_barca and (p.status='PAGO' or (acao->>'incluir'='todos' and p.status='AGUARDANDO_PIX') or (incluir and p.status='AGUARDANDO_CONFIRMACAO')))
      then raise exception 'Pedido fora da lista.'; end if;
    update public.checklist_operacional set embalados=case when marcado then
      array_append(array_remove(embalados,alvo),alvo) else array_remove(embalados,alvo) end where barca_id=p_barca;
  else raise exception 'Ação inválida.'; end if;
  return public.ler_barca();
end $$;

create or replace function public.encerrar_barca(p_barca_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.barcas;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where tenant_id=privado.tenant_atual() and id=p_barca_id for update;
  if not found then raise exception 'Barca inválida.'; end if;
  if b.status='ABERTA' then raise exception 'Feche a barca antes de encerrar.'; end if;
  if b.status='ENCERRADA' then raise exception 'Barca já encerrada.'; end if;
  update public.barcas set status='ENCERRADA',encerrada_em=clock_timestamp(),updated_at=clock_timestamp()
    where id=b.id returning * into b;
  return jsonb_build_object('id',b.id,'titulo',b.titulo,'status',b.status,'encerrada_em',b.encerrada_em);
end $$;

create or replace function public.listar_barcas_encerradas() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(r) order by r.encerrada_em desc,r.created_at desc,r.id desc),'[]')
    from (
      select b.id,b.titulo,b.descricao,b.created_at,coalesce(b.encerrada_em,b.updated_at) encerrada_em,
        b.valor_entrega,b.pix,
        count(p.id) total_pedidos,
        count(*) filter(where p.status='PAGO') total_pagos,
        count(*) filter(where p.status='AGUARDANDO_PIX') total_anotados,
        count(*) filter(where p.status='AGUARDANDO_CONFIRMACAO') total_aguardando,
        coalesce(sum(p.valor_pix) filter(where p.status='PAGO'),0) valor_total_pago,
        coalesce(sum(p.valor_pix),0) valor_total_lista,
        (select count(*) from public.itens_barca i where i.barca_id=b.id and i.ativo) total_produtos
      from public.barcas b left join public.pedidos p on p.barca_id=b.id and p.status<>'CANCELADO'
      where b.tenant_id=privado.tenant_atual() and b.status='ENCERRADA' group by b.id
    ) r);
end $$;

create or replace function public.criar_nova_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare nova uuid; origem uuid; estado text; taxa numeric;
  modo text := coalesce(dados->>'modo_copia_estoque','SALDO_PAGOS');
  ajustes jsonb := coalesce(dados->'itens_reuso','[]'::jsonb);
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  if exists(select from public.barcas where tenant_id=privado.tenant_atual() and status in ('ABERTA','FECHADA')) then
    raise exception 'Encerre a barca atual antes de criar uma nova.';
  end if;
  estado := coalesce(dados->>'status','FECHADA');
  if estado not in ('ABERTA','FECHADA') or jsonb_typeof(dados->'titulo') is distinct from 'string'
    or btrim(dados->>'titulo')='' or jsonb_typeof(dados->'descricao') not in ('string','null')
    or jsonb_typeof(dados->'pix') is distinct from 'object'
    or exists(select from unnest(array['tipo_chave','chave_pix','beneficiario','whatsapp_organizador']) k
              where jsonb_typeof(dados->'pix'->k) is distinct from 'string')
    then raise exception 'Confira título, descrição, status e Pix.'; end if;
  if jsonb_typeof(dados->'valor_entrega') <> 'number' then raise exception 'Entrega inválida.'; end if;
  taxa := coalesce((dados->>'valor_entrega')::numeric,0);
  if taxa<0 then raise exception 'Entrega inválida.'; end if;
  origem := (dados->>'copiar_itens_de_barca_id')::uuid;
  if origem is not null and not exists(select from public.barcas where tenant_id=privado.tenant_atual() and id=origem and status='ENCERRADA')
    then raise exception 'Catálogo de origem inválido.'; end if;
  if modo not in ('SALDO_PAGOS','SALDO_LISTA','ESTOQUE_CHEIO')
    or jsonb_typeof(ajustes) <> 'array' then raise exception 'Modo ou ajustes de estoque inválidos.'; end if;
  if exists (
    select from jsonb_array_elements(ajustes) a
    left join public.itens_barca i on i.id=(a->>'item_origem_id')::uuid and i.barca_id=origem and i.ativo
    where i.id is null or jsonb_typeof(a->'incluir') is distinct from 'boolean'
      or (a ? 'quantidade_disponivel' and (jsonb_typeof(a->'quantidade_disponivel') <> 'number'
        or (a->>'quantidade_disponivel')::numeric < 0
        or (a->>'quantidade_disponivel')::numeric >= 100000000000
        or round((a->>'quantidade_disponivel')::numeric,3) <> (a->>'quantidade_disponivel')::numeric))
  ) or exists (
    select from jsonb_array_elements(ajustes) a group by (a->>'item_origem_id')::uuid having count(*) > 1
  ) then raise exception 'Confira os produtos e as quantidades de reuso.'; end if;

  insert into public.barcas(tenant_id,titulo,descricao,status,pix,valor_entrega,encerramento_em)
    values(privado.tenant_atual(),btrim(dados->>'titulo'),coalesce(dados->>'descricao',''),estado,dados->'pix',taxa,
      nullif(dados->>'encerramento_em','')::timestamptz)
    on conflict do nothing returning id into nova;
  if nova is null then raise exception 'Encerre a barca atual antes de criar uma nova.'; end if;
  insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
    quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,ordem,ativo)
    select nova,i.nome,i.unidade,i.passo_quantidade,i.quantidade_base_preco,
      s.saldo,i.meta_quantidade,i.preco_normal,i.preco_desconto,i.ordem,s.saldo > 0
    from public.itens_barca i
    left join privado.totais_lista t on t.item_barca_id=i.id
    left join jsonb_to_recordset(ajustes) a(item_origem_id uuid,incluir boolean,quantidade_disponivel numeric)
      on a.item_origem_id=i.id
    cross join lateral (
      select coalesce(a.quantidade_disponivel, greatest(0, i.quantidade_disponivel -
        case modo when 'SALDO_PAGOS' then coalesce(t.pago,0)
                  when 'SALDO_LISTA' then coalesce(t.total_lista,0) else 0 end)) as saldo
    ) s
    where i.barca_id=origem and i.ativo and coalesce(a.incluir,true);
  return public.ler_barca();
end $$;

revoke all on function public.ler_barca(uuid,text), public.ler_textos_sistema(text),
  public.criar_pedido(jsonb,timestamptz,text), public.editar_pedido(uuid,uuid,jsonb,text),
  public.cancelar_meu_pedido(uuid,uuid,text), public.alterar_status(uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.ler_barca(uuid,text), public.ler_textos_sistema(text),
  public.criar_pedido(jsonb,timestamptz,text), public.editar_pedido(uuid,uuid,jsonb,text),
  public.cancelar_meu_pedido(uuid,uuid,text), public.alterar_status(uuid,text,uuid,text) to anon,authenticated;

commit;
