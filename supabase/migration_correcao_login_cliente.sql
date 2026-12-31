-- Executar após migration_clientes.sql. Preserva contas, PINs, sessões e pedidos.
begin;
alter table privado.sessoes_cliente enable row level security;
revoke all on privado.sessoes_cliente from public, anon, authenticated;
alter function public.loja_cliente(text,uuid,text,uuid,uuid,uuid,jsonb,timestamptz)
  security definer set search_path = '';

-- DDI 55 + DDD + número. Preserva o nono dígito e o DDD 55.
create or replace function privado.whatsapp_cliente(valor text) returns text
language plpgsql immutable set search_path='' as $$
declare fone text := regexp_replace(valor,'[^0-9]','','g');
begin
  if length(fone) in (10,11) then fone := '55'||fone; end if;
  if fone is null or fone !~ '^55[1-9][0-9]{9,10}$' then raise exception 'Informe o WhatsApp com DDD.'; end if;
  return fone;
end $$;
revoke all on function privado.whatsapp_cliente(text) from public,anon,authenticated;

create or replace function privado.hash_pin(pin text) returns text language plpgsql set search_path='' as $$
begin
  pin := btrim(pin,E' \t\r\n');
  if pin is null or pin !~ '^[0-9]{4}$' then raise exception 'Informe um PIN de 4 dígitos.'; end if;
  return encode(sha256(convert_to(pin,'UTF8')),'hex');
end $$;
revoke all on function privado.hash_pin(text) from public,anon,authenticated;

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
        on conflict (whatsapp) do nothing returning * into c;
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

create or replace function public.gerir_clientes(acao text default 'listar', cliente uuid default null, pin text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare loja uuid := privado.tenant_atual();
begin
  if loja is null or public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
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

revoke all on function public.acesso_cliente(text,text,text,text,text,uuid),
  public.gerir_clientes(text,uuid,text) from public,anon,authenticated;
grant execute on function public.acesso_cliente(text,text,text,text,text,uuid) to anon,authenticated;
grant execute on function public.gerir_clientes(text,uuid,text) to authenticated;

-- Limpeza única para o novo teste. Não desbloqueia contas bloqueadas pelo gestor.
update public.clientes set falhas=0, tentar_em=null where falhas<>0 or tentar_em is not null;
notify pgrst, 'reload schema';
commit;
