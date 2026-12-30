-- Após migration_estoque_permanente.sql. Saldos passam de porções para unidades físicas.
begin;
lock table privado.estoque_produtos, privado.solicitacoes_estoque in access exclusive mode;
alter table privado.estoque_produtos drop constraint estoque_produtos_unidade_check,
  add check(unidade in ('un','g','kg','ml','l','pct','cx'));
alter table public.itens_barca drop constraint itens_barca_unidade_check,
  add check(unidade in ('un','g','kg','ml','l','pct','cx'));

-- O arquivo de custos conserva os valores históricos na base em que foram registrados.
alter table privado.produtos_custos alter column estoque_atual type numeric(12,3);
alter table privado.solicitacoes_estoque alter column quantidade type numeric(12,3),
  add check(quantidade<'Infinity');
update privado.solicitacoes_estoque s set quantidade=s.quantidade*e.quantidade_base_preco
  from privado.estoque_produtos e where e.tenant_id=s.tenant_id and e.id=s.produto_id;
alter table privado.estoque_produtos alter column estoque_atual type numeric(12,3)
  using round(estoque_atual*quantidade_base_preco,3);
update privado.estoque_produtos set versao=gen_random_uuid();

create or replace function public.salvar_estoque(p_produto uuid,p_versao uuid,p_dados jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare loja uuid:=privado.tenant_atual(); normal numeric:=(p_dados->>'preco_normal')::numeric;
  oferta numeric:=(p_dados->>'preco_promocional')::numeric; custo numeric:=(p_dados->>'preco_custo')::numeric;
  saldo numeric:=(p_dados->>'estoque_atual')::numeric; ativa boolean:=(p_dados->>'promocao_ativa')::boolean;
  produto uuid; titulo text:=btrim(p_dados->>'nome'); medida text:=p_dados->>'unidade';
  passo numeric:=(p_dados->>'passo_quantidade')::numeric;
  base numeric:=(p_dados->>'quantidade_base_preco')::numeric;
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  if saldo is null or saldo<>round(saldo,3) or saldo>999999999.999 or
    passo<=0 or passo<>round(passo,3) or passo>99999999999.999 or
    base<=0 or base<>round(base,3) or base>99999999999.999 then
    raise exception 'Confira saldo, passo e base de preço. Use até três casas decimais.';
  end if;
  if oferta>normal or saldo<0 or custo<0 or normal<0 then raise exception 'Confira o saldo e os preços.'; end if;
  if p_produto is null then
    insert into privado.estoque_produtos(tenant_id,nome,estoque_atual,preco_custo,preco_normal,
      preco_desconto,preco_promocional,promocao_ativa,unidade,passo_quantidade,quantidade_base_preco)
    values(loja,titulo,saldo,custo,normal,normal,oferta,ativa,coalesce(medida,'un'),coalesce(passo,1),coalesce(base,1)) returning id into produto;
  else
    update privado.estoque_produtos set nome=coalesce(titulo,nome),unidade=coalesce(medida,unidade),
      passo_quantidade=coalesce(passo,passo_quantidade),quantidade_base_preco=coalesce(base,quantidade_base_preco),
      estoque_atual=saldo,preco_custo=custo,preco_normal=normal,
      preco_desconto=case when preco_desconto=preco_normal then normal else least(preco_desconto,normal) end,
      preco_promocional=oferta,promocao_ativa=ativa,versao=gen_random_uuid()
    where tenant_id=loja and id=p_produto and versao=p_versao returning id into produto;
    if not found then raise exception 'Produto alterado ou indisponível. Atualize o estoque.'; end if;
  end if;
  update privado.solicitacoes_estoque s set produto_id=produto from privado.estoque_produtos e
    where e.id=produto and s.tenant_id=loja and s.produto_id is null and s.status='pendente'
      and privado.nome_estoque(e.nome)=privado.nome_estoque(s.nome_item);
  return produto;
exception when unique_violation then raise exception 'Esse item já existe no estoque.';
end $$;

drop function public.solicitar_entrada(text,integer,uuid);
create function public.solicitar_entrada(p_nome text,p_quantidade numeric,p_produto uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare loja uuid:=privado.tenant_atual(); v_nome text:=btrim(p_nome); pedido uuid;
begin
  if loja is null then raise exception 'Acesso restrito.'; end if;
  if p_quantidade is null or p_quantidade<=0 or p_quantidade>999999999.999 or p_quantidade<>round(p_quantidade,3)
    then raise exception 'Quantidade inválida. Use até três casas decimais.'; end if;
  if p_produto is not null then
    select nome into v_nome from privado.estoque_produtos where id=p_produto and tenant_id=loja;
    if not found then raise exception 'Produto indisponível.'; end if;
  elsif exists(select from privado.estoque_produtos where tenant_id=loja and
    privado.nome_estoque(nome)=privado.nome_estoque(v_nome)) then
    raise exception 'Esse item já existe. Selecione o produto da lista.';
  end if;
  insert into privado.solicitacoes_estoque(ambiente,tenant_id,produto_id,nome_item,quantidade,criado_por)
    values(public.meu_ambiente(),loja,p_produto,v_nome,p_quantidade,auth.uid()) returning id into pedido;
  return pedido;
end $$;

create or replace function public.listar_entradas() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'nome_item',nome_item,'produto_id',produto_id,
    'quantidade',quantidade,'status',status) order by criado_em desc),'[]')
  from privado.solicitacoes_estoque where tenant_id=privado.tenant_atual() and ambiente=public.meu_ambiente()
    and (public.meu_papel()='ceo' or criado_por=auth.uid())
$$;

create or replace function public.avaliar_entrada(p_id uuid,p_aprovar boolean,p_versao uuid,p_dados jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare s privado.solicitacoes_estoque; saldo numeric:=0; titulo text;
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  select * into s from privado.solicitacoes_estoque where id=p_id and tenant_id=privado.tenant_atual()
    and ambiente=public.meu_ambiente() and status='pendente' for update;
  if not found then raise exception 'Solicitação indisponível ou já avaliada.'; end if;
  if p_aprovar then
    if s.produto_id is not null then
      select estoque_atual,nome into saldo,titulo from privado.estoque_produtos
        where id=s.produto_id and tenant_id=s.tenant_id and versao=p_versao for update;
      if not found then raise exception 'Produto alterado. Atualize o estoque.'; end if;
      -- Uma entrada não altera o cadastro já existente.
      p_dados:=p_dados-'unidade'-'passo_quantidade'-'quantidade_base_preco';
    end if;
    s.produto_id:=public.salvar_estoque(s.produto_id,p_versao,p_dados ||
      jsonb_build_object('nome',coalesce(titulo,s.nome_item),'estoque_atual',saldo+s.quantidade));
  end if;
  update privado.solicitacoes_estoque set status=case when p_aprovar then 'aprovado' else 'rejeitado' end,
    produto_id=s.produto_id,avaliado_por=auth.uid(),avaliado_em=clock_timestamp() where id=s.id;
end $$;

create or replace function public.criar_nova_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare nova jsonb; ids jsonb:=coalesce(dados->'produtos_estoque','[]'); total integer;
begin
  if jsonb_array_length(ids)=0 then return privado.criar_nova_barca(dados); end if;
  if public.meu_papel() is distinct from 'ceo' or dados->>'copiar_itens_de_barca_id' is not null then
    raise exception 'Seleção de estoque inválida.'; end if;
  nova:=privado.criar_nova_barca(dados);
  insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
    quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,preco_promocional,promocao_ativa,ordem)
  select (nova->>'id')::uuid,nome,unidade,passo_quantidade,quantidade_base_preco,
    estoque_atual,meta_quantidade,preco_normal,preco_desconto,
    case when promocao_ativa then preco_promocional end,promocao_ativa,row_number() over(order by nome)
  from privado.estoque_produtos where tenant_id=privado.tenant_atual() and estoque_atual>0
    and id in (select value::uuid from jsonb_array_elements_text(ids));
  get diagnostics total=row_count;
  if total<>jsonb_array_length(ids) then raise exception 'Produto indisponível ou repetido.'; end if;
  return public.ler_barca_admin();
end $$;

revoke all on function public.solicitar_entrada(text,numeric,uuid) from public,anon,authenticated;
grant execute on function public.solicitar_entrada(text,numeric,uuid) to authenticated;
commit;
