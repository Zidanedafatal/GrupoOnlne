-- Após migration_baixa_estoque_pagar_depois.sql.
begin;
alter table privado.estoque_produtos add column disponivel_barca boolean not null default false;

-- Aprovações de entrada sem o campo de liberação preservam a escolha do CEO.
create or replace function public.salvar_estoque(p_produto uuid,p_versao uuid,p_dados jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare loja uuid:=privado.tenant_atual(); normal numeric:=(p_dados->>'preco_normal')::numeric;
  oferta numeric:=(p_dados->>'preco_promocional')::numeric; custo numeric:=(p_dados->>'preco_custo')::numeric;
  saldo numeric:=(p_dados->>'estoque_atual')::numeric; ativa boolean:=(p_dados->>'promocao_ativa')::boolean;
  liberado boolean:=(p_dados->>'disponivel_barca')::boolean;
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
      preco_desconto,preco_promocional,promocao_ativa,unidade,passo_quantidade,quantidade_base_preco,disponivel_barca)
    values(loja,titulo,saldo,custo,normal,normal,oferta,ativa,coalesce(medida,'un'),coalesce(passo,1),coalesce(base,1),coalesce(liberado,false)) returning id into produto;
  else
    update privado.estoque_produtos set disponivel_barca=coalesce(liberado,disponivel_barca),
      nome=coalesce(titulo,nome),unidade=coalesce(medida,unidade),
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

create function public.listar_produtos_disponiveis_barca() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'nome',nome,'unidade',unidade,'estoque_atual',estoque_atual,
    'preco_normal',preco_normal,'preco_promocional',case when promocao_ativa then preco_promocional end,
    'promo_ativa',promocao_ativa,'quantidade_base_preco',quantidade_base_preco,'passo_quantidade',passo_quantidade
  ) order by nome,id),'[]') from privado.estoque_produtos
  where tenant_id=privado.tenant_atual() and disponivel_barca);
end $$;
revoke all on function public.listar_produtos_disponiveis_barca() from public,anon,authenticated;
grant execute on function public.listar_produtos_disponiveis_barca() to authenticated;

-- A permissão de inserir só existe dentro da transação de criação da nova barca.
-- A API não tem acesso a esta tabela e salvar_barca continua sem poder inserir itens.
create table privado.importacoes_barca(barca_id uuid primary key);
alter table privado.importacoes_barca enable row level security;
revoke all on privado.importacoes_barca from public,anon,authenticated;
create or replace function privado.proteger_catalogo() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if public.meu_papel()='gestor' then
    if tg_op='INSERT' and exists(select from privado.importacoes_barca where barca_id=new.barca_id) then
      return null;
    end if;
    if tg_op<>'UPDATE' or (to_jsonb(old)-'ordem') is distinct from (to_jsonb(new)-'ordem') then
      raise exception 'Alteração de produtos exige aprovação do CEO.';
    end if;
  end if;
  return null;
end $$;

create or replace function public.criar_nova_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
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
  return public.ler_barca_admin();
end $$;

-- Reutiliza o aviso por ambiente do painel, sem transmitir registros do estoque.
create trigger sinalizar_catalogo after insert or update of disponivel_barca,nome,unidade,preco_normal,
  preco_promocional,promocao_ativa,passo_quantidade,quantidade_base_preco,estoque_atual
  on privado.estoque_produtos for each row
  when (new.disponivel_barca) execute function privado.sinalizar_pagamento();
create trigger sinalizar_desativacao after update of disponivel_barca on privado.estoque_produtos
  for each row when (old.disponivel_barca and not new.disponivel_barca)
  execute function privado.sinalizar_pagamento();
commit;
