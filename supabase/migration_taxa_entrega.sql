-- Executar após migration_lista_alterar_pedido.sql. Não altera as leituras públicas.
begin;

alter table public.barcas add column if not exists valor_entrega numeric(12,2)
  not null default 0 check (valor_entrega >= 0);
alter table public.pedidos add column if not exists valor_entrega numeric(12,2)
  not null default 0 check (valor_entrega >= 0);

-- A entrega é somada uma única vez, fora da soma dos itens com desconto.
create or replace function privado.recalcular_lista(barca uuid) returns void
language sql set search_path = '' as $$
  update public.pedidos p set valor_pix=v.total + p.valor_entrega
  from (
    select l.pedido_id, sum(round(l.quantidade *
      case when t.total_lista >= i.meta_quantidade then l.preco_unitario_com_desconto
      else l.preco_unitario_normal end / l.quantidade_base_preco,2)) total
    from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
    join privado.totais_lista t on t.item_barca_id=i.id
    where l.barca_id=barca group by l.pedido_id
  ) v where p.id=v.pedido_id and p.status='AGUARDANDO_PIX' and p.valor_pix<>v.total + p.valor_entrega
$$;

create or replace function public.salvar_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; item jsonb; pos int := 0; produto uuid;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where id=(dados->>'id')::uuid for update;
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
      preco_normal=excluded.preco_normal,preco_desconto=excluded.preco_desconto,ativo=excluded.ativo,ordem=excluded.ordem;
  end loop;
  perform privado.recalcular_lista(b.id);
  return public.ler_barca();
end $$;

create or replace function public.criar_pedido(dados jsonb, versao timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where id=(dados->>'barca_id')::uuid for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Barca fechada.'; end if;
  if versao is not null and versao <> b.updated_at then raise exception 'A barca mudou. Revise o pedido.'; end if;
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix,valor_entrega)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0,b.valor_entrega) returning * into p;
  perform privado.substituir_itens(b,p,dados);
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return jsonb_build_object('pedido',privado.pedido(p),'token',p.token_pix);
end $$;

-- A edição substitui os itens e preserva a taxa registrada no pedido.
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

revoke execute on function privado.recalcular_lista(uuid), public.salvar_barca(jsonb),
  public.criar_pedido(jsonb,timestamptz), public.editar_pedido(uuid,uuid,jsonb)
  from public,anon,authenticated;
grant execute on function public.salvar_barca(jsonb) to authenticated;
grant execute on function public.criar_pedido(jsonb,timestamptz), public.editar_pedido(uuid,uuid,jsonb)
  to anon,authenticated;
commit;
