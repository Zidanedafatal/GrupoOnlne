-- Após migration_gestor_adicionar_produto_barca.sql
begin;

-- Reutilizar as validações e o controle de versão sem disparar sincronização
-- nas baixas e nos estornos, que atualizam o saldo diretamente.
alter function public.salvar_estoque(uuid,uuid,jsonb) set schema privado;
revoke all on function privado.salvar_estoque(uuid,uuid,jsonb) from public,anon,authenticated;

create function public.salvar_estoque(p_produto uuid,p_versao uuid,p_dados jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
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
      and privado.nome_estoque(i.nome)=coalesce(anterior,privado.nome_estoque(e.nome))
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
end $$;
revoke all on function public.salvar_estoque(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.salvar_estoque(uuid,uuid,jsonb) to authenticated;
commit;
