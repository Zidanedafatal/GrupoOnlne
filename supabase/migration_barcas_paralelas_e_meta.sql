-- Após migration_reordenar_itens_barca.sql. As assinaturas de leitura ganham um ID opcional.
begin;
drop index if exists public.barcas_ativa_por_tenant;
create index barcas_ativas_loja on public.barcas(tenant_id,status,created_at desc)
  where status <> 'ENCERRADA';
alter table public.barcas
  add column tipo text not null default 'normal' check(tipo in ('normal','meta')),
  add column meta_total numeric,
  add column pagamentos_liberados boolean not null default true,
  add constraint meta_valida check (
    (tipo='normal' and meta_total is null and pagamentos_liberados) or
    (tipo='meta' and meta_total is not null and meta_total>0 and meta_total<'Infinity'::numeric)
  );
alter table public.itens_barca add column sob_encomenda boolean not null default false;

-- A consulta pública nunca ganha privilégios administrativos pelo token.
drop function public.ler_barca_admin();
drop function public.ler_barca(uuid,text);
create function privado.ler_rodada(p_token uuid, p_ambiente text, p_barca uuid, admin boolean)
returns jsonb language sql stable security definer set search_path='' as $$
  with ativas as (
    select b.*, coalesce((
      select sum(t.total_lista) from public.itens_barca i
      join privado.totais_lista t on t.item_barca_id=i.id where i.barca_id=b.id
    ),0) total_reservado
    from public.barcas b
    where b.tenant_id=case when admin then privado.tenant_atual() else privado.tenant_loja(p_ambiente) end
      and b.status in ('ABERTA','FECHADA')
  ), resumos as (
    select id,status,created_at,jsonb_build_object('id',id,'titulo',titulo,'status',status,'tipo',tipo,
      'encerramento_em',encerramento_em,'meta_total',meta_total,'total_reservado',total_reservado,
      'pagamentos_liberados',pagamentos_liberados) resumo from ativas
  )
  select (case when admin or b.pagamentos_liberados then to_jsonb(b)-'tenant_id'
    else (to_jsonb(b)-'tenant_id'-'pix') || jsonb_build_object('whatsapp_organizador',b.pix->>'whatsapp_organizador')
    end) || jsonb_build_object('barcas_abertas',coalesce((
      select jsonb_agg(resumo order by created_at desc,id) from resumos where status='ABERTA'
    ),'[]'::jsonb)) || case when admin then jsonb_build_object('barcas_fechadas',coalesce((
      select jsonb_agg(resumo order by created_at desc,id) from resumos where status='FECHADA'
    ),'[]'::jsonb)) else '{}'::jsonb end || coalesce((
    select jsonb_build_object('link_grupo_pagos',c.link_grupo_pagos)
    from public.configuracoes_sistema c
    where c.tenant_id=b.tenant_id and c.link_grupo_pagos is not null and (
      (admin and p_token is null) or exists (
        select 1 from public.pedidos p
        where p.barca_id=b.id and p.token_pix=p_token
          and (p.status='PAGO' or (p.status='AGUARDANDO_CONFIRMACAO'
            and c.modo_liberacao_grupo_pagos='ao_informar'))
      )
    )
  ),'{}'::jsonb) || jsonb_build_object(
    'itens', coalesce((select jsonb_agg(to_jsonb(i) - 'ordem' order by i.ordem,i.id)
      from public.itens_barca i where i.barca_id=b.id and (i.ativo or admin
        or exists(select 1 from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
          where l.item_barca_id=i.id and p.token_pix=p_token and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')))),'[]'::jsonb),
    'pedidos', coalesce((select jsonb_agg(privado.pedido(p) order by p.created_at)
      from public.pedidos p where p.barca_id=b.id and (admin
        or (p.token_pix=p_token and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')))),'[]'::jsonb),
    'pedido_token_id', (select p.id from public.pedidos p where p.barca_id=b.id and p.token_pix=p_token
      and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')),
    'reservas', (select coalesce(jsonb_object_agg(i.id,
      jsonb_build_object('quantidade_na_lista',coalesce(t.total_lista,0)) ||
      case when admin then jsonb_build_object('quantidade_pago',coalesce(t.pago,0),
        'quantidade_anotada',coalesce(t.anotado,0),'quantidade_aguardando_confirmacao',coalesce(t.aguardando,0))
        else '{}'::jsonb end),'{}')
      from public.itens_barca i left join privado.totais_lista t on t.item_barca_id=i.id
      where i.barca_id=b.id and (i.ativo or admin))
  ) || case when admin then jsonb_build_object(
    'checklist',(select to_jsonb(c)-'barca_id'-'tenant_id' from public.checklist_operacional c where c.barca_id=b.id),
    'total_pagos',(select count(*) from public.pedidos p where p.barca_id=b.id and p.status='PAGO')
  ) else '{}'::jsonb end
  from ativas b where p_barca is null or b.id=p_barca
  order by exists(select from public.pedidos p where p.barca_id=b.id and p.token_pix=p_token) desc,
    (b.status='ABERTA') desc, b.created_at desc,b.id limit 1
$$;
revoke all on function privado.ler_rodada(uuid,text,uuid,boolean) from public,anon,authenticated;

create function public.ler_barca_admin(p_barca uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  return privado.ler_rodada(null,null,p_barca,true);
end $$;
create function public.ler_barca(p_token uuid default null,p_ambiente text default 'principal',p_barca uuid default null)
returns jsonb language sql stable security definer set search_path='' as $$
  select privado.ler_rodada(p_token,p_ambiente,p_barca,false)
$$;
revoke all on function public.ler_barca_admin(uuid), public.ler_barca(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.ler_barca_admin(uuid) to authenticated;
grant execute on function public.ler_barca(uuid,text,uuid) to anon,authenticated;

create function public.liberar_pagamentos_barca(p_barca uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  update public.barcas set pagamentos_liberados=true,updated_at=clock_timestamp()
    where id=p_barca and tenant_id=privado.tenant_atual() and tipo='meta' and status<>'ENCERRADA';
  if not found then raise exception 'Barca indisponível.'; end if;
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    perform realtime.send('{}'::jsonb,'ordem','vitrine-'||p_barca::text,false);
  end if;
  return public.ler_barca_admin(p_barca);
end $$;

-- A autorização temporária de inclusão vale apenas para este INSERT, como na importação do estoque.
create function public.adicionar_encomenda_barca(p_barca uuid,p_nome text,p_unidade text,p_preco numeric,p_passo numeric)
returns jsonb language plpgsql security definer set search_path='' as $$
declare b public.barcas;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where id=p_barca and tenant_id=privado.tenant_atual()
    and tipo='meta' and status<>'ENCERRADA' for update;
  if not found then raise exception 'Barca indisponível.'; end if;
  if not coalesce(btrim(p_nome)<>'' and p_passo>0 and p_passo=round(p_passo,3)
    and p_preco>=0 and p_preco=round(p_preco,2) and p_preco<'Infinity'::numeric and p_passo<'Infinity'::numeric,false)
    then raise exception 'Confira nome, preço e passo.'; end if;
  -- A meta é um mínimo coletivo. Sem estoque físico, a disponibilidade usa o limite de numeric(14,3).
  insert into privado.importacoes_barca values(b.id);
  insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
    quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,ordem,sob_encomenda)
    values(b.id,btrim(p_nome),p_unidade,p_passo,1,99999999999.999,b.meta_total,p_preco,p_preco,
      (select coalesce(max(ordem),0)+1 from public.itens_barca where barca_id=b.id),true);
  delete from privado.importacoes_barca where barca_id=b.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  return public.ler_barca_admin(b.id);
end $$;
revoke all on function public.liberar_pagamentos_barca(uuid),public.adicionar_encomenda_barca(uuid,text,text,numeric,numeric) from public,anon,authenticated;
grant execute on function public.liberar_pagamentos_barca(uuid),public.adicionar_encomenda_barca(uuid,text,text,numeric,numeric) to authenticated;

CREATE OR REPLACE FUNCTION privado.criar_nova_barca(dados jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare nova uuid; origem uuid; estado text; taxa numeric;
  modo text := coalesce(dados->>'modo_copia_estoque','SALDO_PAGOS');
  ajustes jsonb := coalesce(dados->'itens_reuso','[]'::jsonb);
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;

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

  insert into public.barcas(tenant_id,titulo,descricao,status,pix,valor_entrega,encerramento_em,tipo,meta_total,pagamentos_liberados)
    values(privado.tenant_atual(),btrim(dados->>'titulo'),coalesce(dados->>'descricao',''),estado,dados->'pix',taxa,
      nullif(dados->>'encerramento_em','')::timestamptz,coalesce(dados->>'tipo','normal'),
      (dados->>'meta_total')::numeric,coalesce(dados->>'tipo','normal')='normal') returning id into nova;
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
    where i.barca_id=origem and i.ativo and not i.sob_encomenda and coalesce(a.incluir,true);
  return public.ler_barca_admin(nova);
end $function$;

CREATE OR REPLACE FUNCTION public.criar_nova_barca(dados jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare nova uuid; ids jsonb:=coalesce(dados->'produtos_estoque','[]'); total integer;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  if dados->>'copiar_itens_de_barca_id' is not null and
    (public.meu_papel()<>'ceo' or jsonb_array_length(ids)>0) then
    raise exception 'Seleção de estoque inválida.'; end if;
  if jsonb_array_length(ids)=0 then return privado.criar_nova_barca(dados); end if;

  nova:=(privado.criar_nova_barca(dados)->>'id')::uuid;
  insert into privado.importacoes_barca values(nova);
  -- Revalidar IDs e saldo sob bloqueio. Ignorar quaisquer preços enviados pelo navegador.
  with liberados as (
    select * from privado.estoque_produtos
    where tenant_id=privado.tenant_atual() and disponivel_barca and estoque_atual>0
      and id in (select value::uuid from jsonb_array_elements_text(ids))
    order by id for share
  )
  insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
    quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,preco_promocional,promocao_ativa,ordem)
  select nova,nome,unidade,passo_quantidade,quantidade_base_preco,
    estoque_atual,meta_quantidade,preco_normal,preco_desconto,
    case when promocao_ativa then preco_promocional end,promocao_ativa,row_number() over(order by nome,id)
  from liberados;
  get diagnostics total=row_count;
  if total<>jsonb_array_length(ids) then raise exception 'Produto indisponível ou repetido. Atualize a lista.'; end if;
  delete from privado.importacoes_barca where barca_id=nova;
  return public.ler_barca_admin(nova);
end $function$;

CREATE OR REPLACE FUNCTION public.salvar_barca(dados jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  return public.ler_barca_admin(b.id);
end $function$;

CREATE OR REPLACE FUNCTION public.marcar_checklist(p_barca uuid, acao jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  return public.ler_barca_admin(p_barca);
end $function$;

CREATE OR REPLACE FUNCTION public.adicionar_produto_barca(p_barca uuid, p_produto uuid, p_quantidade numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare loja uuid:=privado.tenant_atual(); e privado.estoque_produtos; qtd numeric;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  perform 1 from public.barcas where id=p_barca and tenant_id=loja and status<>'ENCERRADA' for update;
  if not found then raise exception 'Barca indisponível.'; end if;
  select * into e from privado.estoque_produtos where tenant_id=loja and id=p_produto
    and disponivel_barca and estoque_atual>0 for share;
  if not found then raise exception 'Produto indisponível. Atualize o catálogo.'; end if;
  qtd:=coalesce(p_quantidade,e.estoque_atual);
  if qtd<=0 or qtd>e.estoque_atual or qtd<>round(qtd,3) or
    (p_quantidade is not null and e.unidade in ('un','cx','pct') and e.passo_quantidade>=1 and qtd<>trunc(qtd))
    then raise exception 'Quantidade inválida ou acima do saldo.'; end if;
  if exists(select from public.itens_barca i left join privado.vinculos_estoque v on v.item_id=i.id
    where i.barca_id=p_barca and i.ativo and (v.produto_id=e.id or privado.nome_estoque(i.nome)=privado.nome_estoque(e.nome)))
    then raise exception 'Produto já incluído na barca.'; end if;

  -- Escopo da autorização de inserção do gestor. O trigger vincular_item_estoque registra o vínculo.
  insert into privado.importacoes_barca values(p_barca);
  insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
    quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,preco_promocional,promocao_ativa,ordem)
  values(p_barca,e.nome,e.unidade,e.passo_quantidade,e.quantidade_base_preco,qtd,e.meta_quantidade,
    e.preco_normal,e.preco_desconto,case when e.promocao_ativa then e.preco_promocional end,e.promocao_ativa,
    (select coalesce(max(ordem),0)+1 from public.itens_barca where barca_id=p_barca));
  delete from privado.importacoes_barca where barca_id=p_barca;
  update public.barcas set updated_at=clock_timestamp() where id=p_barca;
  return public.ler_barca_admin(p_barca);
end $function$;

CREATE OR REPLACE FUNCTION public.reordenar_itens_barca(p_barca uuid, p_itens uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare loja uuid:=privado.tenant_atual(); total integer;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  perform 1 from public.barcas where id=p_barca and tenant_id=loja and status<>'ENCERRADA' for update;
  if not found then raise exception 'Barca indisponível.'; end if;

  -- Permutação completa, inclusive itens inativos preservados por pedidos anteriores.
  select count(*) into total from public.itens_barca where barca_id=p_barca;
  if p_itens is null or cardinality(p_itens)<>total or
    (select count(distinct i.id) from public.itens_barca i
      where i.barca_id=p_barca and i.id=any(p_itens))<>total then
    raise exception 'Lista de produtos inválida ou desatualizada.';
  end if;
  update public.itens_barca i set ordem=pos.n
    from unnest(p_itens) with ordinality pos(id,n)
    where i.barca_id=p_barca and i.id=pos.id and i.ordem is distinct from pos.n;
  update public.barcas set updated_at=clock_timestamp() where id=p_barca;
  insert into public.revisoes_pagamento(ambiente)
    select ambiente from privado.gestores where id=loja and ambiente is not null
    on conflict(ambiente) do update set revisao=gen_random_uuid();

  -- Só um aviso para a vitrine. A leitura continua na RPC pública da loja.
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    perform realtime.send('{}'::jsonb,'ordem','vitrine-'||p_barca::text,false);
  end if;
  return public.ler_barca_admin(p_barca);
end $function$;

CREATE OR REPLACE FUNCTION privado.vincular_item_estoque()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  insert into privado.vinculos_estoque
    select new.id,e.id from public.barcas b join privado.estoque_produtos e on e.tenant_id=b.tenant_id
    where not new.sob_encomenda and b.id=new.barca_id and privado.nome_estoque(e.nome)=privado.nome_estoque(new.nome)
    on conflict do nothing;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.salvar_estoque(p_produto uuid, p_versao uuid, p_dados jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  loja uuid:=privado.tenant_atual();
  anterior text;
  produto uuid;
  e privado.estoque_produtos;
  barca uuid;
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;

  -- Mesma ordem de bloqueio de adicionar_produto_barca e definir_status_pagamento.
  perform 1 from public.barcas where tenant_id=loja and status<>'ENCERRADA' order by id for update;
  select privado.nome_estoque(nome) into anterior from privado.estoque_produtos
    where id=p_produto and tenant_id=loja;
  produto:=privado.salvar_estoque(p_produto,p_versao,p_dados);
  select * into strict e from privado.estoque_produtos where id=produto and tenant_id=loja;

  -- Recuperar vínculos legados pelo nome sem substituir um vínculo existente.
  insert into privado.vinculos_estoque(item_id,produto_id)
    select i.id,produto from public.itens_barca i join public.barcas b on b.id=i.barca_id
    where b.tenant_id=loja and b.status<>'ENCERRADA'
      and not i.sob_encomenda and privado.nome_estoque(i.nome)=coalesce(anterior,privado.nome_estoque(e.nome))
    on conflict (item_id) do nothing;

  for barca in
    with alterados as (
      update public.itens_barca i set nome=e.nome,unidade=e.unidade,
        passo_quantidade=e.passo_quantidade,quantidade_base_preco=e.quantidade_base_preco,
        meta_quantidade=e.meta_quantidade,preco_normal=e.preco_normal,preco_desconto=e.preco_desconto,
        preco_promocional=case when e.promocao_ativa then e.preco_promocional end,
        promocao_ativa=e.promocao_ativa,quantidade_disponivel=least(i.quantidade_disponivel,e.estoque_atual)
      from privado.vinculos_estoque v,public.barcas b
      where v.item_id=i.id and v.produto_id=produto and b.id=i.barca_id
        and b.tenant_id=loja and b.status<>'ENCERRADA'
      returning i.barca_id
    ) select distinct barca_id from alterados
  loop
    perform privado.recalcular_lista(barca);
    update public.barcas set updated_at=clock_timestamp() where id=barca and tenant_id=loja;
    -- O aviso normal do catálogo só cobre produtos liberados ou recém-desativados.
    if not e.disponivel_barca then
      insert into public.revisoes_pagamento(ambiente)
        select ambiente from privado.gestores where id=loja and ambiente is not null
        on conflict(ambiente) do update set revisao=gen_random_uuid();
    end if;
  end loop;
  return produto;
end $function$;

CREATE OR REPLACE FUNCTION privado.movimentar_pagamento(p pedidos, retirar boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare linha record;
begin
  if p.tenant_id is distinct from privado.tenant_atual() or not public.e_gestor() then
    raise exception 'Acesso restrito.'; end if;
  if not retirar then
    perform privado.estornar_baixa(p);
    return;
  end if;
  insert into privado.vinculos_estoque
    select i.id,e.id from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
      join privado.estoque_produtos e on e.tenant_id=p.tenant_id and privado.nome_estoque(e.nome)=privado.nome_estoque(i.nome)
    where l.pedido_id=p.id and not i.sob_encomenda on conflict do nothing;
  if exists(select from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
    left join privado.vinculos_estoque v on v.item_id=i.id
    left join privado.estoque_produtos e on e.id=v.produto_id and e.tenant_id=p.tenant_id
    where l.pedido_id=p.id and not i.sob_encomenda and (e.id is null or i.unidade<>e.unidade)) then
    raise exception 'Confira o cadastro e a unidade dos itens no estoque permanente antes de confirmar.'; end if;
  for linha in select e.id,e.estoque_atual,e.unidade,q.total from privado.estoque_produtos e
    join (select v.produto_id,sum(l.quantidade) total from public.itens_pedido l
      join privado.vinculos_estoque v on v.item_id=l.item_barca_id join public.itens_barca i on i.id=l.item_barca_id where l.pedido_id=p.id and not i.sob_encomenda group by v.produto_id) q
      on q.produto_id=e.id where e.tenant_id=p.tenant_id order by e.id for update of e
  loop
    insert into privado.baixas_pedido values(p.id,linha.id,linha.unidade,least(linha.total,linha.estoque_atual));
    update privado.estoque_produtos set estoque_atual=greatest(0,estoque_atual-linha.total),versao=gen_random_uuid()
      where tenant_id=p.tenant_id and id=linha.id;
  end loop;
end $function$;

CREATE OR REPLACE FUNCTION privado.sincronizar_pagamento()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if (new.status in ('AGUARDANDO_CONFIRMACAO','PAGO') or new.status_pagamento in ('pago','pagar_depois'))
      and exists(select from public.barcas where id=new.barca_id and not pagamentos_liberados) then
    raise exception 'Pagamentos ainda não liberados.';
  end if;
  if new.status='CANCELADO' then
    new.status_pagamento:='pendente';
  elsif new.status='PAGO' then
    new.status_pagamento:='pago';
  elsif new.status_pagamento='pago' then
    new.status_pagamento:='pendente';
  end if;

  -- O aviso de Pix não é uma decisão da equipe e mantém a baixa anterior.
  if new.status='AGUARDANDO_CONFIRMACAO' then return new; end if;

  if new.status_pagamento in ('pago','pagar_depois') then
    if not old.estoque_baixado then
      perform privado.movimentar_pagamento(new,true);
    end if;
    new.estoque_baixado:=true;
  else
    if old.estoque_baixado then
      perform privado.estornar_baixa(old);
    end if;
    new.estoque_baixado:=false;
  end if;

  if new.status_pagamento='pago' then
    if old.status_pagamento<>'pago' then
      new.pago_em:=clock_timestamp();
      new.pago_confirmado_por:=auth.uid();
    end if;
  else
    new.pago_em:=null;
    new.pago_confirmado_por:=null;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.listar_pendencias()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'nome_cliente',p.nome_cliente,'created_at',p.created_at,'barca',b.titulo,
    'status_pagamento',p.status_pagamento,'valor_original',p.valor_original,'valor_final',p.valor_final,
    'juros_aplicado',p.juros_aplicado,'observacao_pendencia',p.observacao_pendencia,
    'itens',(select jsonb_agg(jsonb_build_object('nome',i.nome,'unidade',i.unidade,'quantidade',l.quantidade) order by i.nome)
      from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id where l.pedido_id=p.id))
    order by p.created_at),'[]') from public.pedidos p join public.barcas b on b.id=p.barca_id and b.tenant_id=p.tenant_id
    where p.tenant_id=privado.tenant_atual() and b.pagamentos_liberados and p.status<>'CANCELADO' and p.status_pagamento<>'pago');
end $function$;

commit;
