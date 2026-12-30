begin;

-- As constraints numéricas já aceitam 1. A base de preço é independente do passo.
update public.itens_barca set passo_quantidade=1
where lower(unidade) in ('g','gr','grama','gramas') and passo_quantidade=100;

-- privado.pedido já usa to_jsonb(l) nas leituras autorizadas.
alter table public.itens_pedido add column if not exists divisao_separacao jsonb;

create or replace function privado.validar_divisao(partes jsonb, qtd numeric, passo numeric)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare pacote jsonb; soma numeric := 0;
begin
  if partes is null or partes='null'::jsonb then return null; end if;
  if jsonb_typeof(partes)<>'array' then raise exception 'Informe uma lista de pacotes.'; end if;
  if jsonb_array_length(partes)>20 then raise exception 'Máximo de 20 pacotes.'; end if;
  if jsonb_array_length(partes)=0 then return null; end if;
  for pacote in select value from jsonb_array_elements(partes) loop
    if jsonb_typeof(pacote)<>'number' then raise exception 'Pacote deve ser numérico.'; end if;
    if pacote::numeric<=0 or mod(pacote::numeric,passo)<>0 then
      raise exception 'Pacote deve ser positivo e múltiplo de %.', passo;
    end if;
    soma := soma + pacote::numeric;
  end loop;
  if soma<>qtd then raise exception 'A soma dos pacotes deve ser igual à quantidade.'; end if;
  return case when jsonb_array_length(partes)>1 then partes end;
end $$;
revoke execute on function privado.validar_divisao(jsonb,numeric,numeric) from public,anon,authenticated;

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
      preco_unitario_normal,preco_unitario_com_desconto,divisao_separacao)
      values(b.id,p.id,i.id,qtd,i.quantidade_base_preco,i.preco_normal,i.preco_desconto,
        privado.validar_divisao(linha->'divisao_separacao',qtd,i.passo_quantidade));
  end loop;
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

commit;
