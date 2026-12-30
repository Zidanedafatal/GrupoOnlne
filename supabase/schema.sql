-- Projeto novo. Execute uma vez no SQL Editor como postgres.
begin;
create schema if not exists privado;
revoke all on schema privado from public, anon, authenticated;
create table privado.gestores (
  id uuid primary key references auth.users(id) on delete cascade
);
alter table privado.gestores enable row level security;

create function public.e_gestor() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from privado.gestores where id = auth.uid())
$$;

create table public.barcas (
  id uuid primary key default gen_random_uuid(),
  titulo text not null check (btrim(titulo) <> ''),
  descricao text not null default '',
  status text not null default 'FECHADA' check (status in ('ABERTA','FECHADA')),
  encerramento_em timestamptz,
  pix jsonb not null check (
    jsonb_typeof(pix) = 'object' and pix ?& array['tipo_chave','chave_pix','beneficiario','whatsapp_organizador']
    and coalesce(pix->>'tipo_chave','') in ('CPF','CNPJ','EMAIL','TELEFONE','ALEATORIA')
    and coalesce(btrim(pix->>'chave_pix'),'') <> ''
    and coalesce(btrim(pix->>'beneficiario'),'') <> ''
    and coalesce(pix->>'whatsapp_organizador','') ~ '^[0-9]{10,13}$'
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.itens_barca (
  id uuid primary key default gen_random_uuid(),
  barca_id uuid not null references public.barcas on delete cascade,
  nome text not null check (btrim(nome) <> ''),
  unidade text not null check (unidade in ('g','kg','un','pct','cx')),
  passo_quantidade numeric(14,3) not null check (passo_quantidade > 0),
  quantidade_base_preco numeric(14,3) not null check (quantidade_base_preco > 0),
  quantidade_disponivel numeric(14,3) not null check (quantidade_disponivel >= 0),
  meta_quantidade numeric(14,3) not null check (meta_quantidade > 0),
  preco_normal numeric(12,2) not null check (preco_normal >= 0),
  preco_desconto numeric(12,2) not null check (preco_desconto between 0 and preco_normal),
  ativo boolean not null default true,
  ordem integer not null default 0,
  unique(barca_id,id)
);

create table public.pedidos (
  id uuid primary key default gen_random_uuid(),
  barca_id uuid not null references public.barcas on delete cascade,
  nome_cliente text not null check (length(btrim(nome_cliente)) between 1 and 150),
  whatsapp_cliente text not null check (whatsapp_cliente ~ '^[0-9]{10,13}$'),
  status text not null default 'AGUARDANDO_PIX'
    check (status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO','CANCELADO')),
  token_pix uuid not null default gen_random_uuid(),
  valor_pix numeric(14,2) not null check (valor_pix >= 0),
  comprovante_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(barca_id,id)
);
create index pedidos_status on public.pedidos(barca_id,status);

create table public.itens_pedido (
  id uuid primary key default gen_random_uuid(),
  barca_id uuid not null,
  pedido_id uuid not null,
  item_barca_id uuid not null,
  quantidade numeric(14,3) not null check (quantidade > 0),
  quantidade_base_preco numeric(14,3) not null check (quantidade_base_preco > 0),
  preco_unitario_normal numeric(12,2) not null check (preco_unitario_normal >= 0),
  preco_unitario_com_desconto numeric(12,2) not null check (preco_unitario_com_desconto between 0 and preco_unitario_normal),
  foreign key(barca_id,pedido_id) references public.pedidos(barca_id,id) on delete cascade,
  foreign key(barca_id,item_barca_id) references public.itens_barca(barca_id,id),
  unique(pedido_id,item_barca_id)
);
create index linhas_produto on public.itens_pedido(item_barca_id);

create table public.checklist_operacional (
  barca_id uuid primary key references public.barcas on delete cascade,
  compras jsonb not null default '{}' check (jsonb_typeof(compras) = 'object'),
  embalados uuid[] not null default '{}'
);

do $$
declare t text;
begin
  foreach t in array array['barcas','itens_barca','pedidos','itens_pedido','checklist_operacional'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public, anon, authenticated',t);
    execute format('grant select,insert,update,delete on public.%I to authenticated',t);
    execute format('create policy gestor on public.%I for all to authenticated
      using ((select public.e_gestor())) with check ((select public.e_gestor()))',t);
  end loop;
end $$;
grant select on public.barcas,public.itens_barca to anon;
create policy catalogo on public.barcas for select to anon, authenticated using (true);
create policy produtos on public.itens_barca for select to anon, authenticated using (ativo);

-- Internas: nenhuma permissão de chamada pelo navegador.
create view privado.reservas as
select l.item_barca_id,
  coalesce(sum(l.quantidade) filter(where p.status='PAGO'),0) as pago,
  coalesce(sum(l.quantidade) filter(where p.status='AGUARDANDO_CONFIRMACAO'),0) as aguardando
from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
where p.status in ('PAGO','AGUARDANDO_CONFIRMACAO')
group by l.item_barca_id;

create function privado.pedido(p public.pedidos) returns jsonb
language sql stable set search_path = '' as $$
  select (to_jsonb(p) - 'token_pix') || jsonb_build_object('itens',
    coalesce((select jsonb_agg(to_jsonb(l) - 'barca_id' order by l.id)
      from public.itens_pedido l where l.pedido_id = p.id),'[]'::jsonb))
$$;

-- Uma leitura consistente. Sem gestor, só retorna o próprio pedido pendente com o segredo da aba.
create function public.ler_barca(p_token uuid default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(b) || jsonb_build_object(
    'itens', coalesce((select jsonb_agg(to_jsonb(i) - 'ordem' order by i.ordem,i.id)
      from public.itens_barca i where i.barca_id=b.id and (i.ativo or public.e_gestor()
        or exists(select 1 from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
          where l.item_barca_id=i.id and p.token_pix=p_token and p.status='AGUARDANDO_PIX'))),'[]'::jsonb),
    'pedidos', coalesce((select jsonb_agg(privado.pedido(p) order by p.created_at)
      from public.pedidos p where p.barca_id=b.id and (public.e_gestor()
        or (p.token_pix=p_token and p.status='AGUARDANDO_PIX'))),'[]'::jsonb),
    'checklist', case when public.e_gestor() then (select to_jsonb(c)-'barca_id'
      from public.checklist_operacional c where c.barca_id=b.id) end,
    'total_pagos', (select count(*) from public.pedidos p where p.barca_id=b.id and p.status='PAGO'),
    'reservas', (select coalesce(jsonb_object_agg(i.id,jsonb_build_object(
      'quantidade_pago',coalesce(r.pago,0),'quantidade_aguardando_confirmacao',coalesce(r.aguardando,0))),'{}')
      from public.itens_barca i left join privado.reservas r on r.item_barca_id=i.id
      where i.barca_id=b.id and (i.ativo or public.e_gestor()))
  ) from public.barcas b order by b.created_at desc,b.id limit 1
$$;

create function public.criar_pedido(dados jsonb, versao timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.barcas; p public.pedidos; i public.itens_barca;
  linha jsonb; qtd numeric; pagos numeric; pendentes numeric; total numeric := 0;
begin
  select * into b from public.barcas where id=(dados->>'barca_id')::uuid for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Barca fechada.'; end if;
  if versao is not null and versao <> b.updated_at then raise exception 'A barca mudou. Revise o pedido.'; end if;
  if jsonb_typeof(dados->'itens') is distinct from 'array' or jsonb_array_length(dados->'itens')=0
    then raise exception 'Pedido sem itens.'; end if;
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0) returning * into p;
  for linha in select value from jsonb_array_elements(dados->'itens') loop
    select * into i from public.itens_barca where barca_id=b.id and ativo and id=(linha->>'item_barca_id')::uuid;
    if not found then raise exception 'Produto indisponível.'; end if;
    qtd := (linha->>'quantidade')::numeric;
    if jsonb_typeof(linha->'quantidade') is distinct from 'number' or qtd <= 0 or mod(qtd,i.passo_quantidade) <> 0
      then raise exception 'Quantidade inválida.'; end if;
    select pago,aguardando into pagos,pendentes from privado.reservas where item_barca_id=i.id;
    if qtd + coalesce(pagos,0) + coalesce(pendentes,0) > i.quantidade_disponivel
      then raise exception 'Estoque insuficiente.'; end if;
    insert into public.itens_pedido(barca_id,pedido_id,item_barca_id,quantidade,quantidade_base_preco,
      preco_unitario_normal,preco_unitario_com_desconto)
      values(b.id,p.id,i.id,qtd,i.quantidade_base_preco,i.preco_normal,i.preco_desconto);
    total := total + round(qtd * (case when pagos >= i.meta_quantidade then i.preco_desconto
      else i.preco_normal end) / i.quantidade_base_preco,2);
  end loop;
  update public.pedidos set valor_pix=total where id=p.id returning * into p;
  return jsonb_build_object('pedido',privado.pedido(p),'token',p.token_pix);
end $$;

create function public.alterar_status(p_id uuid, destino text, p_token uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.pedidos; b public.barcas;
begin
  select * into b from public.barcas where id=(select barca_id from public.pedidos
    where id=p_id and (token_pix=p_token or public.e_gestor())) for update;
  if not found then raise exception 'Pedido indisponível.'; end if;
  select * into strict p from public.pedidos where id=p_id and barca_id=b.id for update;
  if destino='AGUARDANDO_CONFIRMACAO' then
    if p_token is distinct from p.token_pix then raise exception 'Pedido indisponível.'; end if;
    if p.status=destino then return privado.pedido(p); end if;
    if p.status <> 'AGUARDANDO_PIX' or b.status <> 'ABERTA' then raise exception 'Confirmação indisponível.'; end if;
    if exists(select 1 from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
      left join privado.reservas r on r.item_barca_id=i.id where l.pedido_id=p.id
      and (not i.ativo or l.quantidade+coalesce(r.pago+r.aguardando,0)>i.quantidade_disponivel))
      then raise exception 'Estoque insuficiente. Contate o organizador.'; end if;
  elsif not public.e_gestor() or not (
    (p.status='AGUARDANDO_CONFIRMACAO' and destino in ('PAGO','CANCELADO','AGUARDANDO_PIX'))
    or (p.status='AGUARDANDO_PIX' and destino='CANCELADO'))
    then raise exception 'Transição não permitida.'; end if;
  update public.pedidos set status=destino,updated_at=clock_timestamp() where id=p.id returning * into p;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  return privado.pedido(p);
end $$;

create function public.salvar_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; item jsonb; pos int := 0; produto uuid;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where id=(dados->>'id')::uuid for update;
  if not found or b.updated_at is distinct from (dados->>'updated_at')::timestamptz
    then raise exception 'Barca alterada. Recarregue a página.'; end if;
  if jsonb_typeof(dados->'itens') is distinct from 'array' then raise exception 'Catálogo inválido.'; end if;
  update public.barcas set titulo=dados->>'titulo', descricao=dados->>'descricao', status=dados->>'status',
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
    if exists(select 1 from privado.reservas where item_barca_id=produto
      and pago+aguardando>(item->>'quantidade_disponivel')::numeric)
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
      preco_normal=excluded.preco_normal,preco_desconto=excluded.preco_desconto,ativo=excluded.ativo,ordem=excluded.ordem;
  end loop;
  return public.ler_barca();
end $$;

create function public.marcar_checklist(p_barca uuid, acao jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare alvo uuid := (acao->>'id')::uuid; marcado boolean := (acao->>'marcado')::boolean;
  incluir boolean := coalesce((acao->>'incluir')::boolean,false); qtd numeric;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  perform 1 from public.barcas where id=p_barca for update;
  if not found then raise exception 'Barca inválida.'; end if;
  insert into public.checklist_operacional(barca_id) values(p_barca) on conflict do nothing;
  if acao->>'tipo'='limpar' then
    delete from public.checklist_operacional where barca_id=p_barca;
  elsif acao->>'tipo'='compra' then
    select r.pago + case when incluir then r.aguardando else 0 end into qtd
      from privado.reservas r join public.itens_barca i on i.id=r.item_barca_id
      where i.barca_id=p_barca and i.id=alvo;
    if not found or qtd<=0 or qtd is distinct from (acao->>'quantidade')::numeric then raise exception 'Lista alterada.'; end if;
    update public.checklist_operacional set compras=case when marcado then
      compras || jsonb_build_object(alvo::text,qtd) else compras - alvo::text end where barca_id=p_barca;
  elsif acao->>'tipo'='embalar' then
    if not exists(select 1 from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
      where l.id=alvo and p.barca_id=p_barca and (p.status='PAGO' or (incluir and p.status='AGUARDANDO_CONFIRMACAO')))
      then raise exception 'Pedido fora da lista.'; end if;
    update public.checklist_operacional set embalados=case when marcado then
      array_append(array_remove(embalados,alvo),alvo) else array_remove(embalados,alvo) end where barca_id=p_barca;
  else raise exception 'Ação inválida.'; end if;
  return public.ler_barca();
end $$;

revoke execute on function public.e_gestor(), public.ler_barca(uuid), public.criar_pedido(jsonb,timestamptz),
  public.alterar_status(uuid,text,uuid), public.salvar_barca(jsonb), public.marcar_checklist(uuid,jsonb)
  from public, anon, authenticated;
grant execute on function public.ler_barca(uuid), public.criar_pedido(jsonb,timestamptz),
  public.alterar_status(uuid,text,uuid) to anon, authenticated;
grant execute on function public.e_gestor(), public.salvar_barca(jsonb), public.marcar_checklist(uuid,jsonb)
  to authenticated;
commit;
