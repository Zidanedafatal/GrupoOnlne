-- Aplicar depois de migration_gestao_clientes.sql e migration_estoque_permanente.sql.
begin;

create or replace function public.gerir_clientes(acao text default 'listar', cliente uuid default null, pin text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare loja uuid := privado.tenant_atual();
begin
  if loja is null or public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  if acao='resetar' then
    update public.clientes set pin_hash=privado.hash_pin(pin),falhas=0,tentar_em=null
      where id=cliente and tenant_id=loja;
  elsif acao in ('aprovado','bloqueado') then
    -- A aprovação usa o UUID. Não reconstruir o telefone a partir da máscara do painel.
    update public.clientes set status=acao, falhas=0, tentar_em=null
      where id=cliente and tenant_id=loja;
  elsif acao is distinct from 'listar' then raise exception 'Ação inválida.';
  end if;
  if acao <> 'listar' then
    if not found then raise exception 'Cliente indisponível.'; end if;
    if acao <> 'aprovado' then delete from privado.sessoes_cliente where cliente_id=cliente; end if;
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',id,'nome',nome,'whatsapp',whatsapp,
    'status',status) order by created_at desc),'[]') from public.clientes where tenant_id=loja);
end $$;

create or replace function public.historico_cliente(cliente uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare resultado jsonb;
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  select jsonb_build_object('nome',c.nome,'whatsapp',c.whatsapp,'endereco_padrao',c.endereco_padrao,
    'pedidos',coalesce((
      select jsonb_agg(jsonb_build_object('id',p.id,'created_at',p.created_at,'status',p.status,
        'total',coalesce(p.valor_final,p.valor_pix),'itens',coalesce((
          select jsonb_agg(jsonb_build_object('nome',i.nome,'unidade',i.unidade,'quantidade',l.quantidade)
            order by i.nome)
          from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id
          where l.pedido_id=p.id and l.barca_id=p.barca_id
        ),'[]'::jsonb)) order by p.created_at desc,p.id)
      from public.pedidos p where p.cliente_id=c.id and p.tenant_id=c.tenant_id
    ),'[]'::jsonb)) into resultado
  from public.clientes c where c.id=cliente and c.tenant_id=privado.tenant_atual();
  if not found then raise exception 'Cliente indisponível.'; end if;
  return resultado;
end $$;

create or replace function public.apagar_cliente(cliente uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  delete from public.clientes where id=cliente and tenant_id=privado.tenant_atual();
  if not found then raise exception 'Cliente indisponível.'; end if;
  return public.gerir_clientes();
end $$;

create or replace function public.catalogo_estoque() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(case when public.meu_papel()='ceo' then to_jsonb(e)-'tenant_id'
    else jsonb_build_object('id',e.id,'nome',e.nome,'unidade',e.unidade,
      'estoque_atual',e.estoque_atual,'quantidade_base_preco',e.quantidade_base_preco)
    end order by e.nome),'[]') from privado.estoque_produtos e where tenant_id=privado.tenant_atual());
end $$;

commit;
