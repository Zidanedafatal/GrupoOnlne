-- Após migration_sync_estoque_barca_aberta.sql.
-- privado.detalhe_barca já agrega os itens por i.ordem ASC, i.id ASC nas duas leituras.
begin;
create function public.reordenar_itens_barca(p_barca uuid,p_itens uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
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
  return public.ler_barca_admin();
end $$;
revoke all on function public.reordenar_itens_barca(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.reordenar_itens_barca(uuid,uuid[]) to authenticated;
commit;
