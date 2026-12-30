-- Após migration_pendencias_baixa_estoque.sql.
-- Sem baixa retroativa. A próxima decisão da equipe usa a regra de saída física.
begin;

-- Apenas chamadas internas. No cancelamento pelo cliente, cancelar_meu_pedido
-- já validou o token, a loja e a barca. O estorno usa exclusivamente a baixa registrada.
create function privado.estornar_baixa(p public.pedidos) returns void
language plpgsql security definer set search_path='' as $$
declare linha record;
begin
  for linha in select m.*,e.unidade atual from privado.baixas_pedido m
    join privado.estoque_produtos e on e.id=m.produto_id and e.tenant_id=p.tenant_id
    where m.pedido_id=p.id order by e.id for update of e
  loop
    if linha.atual<>linha.unidade then raise exception 'Unidade alterada. Confira o estoque antes de estornar.'; end if;
    update privado.estoque_produtos set estoque_atual=estoque_atual+linha.quantidade,versao=gen_random_uuid()
      where tenant_id=p.tenant_id and id=linha.produto_id;
  end loop;
  delete from privado.baixas_pedido where pedido_id=p.id;
end $$;
revoke all on function privado.estornar_baixa(public.pedidos) from public,anon,authenticated;

create or replace function privado.movimentar_pagamento(p public.pedidos, retirar boolean) returns void
language plpgsql security definer set search_path='' as $$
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
    where l.pedido_id=p.id on conflict do nothing;
  if exists(select from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
    left join privado.vinculos_estoque v on v.item_id=i.id
    left join privado.estoque_produtos e on e.id=v.produto_id and e.tenant_id=p.tenant_id
    where l.pedido_id=p.id and (e.id is null or i.unidade<>e.unidade)) then
    raise exception 'Confira o cadastro e a unidade dos itens no estoque permanente antes de confirmar.'; end if;
  for linha in select e.id,e.estoque_atual,e.unidade,q.total from privado.estoque_produtos e
    join (select v.produto_id,sum(l.quantidade) total from public.itens_pedido l
      join privado.vinculos_estoque v on v.item_id=l.item_barca_id where l.pedido_id=p.id group by v.produto_id) q
      on q.produto_id=e.id where e.tenant_id=p.tenant_id order by e.id for update of e
  loop
    insert into privado.baixas_pedido values(p.id,linha.id,linha.unidade,least(linha.total,linha.estoque_atual));
    update privado.estoque_produtos set estoque_atual=greatest(0,estoque_atual-linha.total),versao=gen_random_uuid()
      where tenant_id=p.tenant_id and id=linha.id;
  end loop;
end $$;

-- Recalcular um preço não pode efetivar a saída de um pedido anterior à migration.
create function privado.sincronizar_valores_pedido() returns trigger
language plpgsql set search_path='' as $$
begin
  new.valor_original:=coalesce(old.valor_original,new.valor_pix);
  if not new.valor_redefinido then new.valor_final:=new.valor_pix; end if;
  return new;
end $$;
create trigger sincronizar_valores_pedido before update on public.pedidos
  for each row execute function privado.sincronizar_valores_pedido();

create or replace function privado.sincronizar_pagamento() returns trigger
language plpgsql security definer set search_path='' as $$
begin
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
end $$;

drop trigger sincronizar_pagamento on public.pedidos;
create trigger sincronizar_pagamento before update of status,status_pagamento on public.pedidos
  for each row execute function privado.sincronizar_pagamento();

create or replace function public.definir_status_pagamento(p_pedido uuid,p_status text) returns void
language plpgsql security definer set search_path='' as $$
declare b public.barcas; p public.pedidos;
begin
  if not public.e_gestor() or p_status is null or p_status not in ('pago','pendente','pagar_depois') then
    raise exception 'Acesso restrito ou status inválido.'; end if;
  select * into b from public.barcas where tenant_id=privado.tenant_atual()
    and id=(select barca_id from public.pedidos where id=p_pedido) for update;
  if not found then raise exception 'Pedido indisponível.'; end if;
  select * into strict p from public.pedidos where id=p_pedido and tenant_id=b.tenant_id for update;
  if p.status='CANCELADO' then raise exception 'Pedido cancelado.'; end if;
  if p.status_pagamento=p_status and p.status<>'AGUARDANDO_CONFIRMACAO'
     and p.estoque_baixado=(p_status in ('pago','pagar_depois')) then return; end if;
  if b.status<>'ENCERRADA' and p.status='AGUARDANDO_PIX' then perform privado.recalcular_lista(b.id); end if;
  update public.pedidos set status_pagamento=p_status,
    status=case when p_status='pago' then 'PAGO' else 'AGUARDANDO_PIX' end,updated_at=clock_timestamp()
    where id=p.id;
  if b.status<>'ENCERRADA' then
    if p_status<>'pago' then perform privado.recalcular_lista(b.id); end if;
    update public.barcas set updated_at=clock_timestamp() where id=b.id;
  end if;
end $$;

-- A equipe continua editando via editar_pedido_admin, que recompõe a baixa.
create or replace function public.editar_pedido(p_id uuid,p_token uuid,dados jsonb, p_ambiente text default 'principal') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where tenant_id=privado.tenant_loja(p_ambiente) and id=(select barca_id from public.pedidos
    where id=p_id and token_pix=p_token) for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Pedido indisponível ou barca fechada.'; end if;
  select * into p from public.pedidos where id=p_id and token_pix=p_token and barca_id=b.id for update;
  if not found or p.status <> 'AGUARDANDO_PIX' then raise exception 'Pedido bloqueado para alterações.'; end if;
  if p.estoque_baixado then raise exception 'Mercadoria entregue. Solicite a alteração à equipe.'; end if;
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

create or replace function privado.pedido(p public.pedidos) returns jsonb
language sql stable set search_path='' as $$
  select (to_jsonb(p)-array['token_pix','tenant_id','valor_original','valor_final','valor_redefinido',
    'juros_aplicado','observacao_pendencia','estoque_baixado','pago_em','pago_confirmado_por','status_pagamento'])
    || case when public.e_gestor() and p.tenant_id=privado.tenant_atual()
      then jsonb_build_object('status_pagamento',p.status_pagamento,'valor_final',p.valor_final,
        'valor_redefinido',p.valor_redefinido)
      when p.valor_redefinido then jsonb_build_object('valor_final',p.valor_final,'valor_redefinido',true)
      else '{}'::jsonb end
    || jsonb_build_object('mercadoria_entregue',p.estoque_baixado,'numero_pedido_dia',p.numero_pedido,
      'codigo_pedido',to_char(p.data_pedido,'YYYYMMDD') || '-' || p.numero_pedido,
      'itens',coalesce((select jsonb_agg(to_jsonb(l)-'barca_id' order by l.id)
        from public.itens_pedido l where l.pedido_id=p.id),'[]'::jsonb))
$$;

commit;
