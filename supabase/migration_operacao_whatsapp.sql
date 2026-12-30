-- Aplicar depois de migration_encerrar_e_historico_barcas.sql
begin;
alter table public.pedidos add column if not exists observacao text not null default ''
  check (length(observacao)<=200);

-- O gatilho existente continua sendo a única fonte da sequência diária.
create or replace function privado.pedido(p public.pedidos) returns jsonb
language sql stable set search_path = '' as $$
  select (to_jsonb(p) - 'token_pix') || jsonb_build_object(
    'numero_pedido_dia',p.numero_pedido,
    'codigo_pedido',to_char(p.data_pedido,'YYYYMMDD') || '-' || p.numero_pedido,
    'itens',coalesce((select jsonb_agg(to_jsonb(l) - 'barca_id' order by l.id)
      from public.itens_pedido l where l.pedido_id=p.id),'[]'::jsonb))
$$;

-- Preços capturados no pedido, metas atuais e arredondamento por linha.
create or replace view privado.subtotais_pedido as
  select l.pedido_id,l.barca_id,sum(round(l.quantidade *
      case when t.total_lista >= i.meta_quantidade then l.preco_unitario_com_desconto
      else l.preco_unitario_normal end / l.quantidade_base_preco,2)) total
  from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
  join privado.totais_lista t on t.item_barca_id=i.id
  group by l.barca_id,l.pedido_id;
revoke all on privado.subtotais_pedido from public,anon,authenticated;

create or replace function privado.recalcular_lista(barca uuid) returns void
language sql set search_path = '' as $$
  update public.pedidos p set valor_pix=v.total + p.valor_entrega
  from privado.subtotais_pedido v
  where v.barca_id=barca and p.id=v.pedido_id and p.status='AGUARDANDO_PIX'
    and p.valor_pix is distinct from v.total + p.valor_entrega
$$;

create or replace function public.criar_pedido(dados jsonb, versao timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where id=(dados->>'barca_id')::uuid for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Barca fechada.'; end if;
  if versao is not null and versao <> b.updated_at then raise exception 'A barca mudou. Revise o pedido.'; end if;
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix,valor_entrega,observacao)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0,b.valor_entrega,left(btrim(coalesce(dados->>'observacao','')),200)) returning * into p;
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
  update public.pedidos set observacao=case when dados ? 'observacao' then left(btrim(coalesce(dados->>'observacao','')),200) else p.observacao end,
    nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    updated_at=clock_timestamp() where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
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
  select * into b from public.barcas where id=(select barca_id from public.pedidos where id=p_id) for update;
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
  end if;

  update public.pedidos set observacao=case when dados ? 'observacao' then left(btrim(coalesce(dados->>'observacao','')),200) else p.observacao end,
    nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    valor_entrega=entrega, valor_pix=subtotal+entrega, updated_at=clock_timestamp()
    where id=p.id;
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
  select * into b from public.barcas where id=(dados->>'barca_id')::uuid for update;
  if not found then raise exception 'Barca inválida.'; end if;
  if b.status='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
  estado := coalesce(dados->>'status_inicial',dados->>'status','AGUARDANDO_PIX');
  if estado not in ('AGUARDANDO_PIX','PAGO') then raise exception 'Status inicial inválido.'; end if;
  if jsonb_typeof(dados->'valor_entrega') <> 'number' then raise exception 'Valor de entrega inválido.'; end if;
  entrega := coalesce((dados->>'valor_entrega')::numeric,b.valor_entrega);
  if entrega < 0 then raise exception 'Valor de entrega inválido.'; end if;

  -- Primeiro anota para incluir as próprias quantidades na meta antes de travar o valor.
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix,valor_entrega,observacao)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0,entrega,left(btrim(coalesce(dados->>'observacao','')),200))
    returning * into p;
  perform privado.substituir_itens(b,p,dados);
  perform privado.recalcular_lista(b.id);
  update public.pedidos set status=estado where id=p.id returning * into p;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  return privado.pedido(p);
end $$;

revoke execute on function public.criar_pedido_admin(jsonb) from public,anon,authenticated;
grant execute on function public.criar_pedido_admin(jsonb) to authenticated;
commit;
