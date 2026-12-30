-- Após migration_ambiente_teste_isolado.sql. CREATE OR REPLACE mantém as permissões.
begin;

-- A vitrine sem slug aponta para a loja principal.
create or replace function public.ler_barca(p_token uuid default null,p_ambiente text default 'principal') returns jsonb
language sql stable security definer set search_path='' as $$
  select privado.detalhe_barca(p_token,null,p_ambiente)
$$;

create or replace function public.ler_textos_sistema(p_ambiente text default 'principal') returns jsonb
language sql stable security definer set search_path = '' as $$
  select textos || jsonb_strip_nulls(jsonb_build_object(
    'comprovante_cliente', templates_whatsapp->>'comprovante_cliente'
  ))
  from public.configuracoes_sistema where tenant_id=privado.tenant_loja(p_ambiente)
$$;

create or replace function public.criar_pedido(dados jsonb, versao timestamptz default null, p_ambiente text default 'principal') returns jsonb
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

create or replace function public.editar_pedido(p_id uuid,p_token uuid,dados jsonb, p_ambiente text default 'principal') returns jsonb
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

create or replace function public.cancelar_meu_pedido(p_id uuid,p_token uuid, p_ambiente text default 'principal') returns jsonb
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

create or replace function public.alterar_status(p_id uuid, destino text, p_token uuid default null, p_ambiente text default 'principal') returns jsonb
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

-- O histórico usa o ambiente da sessão e continua exclusivo do gestor.
create or replace function public.ler_barca_encerrada(p_barca_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  if p_barca_id is null then raise exception 'Barca inválida.'; end if;
  return privado.detalhe_barca(null,p_barca_id,public.meu_ambiente());
end $$;

-- Após uma gravação, devolver a barca do gestor, sem depender do padrão da loja.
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
  return public.ler_barca_admin();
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
  return public.ler_barca_admin();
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
  return public.ler_barca_admin();
end $$;

commit;
