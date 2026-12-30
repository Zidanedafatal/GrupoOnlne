-- Após migration_links_loja.sql. Executar como proprietário do banco.
begin;
alter table privado.gestores
  add column role text not null default 'gestor' check(role in ('ceo','gestor')),
  add column tenant_id uuid references privado.gestores(id),
  add check(tenant_id is null or ambiente is null);

-- Titular mantém o slug único. Membros apontam para o titular, sem slug próprio.
create or replace function privado.tenant_atual() returns uuid
language sql stable security definer set search_path='' as $$
  select t.id from privado.gestores g join privado.gestores t on t.id=coalesce(g.tenant_id,g.id)
  where g.id=auth.uid() and t.ambiente is not null
$$;
create or replace function public.meu_ambiente() returns text
language sql stable security definer set search_path='' as $$
  select ambiente from privado.gestores where id=privado.tenant_atual()
$$;
create or replace function privado.tenant_loja(slug text) returns uuid
language sql stable security definer set search_path='' as $$
  select id from privado.gestores where ambiente is not null and
    case when auth.uid() is null then ambiente=coalesce(slug,'principal')
         else id=privado.tenant_atual() and (slug is null or ambiente=slug) end
$$;
create function public.meu_papel() returns text
language sql stable security definer set search_path='' as $$
  select role from privado.gestores where id=auth.uid() and privado.tenant_atual() is not null
$$;

-- Apenas a oferta publicada integra o JSON do catálogo.
alter table public.itens_barca
  add column promocao_ativa boolean not null default false,
  add column preco_promocional numeric(10,2),
  add check(case when promocao_ativa then preco_promocional is not null
    and preco_promocional>0 and preco_promocional<=preco_normal else preco_promocional is null end);

create table public.produtos_custos(
  produto_id uuid primary key references public.itens_barca(id) on delete restrict,
  estoque_atual integer not null default 0 check(estoque_atual>=0),
  preco_custo numeric(10,2) not null default 0 check(preco_custo>=0 and preco_custo<'Infinity'),
  preco_promocional numeric(10,2) check(preco_promocional>0 and preco_promocional<'Infinity')
);
create function public.pode_gerir_estoque(produto uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce(public.meu_papel()='ceo',false) and exists(
    select from public.itens_barca i join public.barcas b on b.id=i.barca_id
    where i.id=produto and b.tenant_id=privado.tenant_atual())
$$;
alter table public.produtos_custos enable row level security;
create policy somente_ceo on public.produtos_custos for all to authenticated
  using(public.pode_gerir_estoque(produto_id)) with check(public.pode_gerir_estoque(produto_id));
revoke all on public.produtos_custos from public, anon, authenticated;
grant select on public.produtos_custos to authenticated;

-- Escritas atômicas. O proprietário da função ignora RLS, por isso repetimos a autorização.
create function public.salvar_estoque(produto uuid, versao timestamptz, dados jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare b public.barcas; normal numeric(12,2); promo numeric(10,2); ativa boolean;
begin
  if not public.pode_gerir_estoque(produto) then raise exception 'Acesso restrito.'; end if;
  select * into b from public.barcas where tenant_id=privado.tenant_atual()
    and id=(select barca_id from public.itens_barca where id=produto) for update;
  if not found or b.status='ENCERRADA' or b.updated_at is distinct from versao then
    raise exception 'Barca alterada ou encerrada. Atualize o painel.'; end if;
  if dados is null then
    delete from public.produtos_custos where produto_id=produto;
    update public.itens_barca set promocao_ativa=false,preco_promocional=null where id=produto;
  else
    normal := (dados->>'preco_normal')::numeric;
    promo := (dados->>'preco_promocional')::numeric;
    ativa := (dados->>'promocao_ativa')::boolean;
    if normal is null or normal<0 or normal>9999999999.99 or promo>normal then
      raise exception 'Confira os preços de venda.'; end if;
    insert into public.produtos_custos values(produto,(dados->>'estoque_atual')::integer,
      (dados->>'preco_custo')::numeric,promo)
    on conflict(produto_id) do update set estoque_atual=excluded.estoque_atual,
      preco_custo=excluded.preco_custo,preco_promocional=excluded.preco_promocional;
    update public.itens_barca set preco_normal=normal,promocao_ativa=ativa,
      preco_promocional=case when ativa then promo end where id=produto;
  end if;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
end $$;
revoke all on function public.meu_papel(),public.pode_gerir_estoque(uuid),
  public.salvar_estoque(uuid,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.meu_papel(),public.pode_gerir_estoque(uuid),
  public.salvar_estoque(uuid,timestamptz,jsonb) to authenticated;

-- Congela a oferta nas duas faixas de meta e guarda o preço de referência do pedido.
alter table public.itens_pedido add column preco_referencia numeric(12,2);
create function privado.aplicar_oferta() returns trigger
language plpgsql set search_path='' as $$
declare oferta numeric;
begin
  select preco_promocional into oferta from public.itens_barca
    where id=new.item_barca_id and barca_id=new.barca_id and promocao_ativa;
  if oferta>0 then
    new.preco_referencia:=new.preco_unitario_normal;
    new.preco_unitario_normal:=oferta;
    new.preco_unitario_com_desconto:=oferta;
  end if;
  return new;
end $$;
create trigger aplicar_oferta before insert on public.itens_pedido
  for each row execute function privado.aplicar_oferta();
commit;

-- Provisionamento manual, substituindo os UUIDs:
-- update privado.gestores set role='ceo' where id='<uid titular>';
-- insert into privado.gestores(id,tenant_id) values ('<uid gestor>','<uid titular>');
