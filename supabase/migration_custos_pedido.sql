-- Executar após migration_permissoes_gestor.sql. Não executa o reset.
begin;
-- O login é por loja. Um número de teste não deve bloquear o mesmo
-- WhatsApp em produção. Mantém os IDs, hashes, vínculos e sessões atuais.
create unique index if not exists clientes_loja_whatsapp on public.clientes(tenant_id,whatsapp);
alter table public.clientes drop constraint if exists clientes_whatsapp_key;

create or replace function public.acesso_cliente(p_ambiente text, acao text, telefone text default null,
  pin text default null, nome_cliente text default null, sessao uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  loja uuid := privado.tenant_loja(p_ambiente);
  fone text;
  hash_informado text;
  c public.clientes;
  chave_sessao bytea := sha256(uuid_send(sessao));
  resposta jsonb := '{}';
begin
  if loja is null then raise exception 'Loja indisponível.'; end if;
  if acao in ('entrar','cadastrar') then
    fone := privado.whatsapp_cliente(telefone);
    hash_informado := privado.hash_pin(pin);
    if acao='cadastrar' then
      if coalesce(length(btrim(nome_cliente)),0) not between 1 and 120 then raise exception 'Informe o nome.'; end if;
      insert into public.clientes(tenant_id,nome,whatsapp,pin_hash)
        values(loja,btrim(nome_cliente),fone,hash_informado)
        on conflict (tenant_id,whatsapp) do nothing returning * into c;
      if not found then return jsonb_build_object('erro','ja_cadastrado'); end if;
    else
      select cl.* into c from public.clientes cl
        where cl.tenant_id=loja and cl.whatsapp=fone for update;
      if not found then return jsonb_build_object('erro','credenciais_invalidas'); end if;
      if c.tentar_em > now() then
        return jsonb_build_object('erro','limite_tentativas','tentar_em',c.tentar_em);
      end if;
      if c.pin_hash is distinct from hash_informado then
        -- Um erro SQL reverteria o contador.
        update public.clientes set falhas=(falhas+1)%5,
          tentar_em=case when falhas=4 then now()+interval '15 minutes' end
          where id=c.id returning tentar_em into c.tentar_em;
        if c.tentar_em is not null then
          return jsonb_build_object('erro','limite_tentativas','tentar_em',c.tentar_em);
        end if;
        return jsonb_build_object('erro','credenciais_invalidas');
      end if;
      update public.clientes set falhas=0,tentar_em=null where id=c.id;
    end if;
    if c.status <> 'bloqueado' then
      sessao := gen_random_uuid();
      delete from privado.sessoes_cliente where cliente_id=c.id and expira<=now();
      insert into privado.sessoes_cliente values(sha256(uuid_send(sessao)),c.id,now()+interval '30 days');
      resposta := jsonb_build_object('sessao',sessao);
    end if;
  elsif acao='sair' then
    delete from privado.sessoes_cliente where chave=chave_sessao
      and cliente_id in (select id from public.clientes where tenant_id=loja);
    return null;
  elsif acao='status' then
    select cl.* into c from public.clientes cl join privado.sessoes_cliente s on s.cliente_id=cl.id
      where s.chave=chave_sessao and s.expira>now() and cl.tenant_id=loja;
    if not found then return null; end if;
    resposta := jsonb_build_object('sessao',sessao);
  else raise exception 'Ação inválida.';
  end if;
  return resposta || jsonb_build_object('id',c.id,'nome',c.nome,'whatsapp',c.whatsapp,
    'status',c.status,'endereco_padrao',c.endereco_padrao);
end $$;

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
  -- O identificador enviado pelo checkout serve apenas para detectar troca de
  -- sessão entre abas. A identidade efetiva sempre vem da sessão validada.
  if dados ? 'cliente_esperado' and dados->>'cliente_esperado' is distinct from c.id::text then
    raise exception 'Sessão alterada. Entre novamente.';
  end if;
  endereco_novo := nullif(btrim(dados->>'endereco', E' \t\r\n'),'');
  if endereco_novo is null then raise exception 'Informe o endereço de entrega.'; end if;
  dados := jsonb_set(dados - 'cliente_esperado','{endereco}',to_jsonb(endereco_novo));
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
    update public.pedidos set cliente_id=c.id where cliente_id is null and id=(resposta#>>'{pedido,id}')::uuid and tenant_id=c.tenant_id;
    if not found then raise exception 'Falha ao vincular cliente.'; end if;
    resposta := jsonb_set(resposta,'{pedido,cliente_id}',to_jsonb(c.id));
  elsif acao='editar_pedido' then
    resposta := public.editar_pedido(p_id,p_token,dados,p_ambiente);
  else raise exception 'Ação inválida.';
  end if;
  if endereco_novo is distinct from c.endereco_padrao then
    update public.clientes set endereco_padrao=endereco_novo where id=c.id;
  end if;
  return resposta;
end $$;

lock table public.itens_pedido in share row exclusive mode;

-- Fichas legadas são somente de auditoria desde migration_estoque_permanente.
-- Preservar sua identificação sem impedir a remoção das barcas antigas.
create table if not exists privado.referencias_custos_legados (
  produto_id uuid primary key, tenant_id uuid not null, nome text not null,
  unidade text not null, quantidade_base_preco numeric not null
);
revoke all on privado.referencias_custos_legados from public,anon,authenticated;
insert into privado.referencias_custos_legados
  select i.id,b.tenant_id,i.nome,i.unidade,i.quantidade_base_preco
  from privado.produtos_custos c join public.itens_barca i on i.id=c.produto_id
  join public.barcas b on b.id=i.barca_id on conflict do nothing;
alter table privado.produtos_custos drop constraint if exists produtos_custos_produto_id_fkey;
alter table privado.produtos_custos add constraint produtos_custos_produto_id_fkey
  foreign key (produto_id) references privado.referencias_custos_legados(produto_id);

-- Fora das tabelas expostas na vitrine. O par pedido/item sobrevive à
-- recriação das linhas durante edições de quantidade ou de endereço.
create table if not exists privado.custos_pedido (
  pedido_id uuid references public.pedidos(id) on delete cascade,
  item_barca_id uuid not null,
  produto_id uuid, preco_custo numeric, quantidade_base_preco numeric,
  estimado boolean not null,
  primary key (pedido_id,item_barca_id)
);
alter table privado.custos_pedido enable row level security;
revoke all on privado.custos_pedido from public,anon,authenticated;

-- Priorizar a referência estável inclusive após renomeações. Só usar o nome
-- na ausência de vínculo, dentro da mesma loja e unidade física.
create or replace view privado.origem_custo_pedido as
  select i.id item_barca_id,e.id produto_id,e.preco_custo,e.quantidade_base_preco
  from public.itens_barca i join public.barcas b on b.id=i.barca_id
  left join privado.vinculos_estoque v on v.item_id=i.id
  left join privado.estoque_produtos e on e.tenant_id=b.tenant_id and e.unidade=i.unidade
    and (e.id=v.produto_id or (v.item_id is null and privado.nome_estoque(e.nome)=privado.nome_estoque(i.nome)));
revoke all on privado.origem_custo_pedido from public,anon,authenticated;

-- Não há custo histórico confiável para vendas anteriores. Congelar uma
-- estimativa uma única vez. Ausência de correspondência permanece NULL.
insert into privado.custos_pedido
  select l.pedido_id,o.*,true from public.itens_pedido l
  join privado.origem_custo_pedido o using(item_barca_id)
  on conflict do nothing;

create or replace function privado.registrar_custo_pedido() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into privado.custos_pedido
    select new.pedido_id,o.*,false from privado.origem_custo_pedido o
    where o.item_barca_id=new.item_barca_id on conflict do nothing;
  return new;
end $$;
revoke all on function privado.registrar_custo_pedido() from public,anon,authenticated;
drop trigger if exists registrar_custo_pedido on public.itens_pedido;
create trigger registrar_custo_pedido after insert or update of item_barca_id,pedido_id
  on public.itens_pedido for each row execute function privado.registrar_custo_pedido();

-- Mesma RPC e mesma autorização para o histórico. Só o CEO recebe custos.
create or replace function public.ler_barca_encerrada(p_barca_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare detalhe jsonb;
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  if p_barca_id is null then raise exception 'Barca inválida.'; end if;
  detalhe := privado.detalhe_barca(null,p_barca_id,public.meu_ambiente());
  if detalhe is null or public.meu_papel() is distinct from 'ceo' then return detalhe; end if;
  return detalhe || jsonb_build_object('custos_pedido',coalesce((
    select jsonb_agg(to_jsonb(c) order by c.pedido_id,c.item_barca_id)
    from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
    join privado.custos_pedido c using(pedido_id,item_barca_id)
    where l.barca_id=p_barca_id and p.tenant_id=privado.tenant_atual()
  ),'[]'::jsonb));
end $$;
revoke all on function public.ler_barca_encerrada(uuid) from public,anon;
grant execute on function public.ler_barca_encerrada(uuid) to authenticated;
commit;
