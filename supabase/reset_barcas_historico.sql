-- SQL Editor, após migration_custos_pedido.sql. Faça backup e pause as vendas.
-- Execute o arquivo inteiro. Por padrão só mostra a prévia e não apaga nada.
-- Para executar, substitua PREVIA abaixo pelo slug exato da loja (ex.: teste)
-- ou por TODAS_AS_LOJAS para apagar inclusive produção e todas as filiais.
-- Pagamentos em aberto / pagar depois são pedidos e também serão apagados.
-- Solicitações de entrada de mercadoria, inclusive pendentes, ficam intactas.
begin;
set local lock_timeout = '5s';
select g.ambiente, count(distinct b.id) as barcas, count(p.id) as pedidos,
       count(p.id) filter(where p.status <> 'CANCELADO' and p.status_pagamento <> 'pago') as pagamentos_em_aberto
from privado.gestores g left join public.barcas b on b.tenant_id=g.id
left join public.pedidos p on p.barca_id=b.id
where g.tenant_id is null group by g.ambiente order by g.ambiente;

do $reset$
declare
  alvo constant text := 'PREVIA';
  lojas uuid[];
  teste uuid;
  n_barcas bigint;
  n_pedidos bigint;
begin
  if alvo='PREVIA' then raise notice 'Somente prévia. Nada apagado.'; return; end if;
  select array_agg(id) into lojas from privado.gestores
    where tenant_id is null and (alvo='TODAS_AS_LOJAS' or ambiente=alvo);
  if lojas is null or (alvo<>'TODAS_AS_LOJAS' and cardinality(lojas)<>1) then
    raise exception 'Loja inexistente ou ambígua. Nada apagado.';
  end if;
  select id into teste from privado.gestores where ambiente='teste' and tenant_id is null and id=any(lojas);
  -- Evita criação concorrente durante a limpeza. Não desativa triggers nem FKs.
  lock table public.barcas,public.pedidos,public.itens_pedido,public.itens_barca,
    public.clientes,privado.sessoes_cliente in share row exclusive mode;
  if to_regclass('privado.custos_pedido') is null then
    raise exception 'Aplique migration_custos_pedido.sql primeiro.';
  end if;
  -- Remover linhas e pedidos, incluindo todos os estados de pagamento.
  -- As FKs removem somente os registros históricos de baixa e custos por pedido.
  -- Não estornar quantidades: o saldo físico atual deve permanecer idêntico.
  delete from public.itens_pedido l using public.barcas b
    where l.barca_id=b.id and b.tenant_id=any(lojas);
  delete from public.pedidos where tenant_id=any(lojas);
  get diagnostics n_pedidos = row_count;
  -- Catálogo específico das barcas, vínculos e checklists operacionais.
  delete from public.itens_barca i using public.barcas b
    where i.barca_id=b.id and b.tenant_id=any(lojas);
  delete from public.barcas where tenant_id=any(lojas);
  get diagnostics n_barcas = row_count;

  -- Somente clientes do ambiente teste, se incluído no alvo. Nunca auth.users.
  if teste is not null then
    delete from privado.sessoes_cliente s using public.clientes c
      where s.cliente_id=c.id and c.tenant_id=teste;
    update public.clientes set falhas=0,tentar_em=null
      where tenant_id=teste and (falhas<>0 or tentar_em is not null);
    -- OPCIONAL: descomente apenas para apagar também os cadastros de teste.
    -- delete from public.clientes where tenant_id=teste;
  end if;
  if exists(select from public.barcas where tenant_id=any(lojas) or alvo='TODAS_AS_LOJAS')
    or exists(select from public.pedidos where tenant_id=any(lojas) or alvo='TODAS_AS_LOJAS') then
    raise exception 'Limpeza incompleta. Transação cancelada.';
  end if;
  raise notice 'Removidos: % barcas e % pedidos. Alvo: %.',n_barcas,n_pedidos,alvo;
end $reset$;
-- Nenhuma escrita em privado.estoque_produtos, privado.produtos_custos,
-- privado.solicitacoes_estoque, configurações, gestores ou contas administrativas.
-- Os contadores diários são preservados para não reutilizar localizadores.
commit;
