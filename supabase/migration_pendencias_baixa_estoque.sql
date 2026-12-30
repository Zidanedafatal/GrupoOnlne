-- Após migration_estoque_unidade_decimal.sql.
begin;
alter table public.pedidos
  add column status_pagamento text not null default 'pendente' check(status_pagamento in ('pendente','pagar_depois','pago')),
  add column valor_original numeric(12,2),
  add column valor_final numeric(12,2),
  add column valor_redefinido boolean not null default false,
  add column juros_aplicado numeric(12,2) not null default 0,
  add column observacao_pendencia text,
  add column estoque_baixado boolean not null default false,
  add column pago_em timestamptz,
  add column pago_confirmado_por uuid references auth.users(id);

-- Não refazer baixas históricas nem atribuir confirmações antigas ao operador da migration.
update public.pedidos set valor_original=valor_pix,valor_final=valor_pix,
  status_pagamento=case when status='PAGO' then 'pago' else 'pendente' end;
create index pedidos_pendentes on public.pedidos(tenant_id,created_at)
  where status<>'CANCELADO' and status_pagamento<>'pago';

-- A referência sobrevive a renomeações. Os itens de barcas antigas mantêm seus nomes e preços.
create table privado.vinculos_estoque(
  item_id uuid primary key references public.itens_barca on delete cascade,
  produto_id uuid not null references privado.estoque_produtos
);
create table privado.baixas_pedido(
  pedido_id uuid references public.pedidos on delete cascade,
  produto_id uuid references privado.estoque_produtos,
  unidade text not null,
  quantidade numeric(12,3) not null check(quantidade>=0),
  primary key(pedido_id,produto_id)
);
alter table privado.vinculos_estoque enable row level security;
alter table privado.baixas_pedido enable row level security;
revoke all on privado.vinculos_estoque,privado.baixas_pedido from public,anon,authenticated;

insert into privado.vinculos_estoque
  select i.id,e.id from public.itens_barca i join public.barcas b on b.id=i.barca_id
  join privado.estoque_produtos e on e.tenant_id=b.tenant_id and privado.nome_estoque(e.nome)=privado.nome_estoque(i.nome);

create function privado.vincular_item_estoque() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into privado.vinculos_estoque
    select new.id,e.id from public.barcas b join privado.estoque_produtos e on e.tenant_id=b.tenant_id
    where b.id=new.barca_id and privado.nome_estoque(e.nome)=privado.nome_estoque(new.nome)
    on conflict do nothing;
  return new;
end $$;
create trigger vincular_item_estoque after insert on public.itens_barca
  for each row execute function privado.vincular_item_estoque();

-- Guarda a quantidade efetivamente retirada para estornar inclusive quando o saldo chegou a zero.
create function privado.movimentar_pagamento(p public.pedidos, retirar boolean) returns void
language plpgsql security definer set search_path='' as $$
declare linha record;
begin
  if p.tenant_id is distinct from privado.tenant_atual() or not public.e_gestor() then
    raise exception 'Acesso restrito.'; end if;
  if not retirar then
    for linha in select m.*,e.unidade atual from privado.baixas_pedido m
      join privado.estoque_produtos e on e.id=m.produto_id and e.tenant_id=p.tenant_id
      where m.pedido_id=p.id order by e.id for update of e
    loop
      if linha.atual<>linha.unidade then raise exception 'Unidade alterada. Confira o estoque antes de estornar.'; end if;
      update privado.estoque_produtos set estoque_atual=estoque_atual+linha.quantidade,versao=gen_random_uuid()
        where tenant_id=p.tenant_id and id=linha.produto_id;
    end loop;
    delete from privado.baixas_pedido where pedido_id=p.id;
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
revoke all on function privado.movimentar_pagamento(public.pedidos,boolean) from public,anon,authenticated;

-- Cobre também alterar_status e pedidos manuais criados como PAGO.
create function privado.sincronizar_pagamento() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.valor_original:=coalesce(old.valor_original,new.valor_pix);
  if not new.valor_redefinido then new.valor_final:=new.valor_pix; end if;
  if new.status='PAGO' and old.status<>'PAGO' then
    if not old.estoque_baixado then perform privado.movimentar_pagamento(new,true); end if;
    new.status_pagamento:='pago';
    new.estoque_baixado:=true;
    new.pago_em:=clock_timestamp();
    new.pago_confirmado_por:=auth.uid();
  elsif old.status='PAGO' and new.status<>'PAGO' then
    if old.estoque_baixado then perform privado.movimentar_pagamento(old,false); end if;
    new.estoque_baixado:=false;
    new.pago_em:=null;
    new.pago_confirmado_por:=null;
    if new.status_pagamento='pago' then new.status_pagamento:='pendente'; end if;
  end if;
  return new;
end $$;
create trigger sincronizar_pagamento before update on public.pedidos
  for each row execute function privado.sincronizar_pagamento();

-- Uma correção das linhas de um pedido já pago substitui a baixa na mesma transação.
create or replace function public.editar_pedido_admin(p_id uuid, dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  b public.barcas;
  p public.pedidos;
  entrega numeric(12,2);
  subtotal numeric;
  mudou boolean := false;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito ao gestor.'; end if;
  select * into b from public.barcas where tenant_id=privado.tenant_atual() and id=(select barca_id from public.pedidos where id=p_id) for update;
  if b.status='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  select * into strict p from public.pedidos where id=p_id and barca_id=b.id for update;
  if p.status='CANCELADO' then raise exception 'Pedido cancelado não pode ser editado.'; end if;
  if dados ? 'updated_at' and (dados->>'updated_at')::timestamptz is distinct from p.updated_at
    then raise exception 'Pedido alterado. Recarregue antes de editar.'; end if;
  if jsonb_typeof(dados->'itens') is distinct from 'array' or jsonb_array_length(dados->'itens')=0
    then raise exception 'Pedido sem itens.'; end if;

  entrega := p.valor_entrega;
  if dados ? 'valor_entrega' then
    if jsonb_typeof(dados->'valor_entrega') is distinct from 'number' or (dados->>'valor_entrega')::numeric < 0
      then raise exception 'Valor de entrega inválido.'; end if;
    entrega := round((dados->>'valor_entrega')::numeric,2);
  end if;

  -- Não refazer linhas, descontos históricos ou marcações se só os dados pessoais ou a entrega mudaram.
  select (select jsonb_agg(jsonb_build_array(l.item_barca_id,l.quantidade) order by l.item_barca_id)
          from public.itens_pedido l where l.pedido_id=p.id)
    is distinct from
         (select jsonb_agg(jsonb_build_array(j->'item_barca_id',j->'quantidade') order by j->>'item_barca_id')
          from jsonb_array_elements(dados->'itens') j) into mudou;

  subtotal := p.valor_pix - p.valor_entrega;
  if mudou then
    if p.estoque_baixado then perform privado.movimentar_pagamento(p,false); end if;
    perform privado.substituir_itens(b,p,dados);
    if p.estoque_baixado then perform privado.movimentar_pagamento(p,true); end if;
    select total into strict subtotal from privado.subtotais_pedido where pedido_id=p.id;
  else
    -- Só a embalagem mudou. Preservar preços, IDs e as demais marcações.
    with alteradas as (
      update public.itens_pedido l set divisao_separacao=x.divisao
      from (
        select i.id, privado.validar_divisao(j->'divisao_separacao',
          (j->>'quantidade')::numeric,i.passo_quantidade) divisao
        from jsonb_array_elements(dados->'itens') j
        join public.itens_barca i on i.id=(j->>'item_barca_id')::uuid
      ) x
      where l.pedido_id=p.id and l.item_barca_id=x.id
        and l.divisao_separacao is distinct from x.divisao
      returning l.id
    )
    update public.checklist_operacional c set embalados=array(
      select id from unnest(c.embalados) id where id not in (select id from alteradas)
    ) where c.barca_id=b.id;
  end if;

  update public.pedidos set endereco=case when dados ? 'endereco' then nullif(btrim(dados->>'endereco', E' \t\r\n'),'') else p.endereco end,
    observacao=case when dados ? 'observacao' then left(btrim(coalesce(dados->>'observacao','')),200) else p.observacao end,
    nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    valor_entrega=entrega, valor_pix=subtotal+entrega, updated_at=clock_timestamp()
    where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return privado.pedido(p);
end $$;

-- Inicializa inclusive pedidos cujo valor arredondado é zero.
create or replace function privado.recalcular_lista(barca uuid) returns void
language sql set search_path='' as $$
  update public.pedidos p set valor_pix=v.total+p.valor_entrega from privado.subtotais_pedido v
    where v.barca_id=barca and p.id=v.pedido_id and p.status='AGUARDANDO_PIX'
      and (p.valor_original is null or p.valor_pix is distinct from v.total+p.valor_entrega)
$$;

-- A resposta de pedido também é usada pelo cliente. Observações financeiras e autoria ficam privadas.
create or replace function privado.pedido(p public.pedidos) returns jsonb
language sql stable set search_path='' as $$
  select (to_jsonb(p)-array['token_pix','tenant_id','valor_original','valor_final','valor_redefinido',
    'juros_aplicado','observacao_pendencia','estoque_baixado','pago_em','pago_confirmado_por','status_pagamento'])
    || case when public.e_gestor() and p.tenant_id=privado.tenant_atual()
      then jsonb_build_object('status_pagamento',p.status_pagamento,'valor_final',p.valor_final,
        'valor_redefinido',p.valor_redefinido)
      when p.valor_redefinido then jsonb_build_object('valor_final',p.valor_final,'valor_redefinido',true)
      else '{}'::jsonb end
    || jsonb_build_object('numero_pedido_dia',p.numero_pedido,
      'codigo_pedido',to_char(p.data_pedido,'YYYYMMDD') || '-' || p.numero_pedido,
      'itens',coalesce((select jsonb_agg(to_jsonb(l)-'barca_id' order by l.id)
        from public.itens_pedido l where l.pedido_id=p.id),'[]'::jsonb))
$$;

create function public.definir_status_pagamento(p_pedido uuid,p_status text) returns void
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
  if p.status_pagamento=p_status and p.status<>'AGUARDANDO_CONFIRMACAO' then return; end if;
  if b.status<>'ENCERRADA' and p.status='AGUARDANDO_PIX' then perform privado.recalcular_lista(b.id); end if;
  update public.pedidos set status_pagamento=p_status,
    status=case when p_status='pago' then 'PAGO' else 'AGUARDANDO_PIX' end,updated_at=clock_timestamp()
    where id=p.id;
  if b.status<>'ENCERRADA' then
    if p_status<>'pago' then perform privado.recalcular_lista(b.id); end if;
    update public.barcas set updated_at=clock_timestamp() where id=b.id;
  end if;
end $$;

create function public.listar_pendencias() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'nome_cliente',p.nome_cliente,'created_at',p.created_at,'barca',b.titulo,
    'status_pagamento',p.status_pagamento,'valor_original',p.valor_original,'valor_final',p.valor_final,
    'juros_aplicado',p.juros_aplicado,'observacao_pendencia',p.observacao_pendencia,
    'itens',(select jsonb_agg(jsonb_build_object('nome',i.nome,'unidade',i.unidade,'quantidade',l.quantidade) order by i.nome)
      from public.itens_pedido l join public.itens_barca i on i.id=l.item_barca_id where l.pedido_id=p.id))
    order by p.created_at),'[]') from public.pedidos p join public.barcas b on b.id=p.barca_id and b.tenant_id=p.tenant_id
    where p.tenant_id=privado.tenant_atual() and p.status<>'CANCELADO' and p.status_pagamento<>'pago');
end $$;

create function public.atualizar_valor_pendencia(p_pedido uuid,p_novo_valor numeric,p_observacao text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  if p_novo_valor is null or p_novo_valor<0 or p_novo_valor>9999999999.99 or p_novo_valor<>round(p_novo_valor,2)
    then raise exception 'Valor inválido.'; end if;
  update public.pedidos set valor_final=p_novo_valor,valor_redefinido=true,
    juros_aplicado=greatest(0,p_novo_valor-valor_original),observacao_pendencia=nullif(btrim(p_observacao),''),
    updated_at=clock_timestamp()
    where id=p_pedido and tenant_id=privado.tenant_atual() and status<>'CANCELADO' and status_pagamento<>'pago';
  if not found then raise exception 'Pendência indisponível.'; end if;
end $$;

revoke all on function public.definir_status_pagamento(uuid,text),public.listar_pendencias(),
  public.atualizar_valor_pendencia(uuid,numeric,text) from public,anon,authenticated;
grant execute on function public.definir_status_pagamento(uuid,text),public.listar_pendencias(),
  public.atualizar_valor_pendencia(uuid,numeric,text) to authenticated;
create or replace function public.listar_barcas_encerradas() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(r) order by r.encerrada_em desc,r.created_at desc,r.id desc),'[]')
    from (
      select b.id,b.titulo,b.descricao,b.created_at,coalesce(b.encerrada_em,b.updated_at) encerrada_em,
        b.valor_entrega,b.pix,
        count(p.id) total_pedidos,
        count(*) filter(where p.status='PAGO') total_pagos,
        count(*) filter(where p.status='AGUARDANDO_PIX') total_anotados,
        count(*) filter(where p.status='AGUARDANDO_CONFIRMACAO') total_aguardando,
        coalesce(sum(coalesce(p.valor_final,p.valor_pix)) filter(where p.status='PAGO'),0) valor_total_pago,
        coalesce(sum(coalesce(p.valor_final,p.valor_pix)),0) valor_total_lista,
        (select count(*) from public.itens_barca i where i.barca_id=b.id and i.ativo) total_produtos
      from public.barcas b left join public.pedidos p on p.barca_id=b.id and p.status<>'CANCELADO'
      where b.tenant_id=privado.tenant_atual() and b.status='ENCERRADA' group by b.id
    ) r);
end $$;

-- Sinal para outros painéis da mesma loja, sem dados de pedidos ou clientes.
create table public.revisoes_pagamento(ambiente text primary key, revisao uuid not null default gen_random_uuid());
alter table public.revisoes_pagamento enable row level security;
revoke all on public.revisoes_pagamento from public,anon,authenticated;
grant select on public.revisoes_pagamento to authenticated;
create policy revisao_equipe on public.revisoes_pagamento for select to authenticated
  using(ambiente=public.meu_ambiente());
create function privado.sinalizar_pagamento() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.revisoes_pagamento(ambiente)
    select ambiente from privado.gestores where id=new.tenant_id and ambiente is not null
    on conflict(ambiente) do update set revisao=gen_random_uuid();
  return null;
end $$;
create trigger sinalizar_pagamento after insert or update of status,status_pagamento,valor_final,valor_pix on public.pedidos
  for each row execute function privado.sinalizar_pagamento();
do $$
begin
  if exists(select from pg_publication where pubname='supabase_realtime' and not puballtables) then
    alter publication supabase_realtime add table public.revisoes_pagamento;
  end if;
end $$;
commit;
