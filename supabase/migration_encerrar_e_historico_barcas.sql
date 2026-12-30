-- Após migration_localizador_e_edicao_admin.sql. Mantém os pedidos e os tokens originais.
begin;

alter table public.barcas add column if not exists encerrada_em timestamptz;
do $$
declare nome text;
begin
  for nome in
    select c.conname from pg_constraint c
    join pg_attribute a on a.attrelid=c.conrelid and a.attnum=any(c.conkey)
    where c.conrelid='public.barcas'::regclass and c.contype='c' and a.attname='status'
  loop
    execute format('alter table public.barcas drop constraint %I',nome);
  end loop;
end $$;
alter table public.barcas add constraint barcas_status_check
  check(status in ('ABERTA','FECHADA','ENCERRADA'));

update public.barcas set status='ENCERRADA', encerrada_em=coalesce(encerrada_em,updated_at,now())
where id in (select id from public.barcas where status in ('ABERTA','FECHADA')
             order by created_at desc,id desc offset 1);
create unique index if not exists barcas_unica_ativa on public.barcas ((true))
  where status in ('ABERTA','FECHADA');

-- As RPCs serializam a escrita pela linha da barca. Evita contornar os bloqueios via REST.
revoke insert,update,delete on public.barcas,public.itens_barca,public.pedidos,
  public.itens_pedido,public.checklist_operacional from authenticated;
alter policy catalogo on public.barcas using (status in ('ABERTA','FECHADA'));
alter policy produtos on public.itens_barca using (ativo and exists(
  select 1 from public.barcas b where b.id=barca_id and b.status in ('ABERTA','FECHADA')));

create or replace function privado.detalhe_barca(p_token uuid, arquivo uuid) returns jsonb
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
  ) else '{}'::jsonb end from public.barcas b 
  where (arquivo is null and b.status in ('ABERTA','FECHADA'))
     or (b.id=arquivo and b.status='ENCERRADA' and public.e_gestor())
$$;
revoke execute on function privado.detalhe_barca(uuid,uuid) from public,anon,authenticated;

create or replace function public.ler_barca(p_token uuid default null) returns jsonb
language sql stable security definer set search_path='' as $$
  select privado.detalhe_barca(p_token,null)
$$;

create or replace function public.ler_barca_encerrada(p_barca_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  if p_barca_id is null then raise exception 'Barca inválida.'; end if;
  return privado.detalhe_barca(null,p_barca_id);
end $$;

create or replace function public.salvar_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; item jsonb; pos int := 0; produto uuid;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where id=(dados->>'id')::uuid for update;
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
      preco_normal=excluded.preco_normal,preco_desconto=excluded.preco_desconto,ativo=excluded.ativo,ordem=excluded.ordem;
  end loop;
  perform privado.recalcular_lista(b.id);
  return public.ler_barca();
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
    or (p.status='AGUARDANDO_PIX' and destino='CANCELADO'))
    then raise exception 'Transição não permitida.'; end if;
  if destino='AGUARDANDO_CONFIRMACAO' then perform privado.recalcular_lista(b.id); end if;
  update public.pedidos set status=destino,updated_at=clock_timestamp() where id=p.id returning * into p;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  if destino in ('CANCELADO','AGUARDANDO_PIX') then perform privado.recalcular_lista(b.id); end if;
  return privado.pedido(p);
end $$;

create or replace function public.marcar_checklist(p_barca uuid, acao jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare alvo uuid := (acao->>'id')::uuid; marcado boolean := (acao->>'marcado')::boolean;
  incluir boolean := coalesce(acao->>'incluir','false') in ('true','todos'); qtd numeric;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  perform 1 from public.barcas where id=p_barca for update;
  if (select status from public.barcas where id=p_barca)='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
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
    select sum(round(l.quantidade *
      case when t.total_lista >= i.meta_quantidade then l.preco_unitario_com_desconto
      else l.preco_unitario_normal end / l.quantidade_base_preco,2))
    into subtotal from public.itens_pedido l
      join public.itens_barca i on i.id=l.item_barca_id
      join privado.totais_lista t on t.item_barca_id=i.id
      where l.pedido_id=p.id;
  end if;

  update public.pedidos set nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    valor_entrega=entrega, valor_pix=subtotal+entrega, updated_at=clock_timestamp()
    where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return privado.pedido(p);
end $$;

create or replace function public.encerrar_barca(p_barca_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.barcas;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where id=p_barca_id for update;
  if not found then raise exception 'Barca inválida.'; end if;
  if b.status='ABERTA' then raise exception 'Feche a barca antes de encerrar.'; end if;
  if b.status='ENCERRADA' then raise exception 'Barca já encerrada.'; end if;
  update public.barcas set status='ENCERRADA',encerrada_em=clock_timestamp(),updated_at=clock_timestamp()
    where id=b.id returning * into b;
  return jsonb_build_object('id',b.id,'titulo',b.titulo,'status',b.status,'encerrada_em',b.encerrada_em);
end $$;

create or replace function public.criar_nova_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare nova uuid; origem uuid; estado text; taxa numeric;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  if exists(select from public.barcas where status in ('ABERTA','FECHADA')) then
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
  if origem is not null and not exists(select from public.barcas where id=origem and status='ENCERRADA')
    then raise exception 'Catálogo de origem inválido.'; end if;
  insert into public.barcas(titulo,descricao,status,pix,valor_entrega,encerramento_em)
    values(btrim(dados->>'titulo'),coalesce(dados->>'descricao',''),estado,dados->'pix',taxa,
      nullif(dados->>'encerramento_em','')::timestamptz)
    on conflict do nothing returning id into nova;
  if nova is null then raise exception 'Encerre a barca atual antes de criar uma nova.'; end if;
  insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
    quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,ordem)
    select nova,nome,unidade,passo_quantidade,quantidade_base_preco,
      quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,ordem
    from public.itens_barca where barca_id=origem and ativo;
  return public.ler_barca();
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
      where b.status='ENCERRADA' group by b.id
    ) r);
end $$;

revoke execute on function public.encerrar_barca(uuid),
  public.criar_nova_barca(jsonb),
  public.listar_barcas_encerradas(),
  public.ler_barca_encerrada(uuid) from public,anon,authenticated;
grant execute on function public.encerrar_barca(uuid),
  public.criar_nova_barca(jsonb),
  public.listar_barcas_encerradas(),
  public.ler_barca_encerrada(uuid) to authenticated;
commit;
