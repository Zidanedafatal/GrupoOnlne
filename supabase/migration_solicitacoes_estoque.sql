-- Após migration_estoque_margem_ceo.sql
begin;
drop index privado.gestores_ambiente;
alter table privado.gestores drop constraint gestores_check;
create unique index gestores_titular_ambiente on privado.gestores(ambiente) where tenant_id is null;

-- Um slug identifica um titular. Os membros compartilham slug e tenant, nunca dados de outra loja.
drop trigger iniciar_configuracoes on privado.gestores;
create trigger iniciar_configuracoes after insert or update of ambiente on privado.gestores
  for each row when (new.ambiente is not null and new.tenant_id is null)
  execute function privado.iniciar_configuracoes();
update privado.gestores g set ambiente=t.ambiente from privado.gestores t where g.tenant_id=t.id;
create function privado.vincular_ambiente() returns trigger
language plpgsql set search_path='' as $$
declare slug text;
begin
  if new.tenant_id is null and new.ambiente is not null then
    select id into new.tenant_id from privado.gestores
      where ambiente=new.ambiente and tenant_id is null and id<>new.id;
  end if;
  if new.tenant_id is not null then
    select ambiente into slug from privado.gestores where id=new.tenant_id and tenant_id is null;
    if slug is null or new.id=new.tenant_id or (new.ambiente is not null and new.ambiente<>slug)
      then raise exception 'Ambiente incompatível com o titular.'; end if;
    new.ambiente:=slug;
  end if;
  return new;
end $$;
create trigger vincular_ambiente before insert or update of tenant_id,ambiente on privado.gestores
  for each row execute function privado.vincular_ambiente();

create or replace function privado.tenant_atual() returns uuid
language sql stable security definer set search_path='' as $$
  select t.id from privado.gestores g join privado.gestores t on t.id=coalesce(g.tenant_id,g.id)
    where g.id=auth.uid() and t.tenant_id is null and t.ambiente=g.ambiente
$$;
create or replace function privado.tenant_loja(slug text) returns uuid
language sql stable security definer set search_path='' as $$
  select id from privado.gestores where tenant_id is null and ambiente is not null and
    case when auth.uid() is null then ambiente=coalesce(slug,'principal')
         else id=privado.tenant_atual() and (slug is null or ambiente=slug) end
$$;

-- salvar_barca regrava o catálogo mesmo ao mudar somente o status.
-- Permite esse upsert sem alterações, mas reserva entradas e ajustes ao CEO.
create function privado.proteger_catalogo() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if public.meu_papel()='gestor' and (tg_op<>'UPDATE' or (to_jsonb(old)-'ordem') is distinct from (to_jsonb(new)-'ordem')) then
    raise exception 'Alteração de produtos exige aprovação do CEO.';
  end if;
  return null;
end $$;
create trigger proteger_catalogo after insert or update or delete on public.itens_barca
  for each row execute function privado.proteger_catalogo();

alter table public.produtos_custos set schema privado;
revoke all on privado.produtos_custos from public,anon,authenticated;
create function public.ler_custos(p_barca uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(c)),'[]') from privado.produtos_custos c
    join public.itens_barca i on i.id=c.produto_id join public.barcas b on b.id=i.barca_id
    where b.id=p_barca and b.tenant_id=privado.tenant_atual());
end $$;

create or replace function public.salvar_estoque(produto uuid, versao timestamptz, dados jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare b public.barcas; normal numeric(12,2); promo numeric(10,2); ativa boolean;
begin
  if not public.pode_gerir_estoque(produto) then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where tenant_id=privado.tenant_atual()
    and id=(select barca_id from public.itens_barca where id=produto) for update;
  if not found or b.status='ENCERRADA' or b.updated_at is distinct from versao then
    raise exception 'Barca alterada ou encerrada. Atualize o painel.'; end if;
  if dados is null then
    delete from privado.produtos_custos where produto_id=produto;
    update public.itens_barca set promocao_ativa=false,preco_promocional=null where id=produto;
  else
    normal := (dados->>'preco_normal')::numeric;
    promo := (dados->>'preco_promocional')::numeric;
    ativa := (dados->>'promocao_ativa')::boolean;
    if normal is null or normal<0 or normal>9999999999.99 or promo>normal then
      raise exception 'Confira os preços de venda.'; end if;
    insert into privado.produtos_custos values(produto,(dados->>'estoque_atual')::integer,
      (dados->>'preco_custo')::numeric,promo)
    on conflict(produto_id) do update set estoque_atual=excluded.estoque_atual,
      preco_custo=excluded.preco_custo,preco_promocional=excluded.preco_promocional;
    update public.itens_barca set preco_normal=normal,promocao_ativa=ativa,
      preco_promocional=case when ativa then promo end where id=produto;
  end if;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
end $$;

create table privado.solicitacoes_estoque(
  id uuid primary key default gen_random_uuid(),
  ambiente text not null,
  tenant_id uuid not null,
  barca_id uuid not null,
  foreign key(tenant_id,barca_id) references public.barcas(tenant_id,id),
  produto_id uuid references public.itens_barca(id),
  nome_item text not null check(length(btrim(nome_item)) between 1 and 160),
  quantidade integer not null check(quantidade>0),
  status text not null default 'pendente' check(status in ('pendente','aprovado','rejeitado')),
  criado_por uuid not null references auth.users(id),
  criado_em timestamptz not null default now(),
  avaliado_por uuid references auth.users(id),
  avaliado_em timestamptz
);
create index solicitacoes_fila on privado.solicitacoes_estoque(tenant_id,barca_id,status,criado_em);
alter table privado.solicitacoes_estoque enable row level security;
revoke all on privado.solicitacoes_estoque from public,anon,authenticated;
create policy ler_equipe on privado.solicitacoes_estoque for select to authenticated
  using (tenant_id=privado.tenant_atual() and ambiente=public.meu_ambiente());
create policy solicitar_equipe on privado.solicitacoes_estoque for insert to authenticated
  with check (tenant_id=privado.tenant_atual() and ambiente=public.meu_ambiente()
    and criado_por=auth.uid() and status='pendente' and avaliado_por is null and avaliado_em is null);
create policy gerenciar_ceo on privado.solicitacoes_estoque for all to authenticated
  using (public.meu_papel()='ceo' and tenant_id=privado.tenant_atual() and ambiente=public.meu_ambiente())
  with check (public.meu_papel()='ceo' and tenant_id=privado.tenant_atual() and ambiente=public.meu_ambiente());

-- RPCs são a única interface para as tabelas privadas. Revalidam a sessão e o tenant.
create function privado.nome_estoque(nome text) returns text language sql immutable set search_path='' as $$
  select translate(lower(regexp_replace(btrim(nome),'[[:space:]]+',' ','g')),
    'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc')
$$;

create function public.solicitar_entrada(p_barca uuid,p_nome text,p_quantidade integer,p_produto uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_nome text:=btrim(p_nome); pedido uuid;
begin
  perform 1 from public.barcas where id=p_barca and tenant_id=privado.tenant_atual()
    and status<>'ENCERRADA' for share;
  if not found then raise exception 'Barca indisponível.'; end if;
  if p_produto is not null then
    select i.nome into v_nome from public.itens_barca i where i.id=p_produto and i.barca_id=p_barca;
    if not found then raise exception 'Produto indisponível.'; end if;
  elsif exists(select from public.itens_barca i where i.barca_id=p_barca
    and privado.nome_estoque(i.nome)=privado.nome_estoque(v_nome)) then
    raise exception 'Esse item já existe. Selecione o produto da lista.';
  end if;
  insert into privado.solicitacoes_estoque(ambiente,tenant_id,barca_id,produto_id,nome_item,quantidade,criado_por)
    values(public.meu_ambiente(),privado.tenant_atual(),p_barca,p_produto,v_nome,p_quantidade,auth.uid())
    returning id into pedido;
  return pedido;
end $$;

create function public.listar_entradas(p_barca uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'nome_item',nome_item,'produto_id',produto_id,
    'quantidade',quantidade,'status',status) order by criado_em desc),'[]')
  from privado.solicitacoes_estoque where tenant_id=privado.tenant_atual() and ambiente=public.meu_ambiente()
    and barca_id=p_barca and (public.meu_papel()='ceo' or criado_por=auth.uid())
$$;

create function public.avaliar_entrada(p_id uuid,p_aprovar boolean,p_versao timestamptz,p_dados jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare s privado.solicitacoes_estoque; b public.barcas; saldo integer; normal numeric(12,2);
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  select * into s from privado.solicitacoes_estoque where id=p_id and tenant_id=privado.tenant_atual()
    and ambiente=public.meu_ambiente() and status='pendente' for update;
  if not found then raise exception 'Solicitação indisponível ou já avaliada.'; end if;
  if p_aprovar then
    select * into b from public.barcas where id=s.barca_id and tenant_id=s.tenant_id for update;
    if not found or b.status='ENCERRADA' or b.updated_at is distinct from p_versao then
      raise exception 'Barca alterada ou encerrada. Atualize o painel.'; end if;
    if p_dados->>'preco_custo' is null or p_dados->>'preco_normal' is null then
      raise exception 'Informe custo e preço normal.'; end if;
    if s.produto_id is null then
      if exists(select from public.itens_barca i where i.barca_id=b.id and
        privado.nome_estoque(i.nome)=privado.nome_estoque(s.nome_item)) then
        raise exception 'Esse item já existe. Rejeite e solicite pelo produto cadastrado.'; end if;
      normal:=(p_dados->>'preco_normal')::numeric;
      insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
        quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto)
        values(b.id,s.nome_item,'un',1,1,s.quantidade,s.quantidade,normal,normal) returning id into s.produto_id;
    else
      update public.itens_barca set quantidade_disponivel=quantidade_disponivel+s.quantidade*quantidade_base_preco
        where id=s.produto_id and barca_id=b.id;
      if not found then raise exception 'Produto indisponível.'; end if;
    end if;
    select estoque_atual into saldo from privado.produtos_custos where produto_id=s.produto_id;
    perform public.salvar_estoque(s.produto_id,b.updated_at,p_dados ||
      jsonb_build_object('estoque_atual',coalesce(saldo,0)+s.quantidade));
  end if;
  update privado.solicitacoes_estoque set status=case when p_aprovar then 'aprovado' else 'rejeitado' end,
    produto_id=s.produto_id,avaliado_por=auth.uid(),avaliado_em=clock_timestamp() where id=s.id;
end $$;

-- Excluir um registro da fila não estorna uma entrada já aprovada.
create function public.excluir_solicitacao(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  delete from privado.solicitacoes_estoque where id=p_id and tenant_id=privado.tenant_atual()
    and ambiente=public.meu_ambiente();
end $$;

revoke all on function public.excluir_solicitacao(uuid), public.ler_custos(uuid), public.solicitar_entrada(uuid,text,integer,uuid),
  public.listar_entradas(uuid),public.avaliar_entrada(uuid,boolean,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.excluir_solicitacao(uuid), public.ler_custos(uuid), public.solicitar_entrada(uuid,text,integer,uuid),
  public.listar_entradas(uuid),public.avaliar_entrada(uuid,boolean,timestamptz,jsonb) to authenticated;
commit;

-- Para cada ambiente, use o UID do titular correspondente.
-- insert into privado.gestores(id,tenant_id,role) values ('<uid membro>','<uid titular>','gestor');
-- update privado.gestores set role='ceo' where id='<uid escolhido>';
