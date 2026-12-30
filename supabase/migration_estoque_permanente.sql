-- Após migration_solicitacoes_estoque.sql. As barcas mantêm cópias independentes.
begin;
lock table public.barcas, public.itens_barca, privado.produtos_custos,
  privado.solicitacoes_estoque in share row exclusive mode;

create table privado.estoque_produtos (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references privado.gestores(id),
  nome text not null check (btrim(nome)<>''),
  unidade text not null default 'un' check(unidade in ('un','g','kg','cx','pct')),
  passo_quantidade numeric(14,3) not null default 1 check(passo_quantidade>0),
  quantidade_base_preco numeric(14,3) not null default 1 check(quantidade_base_preco>0),
  meta_quantidade numeric(14,3) not null default 1 check(meta_quantidade>0),
  estoque_atual numeric(26,10) not null default 0 check(estoque_atual>=0 and estoque_atual<'Infinity'),
  preco_custo numeric(10,2) not null default 0 check(preco_custo>=0 and preco_custo<'Infinity'),
  preco_normal numeric(12,2) not null check(preco_normal>=0 and preco_normal<'Infinity'),
  preco_desconto numeric(12,2) not null check(preco_desconto between 0 and preco_normal),
  preco_promocional numeric(10,2) check(preco_promocional>0 and preco_promocional<'Infinity'),
  promocao_ativa boolean not null default false,
  check(not promocao_ativa or (preco_promocional is not null and preco_promocional<=preco_normal)),
  versao uuid not null default gen_random_uuid(),
  unique(tenant_id,id)
);
create unique index estoque_nome_loja on privado.estoque_produtos(tenant_id,privado.nome_estoque(nome));
alter table privado.estoque_produtos enable row level security;
revoke all on privado.estoque_produtos from public,anon,authenticated;
create policy estoque_ceo on privado.estoque_produtos for all to authenticated
  using (tenant_id=privado.tenant_atual() and public.meu_papel()='ceo')
  with check (tenant_id=privado.tenant_atual() and public.meu_papel()='ceo');

-- Um único saldo por nome. Prefere a última ficha gerencial, depois o catálogo mais recente.
-- Sem ficha, desconta os pagos e converte o saldo físico em porções da base de preço.
insert into privado.estoque_produtos(tenant_id,nome,unidade,passo_quantidade,quantidade_base_preco,
  meta_quantidade,estoque_atual,preco_custo,preco_normal,preco_desconto,preco_promocional,promocao_ativa)
select distinct on (b.tenant_id,privado.nome_estoque(i.nome))
  b.tenant_id,i.nome,i.unidade,i.passo_quantidade,i.quantidade_base_preco,i.meta_quantidade,
  coalesce(c.estoque_atual,greatest(0,i.quantidade_disponivel-coalesce(t.pago,0))/i.quantidade_base_preco),
  coalesce(c.preco_custo,0),i.preco_normal,i.preco_desconto,coalesce(i.preco_promocional,c.preco_promocional),i.promocao_ativa
from public.itens_barca i join public.barcas b on b.id=i.barca_id
left join privado.produtos_custos c on c.produto_id=i.id
left join privado.totais_lista t on t.item_barca_id=i.id
order by b.tenant_id,privado.nome_estoque(i.nome),(c.produto_id is not null) desc,
  (b.status<>'ENCERRADA') desc,b.created_at desc,b.updated_at desc,i.id;

alter table privado.solicitacoes_estoque drop constraint solicitacoes_estoque_produto_id_fkey;
update privado.solicitacoes_estoque s set produto_id=e.id
from public.itens_barca i, privado.estoque_produtos e
where s.produto_id=i.id and s.tenant_id=e.tenant_id and privado.nome_estoque(i.nome)=privado.nome_estoque(e.nome);
update privado.solicitacoes_estoque s set produto_id=e.id
from privado.estoque_produtos e where s.produto_id is null and s.status='pendente'
  and s.tenant_id=e.tenant_id and privado.nome_estoque(s.nome_item)=privado.nome_estoque(e.nome);
alter table privado.solicitacoes_estoque drop column barca_id,
  add foreign key(tenant_id,produto_id) references privado.estoque_produtos(tenant_id,id);
create index solicitacoes_permanentes on privado.solicitacoes_estoque(tenant_id,status,criado_em);

-- Mantém as fichas antigas para auditoria e desativa as escritas vinculadas à barca.
drop function public.avaliar_entrada(uuid,boolean,timestamptz,jsonb);
drop function public.solicitar_entrada(uuid,text,integer,uuid);
drop function public.listar_entradas(uuid);
drop function public.ler_custos(uuid);
drop function public.salvar_estoque(uuid,timestamptz,jsonb);

create function public.catalogo_estoque() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  return (select coalesce(jsonb_agg(case when public.meu_papel()='ceo' then to_jsonb(e)-'tenant_id'
    else jsonb_build_object('id',e.id,'nome',e.nome,'unidade',e.unidade,'quantidade_base_preco',e.quantidade_base_preco)
    end order by e.nome),'[]') from privado.estoque_produtos e where tenant_id=privado.tenant_atual());
end $$;

create function public.salvar_estoque(p_produto uuid,p_versao uuid,p_dados jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare loja uuid:=privado.tenant_atual(); normal numeric:=(p_dados->>'preco_normal')::numeric;
  oferta numeric:=(p_dados->>'preco_promocional')::numeric; custo numeric:=(p_dados->>'preco_custo')::numeric;
  saldo numeric:=(p_dados->>'estoque_atual')::numeric; ativa boolean:=(p_dados->>'promocao_ativa')::boolean;
  produto uuid;
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  if oferta>normal or saldo<0 or custo<0 or normal<0 then raise exception 'Confira o saldo e os preços.'; end if;
  if p_produto is null then
    insert into privado.estoque_produtos(tenant_id,nome,estoque_atual,preco_custo,preco_normal,
      preco_desconto,preco_promocional,promocao_ativa)
    values(loja,btrim(p_dados->>'nome'),saldo,custo,normal,normal,oferta,ativa) returning id into produto;
  else
    update privado.estoque_produtos set estoque_atual=saldo,preco_custo=custo,preco_normal=normal,
      preco_desconto=case when preco_desconto=preco_normal then normal else least(preco_desconto,normal) end,
      preco_promocional=oferta,promocao_ativa=ativa,versao=gen_random_uuid()
    where tenant_id=loja and id=p_produto and versao=p_versao returning id into produto;
    if not found then raise exception 'Produto alterado ou indisponível. Atualize o estoque.'; end if;
  end if;
  update privado.solicitacoes_estoque s set produto_id=produto from privado.estoque_produtos e
    where e.id=produto and s.tenant_id=loja and s.produto_id is null and s.status='pendente'
      and privado.nome_estoque(e.nome)=privado.nome_estoque(s.nome_item);
  return produto;
exception when unique_violation then raise exception 'Esse item já existe no estoque.';
end $$;

create function public.solicitar_entrada(p_nome text,p_quantidade integer,p_produto uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare loja uuid:=privado.tenant_atual(); v_nome text:=btrim(p_nome); pedido uuid;
begin
  if loja is null then raise exception 'Acesso restrito.'; end if;
  if p_produto is not null then
    select nome into v_nome from privado.estoque_produtos where id=p_produto and tenant_id=loja;
    if not found then raise exception 'Produto indisponível.'; end if;
  elsif exists(select from privado.estoque_produtos where tenant_id=loja and
    privado.nome_estoque(nome)=privado.nome_estoque(v_nome)) then
    raise exception 'Esse item já existe. Selecione o produto da lista.';
  end if;
  insert into privado.solicitacoes_estoque(ambiente,tenant_id,produto_id,nome_item,quantidade,criado_por)
    values(public.meu_ambiente(),loja,p_produto,v_nome,p_quantidade,auth.uid()) returning id into pedido;
  return pedido;
end $$;

create function public.listar_entradas() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'nome_item',nome_item,'produto_id',produto_id,
    'quantidade',quantidade,'status',status) order by criado_em desc),'[]')
  from privado.solicitacoes_estoque where tenant_id=privado.tenant_atual() and ambiente=public.meu_ambiente()
    and (public.meu_papel()='ceo' or criado_por=auth.uid())
$$;

create function public.avaliar_entrada(p_id uuid,p_aprovar boolean,p_versao uuid,p_dados jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare s privado.solicitacoes_estoque; saldo numeric:=0;
begin
  if public.meu_papel() is distinct from 'ceo' then raise exception 'Acesso restrito.'; end if;
  select * into s from privado.solicitacoes_estoque where id=p_id and tenant_id=privado.tenant_atual()
    and ambiente=public.meu_ambiente() and status='pendente' for update;
  if not found then raise exception 'Solicitação indisponível ou já avaliada.'; end if;
  if p_aprovar then
    if s.produto_id is not null then
      select estoque_atual into saldo from privado.estoque_produtos
        where id=s.produto_id and tenant_id=s.tenant_id and versao=p_versao for update;
      if not found then raise exception 'Produto alterado. Atualize o estoque.'; end if;
    end if;
    s.produto_id:=public.salvar_estoque(s.produto_id,p_versao,p_dados ||
      jsonb_build_object('nome',s.nome_item,'estoque_atual',saldo+s.quantidade));
  end if;
  update privado.solicitacoes_estoque set status=case when p_aprovar then 'aprovado' else 'rejeitado' end,
    produto_id=s.produto_id,avaliado_por=auth.uid(),avaliado_em=clock_timestamp() where id=s.id;
end $$;

-- Reutiliza a criação anterior (inclusive a opção de reuso histórico) na mesma transação.
alter function public.criar_nova_barca(jsonb) set schema privado;
revoke all on function privado.criar_nova_barca(jsonb) from public,anon,authenticated;
create function public.criar_nova_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare nova jsonb; ids jsonb:=coalesce(dados->'produtos_estoque','[]'); total integer;
begin
  if jsonb_array_length(ids)=0 then return privado.criar_nova_barca(dados); end if;
  if public.meu_papel() is distinct from 'ceo' or dados->>'copiar_itens_de_barca_id' is not null then
    raise exception 'Seleção de estoque inválida.'; end if;
  nova:=privado.criar_nova_barca(dados);
  insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
    quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,preco_promocional,promocao_ativa,ordem)
  select (nova->>'id')::uuid,nome,unidade,passo_quantidade,quantidade_base_preco,
    round(estoque_atual*quantidade_base_preco,3),meta_quantidade,preco_normal,preco_desconto,
    case when promocao_ativa then preco_promocional end,promocao_ativa,row_number() over(order by nome)
  from privado.estoque_produtos where tenant_id=privado.tenant_atual() and estoque_atual>0
    and id in (select value::uuid from jsonb_array_elements_text(ids));
  get diagnostics total=row_count;
  if total<>jsonb_array_length(ids) then raise exception 'Produto indisponível ou repetido.'; end if;
  return public.ler_barca_admin();
end $$;

revoke all on function public.catalogo_estoque(),public.salvar_estoque(uuid,uuid,jsonb),
  public.solicitar_entrada(text,integer,uuid),public.listar_entradas(),public.avaliar_entrada(uuid,boolean,uuid,jsonb),
  public.criar_nova_barca(jsonb) from public,anon,authenticated;
grant execute on function public.catalogo_estoque(),public.salvar_estoque(uuid,uuid,jsonb),
  public.solicitar_entrada(text,integer,uuid),public.listar_entradas(),public.avaliar_entrada(uuid,boolean,uuid,jsonb),
  public.criar_nova_barca(jsonb) to authenticated;
commit;
