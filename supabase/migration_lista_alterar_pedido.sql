-- Incremental sobre schema.sql. Pode ser executada novamente.
begin;

create or replace view privado.totais_lista as
select l.item_barca_id,
  coalesce(sum(l.quantidade) filter(where p.status='AGUARDANDO_PIX'),0) anotado,
  coalesce(sum(l.quantidade) filter(where p.status='AGUARDANDO_CONFIRMACAO'),0) aguardando,
  coalesce(sum(l.quantidade) filter(where p.status='PAGO'),0) pago,
  sum(l.quantidade) total_lista
from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
where p.status <> 'CANCELADO'
group by l.item_barca_id;
revoke all on privado.totais_lista from public, anon, authenticated;

create or replace function public.ler_barca(p_token uuid default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(b) || jsonb_build_object(
    'itens', coalesce((select jsonb_agg(to_jsonb(i) - 'ordem' order by i.ordem,i.id)
      from public.itens_barca i where i.barca_id=b.id and (i.ativo or public.e_gestor()
        or exists(select 1 from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
          where l.item_barca_id=i.id and p.token_pix=p_token and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO')))),'[]'::jsonb),
    'pedidos', coalesce((select jsonb_agg(privado.pedido(p) order by p.created_at)
      from public.pedidos p where p.barca_id=b.id and (public.e_gestor()
        or (p.token_pix=p_token and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO')))),'[]'::jsonb),
    'pedido_token_id', (select p.id from public.pedidos p where p.barca_id=b.id and p.token_pix=p_token
      and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO')),
    'reservas', (select coalesce(jsonb_object_agg(i.id,
      jsonb_build_object('quantidade_na_lista',coalesce(t.total_lista,0)) ||
      case when public.e_gestor() then jsonb_build_object('quantidade_pago',coalesce(t.pago,0),
        'quantidade_anotada',coalesce(t.anotado,0),'quantidade_aguardando_confirmacao',coalesce(t.aguardando,0))
        else '{}'::jsonb end),'{}')
      from public.itens_barca i left join privado.totais_lista t on t.item_barca_id=i.id
      where i.barca_id=b.id and (i.ativo or public.e_gestor()))
  ) || case when public.e_gestor() then jsonb_build_object(
    'checklist',(select to_jsonb(c)-'barca_id' from public.checklist_operacional c where c.barca_id=b.id),
    'total_pagos',(select count(*) from public.pedidos p where p.barca_id=b.id and p.status='PAGO')
  ) else '{}'::jsonb end from public.barcas b order by b.created_at desc,b.id limit 1
$$;

-- Somente estimativas em aberto acompanham mudanças na lista.
create or replace function privado.recalcular_lista(barca uuid) returns void
language sql set search_path = '' as $$
  update public.pedidos p set valor_pix=v.total
  from (
    select l.pedido_id, sum(round(l.quantidade *
      case when t.total_lista >= i.meta_quantidade then l.preco_unitario_com_desconto
      else l.preco_unitario_normal end / l.quantidade_base_preco,2)) total
    from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
    join privado.totais_lista t on t.item_barca_id=i.id
    where l.barca_id=barca group by l.pedido_id
  ) v where p.id=v.pedido_id and p.status='AGUARDANDO_PIX' and p.valor_pix<>v.total
$$;

-- O chamador já bloqueou a barca. Excluir antes de somar desconta a reserva
-- antiga uma única vez. Qualquer exceção reverte toda a substituição.
create or replace function privado.substituir_itens(b public.barcas,p public.pedidos,dados jsonb) returns void
language plpgsql set search_path = '' as $$
declare linha jsonb; qtd numeric; existente numeric; i public.itens_barca;
begin
  if jsonb_typeof(dados->'itens') is distinct from 'array' or jsonb_array_length(dados->'itens')=0
    then raise exception 'Pedido sem itens.'; end if;
  update public.checklist_operacional c set embalados=array(
    select x from unnest(c.embalados) x where not exists
      (select 1 from public.itens_pedido l where l.pedido_id=p.id and l.id=x)
  ) where c.barca_id=b.id;
  delete from public.itens_pedido where pedido_id=p.id;
  for linha in select value from jsonb_array_elements(dados->'itens') loop
    select * into i from public.itens_barca where barca_id=b.id and ativo and id=(linha->>'item_barca_id')::uuid;
    if not found then raise exception 'Produto indisponível.'; end if;
    qtd := (linha->>'quantidade')::numeric;
    if jsonb_typeof(linha->'quantidade') is distinct from 'number' or qtd <= 0 or mod(qtd,i.passo_quantidade) <> 0
      then raise exception 'Quantidade inválida.'; end if;
    select total_lista into existente from privado.totais_lista where item_barca_id=i.id;
    if qtd + coalesce(existente,0) > i.quantidade_disponivel
      then raise exception 'Estoque insuficiente.'; end if;
    insert into public.itens_pedido(barca_id,pedido_id,item_barca_id,quantidade,quantidade_base_preco,
      preco_unitario_normal,preco_unitario_com_desconto)
      values(b.id,p.id,i.id,qtd,i.quantidade_base_preco,i.preco_normal,i.preco_desconto);
  end loop;
end $$;
revoke execute on function privado.recalcular_lista(uuid), privado.substituir_itens(public.barcas,public.pedidos,jsonb)
  from public,anon,authenticated;

create or replace function public.criar_pedido(dados jsonb, versao timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where id=(dados->>'barca_id')::uuid for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Barca fechada.'; end if;
  if versao is not null and versao <> b.updated_at then raise exception 'A barca mudou. Revise o pedido.'; end if;
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0) returning * into p;
  perform privado.substituir_itens(b,p,dados);
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return jsonb_build_object('pedido',privado.pedido(p),'token',p.token_pix);
end $$;

create or replace function public.editar_pedido(p_id uuid,p_token uuid,dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where id=(select barca_id from public.pedidos
    where id=p_id and token_pix=p_token) for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Pedido indisponível ou barca fechada.'; end if;
  select * into p from public.pedidos where id=p_id and token_pix=p_token and barca_id=b.id for update;
  if not found or p.status <> 'AGUARDANDO_PIX' then raise exception 'Pedido bloqueado para alterações.'; end if;
  perform privado.substituir_itens(b,p,dados);
  update public.pedidos set nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    updated_at=clock_timestamp() where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return privado.pedido(p);
end $$;

create or replace function public.cancelar_meu_pedido(p_id uuid,p_token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where id=(select barca_id from public.pedidos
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

create or replace function public.alterar_status(p_id uuid, destino text, p_token uuid default null) returns jsonb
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
    if p.status <> 'AGUARDANDO_PIX' then raise exception 'Confirmação indisponível.'; end if;
    if exists(select 1 from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
      left join privado.totais_lista r on r.item_barca_id=i.id where l.pedido_id=p.id
      and (coalesce(r.total_lista,0)>i.quantidade_disponivel))
      then raise exception 'Estoque insuficiente. Contate o organizador.'; end if;
  elsif not public.e_gestor() or not (
    (p.status='AGUARDANDO_CONFIRMACAO' and destino in ('PAGO','CANCELADO','AGUARDANDO_PIX'))
    or (p.status='AGUARDANDO_PIX' and destino='CANCELADO'))
    then raise exception 'Transição não permitida.'; end if;
  if destino='AGUARDANDO_CONFIRMACAO' then perform privado.recalcular_lista(b.id); end if;
  update public.pedidos set status=destino,updated_at=clock_timestamp() where id=p.id returning * into p;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  if destino in ('CANCELADO','AGUARDANDO_PIX') then perform privado.recalcular_lista(b.id); end if;
  return privado.pedido(p);
end $$;

create or replace function public.salvar_barca(dados jsonb) returns jsonb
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
      preco_normal=excluded.preco_normal,preco_desconto=excluded.preco_desconto,ativo=excluded.ativo,ordem=excluded.ordem;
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
  perform 1 from public.barcas where id=p_barca for update;
  if not found then raise exception 'Barca inválida.'; end if;
  insert into public.checklist_operacional(barca_id) values(p_barca) on conflict do nothing;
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

revoke execute on function public.editar_pedido(uuid,uuid,jsonb), public.cancelar_meu_pedido(uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.editar_pedido(uuid,uuid,jsonb), public.cancelar_meu_pedido(uuid,uuid)
  to anon,authenticated;
commit;
