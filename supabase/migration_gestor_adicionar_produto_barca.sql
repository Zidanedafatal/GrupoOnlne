-- Após migration_disponivel_barca_gestor.sql
begin;
create or replace function public.listar_produtos_disponiveis_barca() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'nome',nome,'unidade',unidade,'estoque_atual',estoque_atual,
    'preco_normal',preco_normal,'preco_promocional',case when promocao_ativa then preco_promocional end,
    'promo_ativa',promocao_ativa,'quantidade_base_preco',quantidade_base_preco,'passo_quantidade',passo_quantidade
  ) order by nome,id),'[]') from privado.estoque_produtos
  where tenant_id=privado.tenant_atual() and disponivel_barca and estoque_atual>0);
end $$;

create function public.adicionar_produto_barca(p_barca uuid,p_produto uuid,p_quantidade numeric default null)
returns jsonb language plpgsql security definer set search_path='' as $$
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
  return public.ler_barca_admin();
end $$;
revoke all on function public.adicionar_produto_barca(uuid,uuid,numeric) from public,anon,authenticated;
grant execute on function public.adicionar_produto_barca(uuid,uuid,numeric) to authenticated;
commit;
