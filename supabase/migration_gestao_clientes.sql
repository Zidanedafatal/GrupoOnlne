-- Aplicar após migration_correcao_login_cliente.sql.
begin;

alter table public.pedidos
  drop constraint if exists pedidos_cliente_id_fkey,
  add constraint pedidos_cliente_id_fkey foreign key (cliente_id)
    references public.clientes(id) on delete set null;

-- Ao desvincular, não transformar links privados antigos em links de pedidos sem dono.
create or replace function privado.revogar_link_cliente() returns trigger
language plpgsql set search_path='' as $$
begin
  new.token_pix := gen_random_uuid();
  return new;
end $$;
drop trigger if exists revogar_link_cliente on public.pedidos;
create trigger revogar_link_cliente before update of cliente_id on public.pedidos
  for each row when (old.cliente_id is not null and new.cliente_id is null)
  execute function privado.revogar_link_cliente();

create or replace function public.apagar_cliente(cliente uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  delete from public.clientes where id=cliente and tenant_id=privado.tenant_atual();
  if not found then raise exception 'Cliente indisponível.'; end if;
  return public.gerir_clientes();
end $$;

-- Projeção mínima: só os pedidos do cadastro escolhido, inclusive de barcas encerradas.
create or replace function public.historico_cliente(cliente uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare resultado jsonb;
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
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
revoke all on function public.apagar_cliente(uuid),public.historico_cliente(uuid) from public,anon,authenticated;
grant execute on function public.apagar_cliente(uuid),public.historico_cliente(uuid) to authenticated;


create or replace function public.loja_cliente(p_ambiente text, sessao uuid, acao text,
  p_barca uuid default null, p_token uuid default null, p_id uuid default null,
  dados jsonb default null, versao timestamptz default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.clientes; resposta jsonb; endereco_novo text;
begin
  select cl.* into c from public.clientes cl join privado.sessoes_cliente s on s.cliente_id=cl.id
    where cl.tenant_id=privado.tenant_loja(p_ambiente) and s.chave=sha256(uuid_send(sessao))
    and s.expira>now() and cl.status='aprovado' for update of cl;
  if not found then raise exception 'Acesso indisponível. Entre novamente.'; end if;
  if p_token is not null and exists(select 1 from public.pedidos p where p.token_pix=p_token
      and p.cliente_id is not null and p.cliente_id<>c.id) then
    p_token := null;
  end if;
  if acao='ler_barca' then return public.ler_barca(p_token,p_ambiente,p_barca); end if;
  if acao <> 'criar_pedido' and p_token is null then raise exception 'Pedido indisponível.'; end if;
  if acao='cancelar_meu_pedido' then return public.cancelar_meu_pedido(p_id,p_token,p_ambiente); end if;
  if acao='alterar_status' then return public.alterar_status(p_id,'AGUARDANDO_CONFIRMACAO',p_token,p_ambiente); end if;
  -- Alterações explícitas do checkout e pedido são gravados na mesma transação.
  if dados ? 'perfil' then
    if coalesce(length(btrim(dados#>>'{perfil,nome}')),0) not between 1 and 120 then
      raise exception 'Informe o nome.';
    end if;
    begin
      update public.clientes set nome=btrim(dados#>>'{perfil,nome}'),
        whatsapp=privado.whatsapp_cliente(dados#>>'{perfil,whatsapp}')
        where id=c.id returning * into c;
    exception when unique_violation then
      raise exception 'Este WhatsApp já está em uso. Confira o número.';
    end;
  end if;
  dados := dados || jsonb_build_object('nome_cliente',c.nome,'whatsapp_cliente',c.whatsapp);
  if acao='criar_pedido' then
    resposta := public.criar_pedido(dados,versao,p_ambiente);
    update public.pedidos set cliente_id=c.id where id=(resposta#>>'{pedido,id}')::uuid and tenant_id=c.tenant_id;
    if not found then raise exception 'Falha ao vincular cliente.'; end if;
    resposta := jsonb_set(resposta,'{pedido,cliente_id}',to_jsonb(c.id));
  elsif acao='editar_pedido' then
    resposta := public.editar_pedido(p_id,p_token,dados,p_ambiente);
  else raise exception 'Ação inválida.';
  end if;
  endereco_novo := nullif(btrim(dados->>'endereco'),'');
  if endereco_novo is not null and endereco_novo is distinct from c.endereco_padrao then
    update public.clientes set endereco_padrao=endereco_novo where id=c.id;
  end if;
  return resposta;
end $$;

notify pgrst, 'reload schema';
commit;
