-- Em seguida, aplicar migration_correcao_login_cliente.sql
-- Aplicar após migration_barcas_paralelas_e_meta.sql
begin;
create table public.clientes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references privado.gestores(id),
  nome text not null check (length(btrim(nome)) between 1 and 120),
  whatsapp text unique not null check (whatsapp ~ '^55[1-9][0-9]{9,10}$'),
  pin_hash text not null check (pin_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pendente' check (status in ('pendente','aprovado','bloqueado')),
  endereco_padrao text,
  created_at timestamptz not null default now(),
  falhas integer not null default 0,
  tentar_em timestamptz
);
alter table public.clientes enable row level security;
revoke all on public.clientes from public, anon, authenticated;
create index clientes_loja_status on public.clientes(tenant_id,status,created_at);
alter table public.pedidos add column cliente_id uuid references public.clientes(id);
create index pedidos_cliente on public.pedidos(cliente_id) where cliente_id is not null;

create table privado.sessoes_cliente (
  chave bytea primary key,
  cliente_id uuid not null references public.clientes(id) on delete cascade,
  expira timestamptz not null
);
create index sessoes_por_cliente on privado.sessoes_cliente(cliente_id);
revoke all on privado.sessoes_cliente from public,anon,authenticated;

create function privado.hash_pin(pin text) returns text language plpgsql set search_path='' as $$
begin
  if pin is null or pin !~ '^[0-9]{4}$' then raise exception 'Informe um PIN de 4 dígitos.'; end if;
  return encode(sha256(convert_to(pin,'UTF8')),'hex');
end $$;
revoke all on function privado.hash_pin(text) from public,anon,authenticated;

create function public.acesso_cliente(p_ambiente text, acao text, telefone text default null,
  pin text default null, nome_cliente text default null, sessao uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  loja uuid := privado.tenant_loja(p_ambiente);
  fone text := regexp_replace(telefone,'[^0-9]','','g');
  c public.clientes;
  chave_sessao bytea := sha256(uuid_send(sessao));
  resposta jsonb := '{}';
begin
  if loja is null then raise exception 'Loja indisponível.'; end if;
  if acao in ('entrar','cadastrar') then
    if length(fone) in (10,11) then fone := '55'||fone; end if;
    if fone is null or fone !~ '^55[1-9][0-9]{9,10}$' then raise exception 'Informe o WhatsApp com DDD.'; end if;
    if acao='cadastrar' then
      if coalesce(length(btrim(nome_cliente)),0) not between 1 and 120 then raise exception 'Informe o nome.'; end if;
      insert into public.clientes(tenant_id,nome,whatsapp,pin_hash)
        values(loja,btrim(nome_cliente),fone,privado.hash_pin(pin))
        on conflict (whatsapp) do nothing returning * into c;
      if not found then raise exception 'WhatsApp já cadastrado. Use Entrar.'; end if;
    else
      select * into c from public.clientes where tenant_id=loja and whatsapp=fone for update;
      if not found or c.tentar_em > now() then return null; end if;
      if c.pin_hash <> privado.hash_pin(pin) then
        -- Retornar sem exceção para persistir o limite de tentativas.
        update public.clientes set falhas=(falhas+1)%5,
          tentar_em=case when falhas=4 then now()+interval '15 minutes' end where id=c.id;
        return null;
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
    delete from privado.sessoes_cliente where chave=chave_sessao;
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

create function public.gerir_clientes(acao text default 'listar', cliente uuid default null, pin text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare loja uuid := privado.tenant_atual();
begin
  if loja is null or public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  if acao='resetar' then
    update public.clientes set pin_hash=privado.hash_pin(pin),falhas=0,tentar_em=null
      where id=cliente and tenant_id=loja;
  elsif acao in ('aprovado','bloqueado') then
    update public.clientes set status=acao where id=cliente and tenant_id=loja;
  elsif acao is distinct from 'listar' then raise exception 'Ação inválida.';
  end if;
  if acao <> 'listar' then
    if not found then raise exception 'Cliente indisponível.'; end if;
    if acao <> 'aprovado' then delete from privado.sessoes_cliente where cliente_id=cliente; end if;
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',id,'nome',nome,'whatsapp',whatsapp,
    'status',status) order by created_at desc),'[]') from public.clientes where tenant_id=loja);
end $$;

-- As RPCs originais continuam disponíveis internamente para preservar as regras de pedidos.
revoke execute on function public.ler_barca(uuid,text,uuid), public.criar_pedido(jsonb,timestamptz,text),
  public.editar_pedido(uuid,uuid,jsonb,text), public.cancelar_meu_pedido(uuid,uuid,text),
  public.alterar_status(uuid,text,uuid,text) from public,anon,authenticated;

create function public.loja_cliente(p_ambiente text, sessao uuid, acao text,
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

create function public.status_pedido_admin(p_id uuid,destino text)
returns jsonb language sql security definer set search_path='' as $$
  select public.alterar_status(p_id,destino,null,null) where public.e_gestor()
$$;
revoke all on function public.acesso_cliente(text,text,text,text,text,uuid),public.gerir_clientes(text,uuid,text),
  public.loja_cliente(text,uuid,text,uuid,uuid,uuid,jsonb,timestamptz),public.status_pedido_admin(uuid,text)
  from public,anon,authenticated;
grant execute on function public.acesso_cliente(text,text,text,text,text,uuid),
  public.loja_cliente(text,uuid,text,uuid,uuid,uuid,jsonb,timestamptz) to anon,authenticated;
grant execute on function public.gerir_clientes(text,uuid,text),public.status_pedido_admin(uuid,text) to authenticated;
commit;
