-- Executar após migration_taxa_entrega.sql.
begin;

create table if not exists privado.contadores_pedidos_dia (
  data_pedido date primary key,
  ultimo_numero integer not null default 0 check (ultimo_numero >= 0)
);
alter table privado.contadores_pedidos_dia enable row level security;
revoke all on table privado.contadores_pedidos_dia from public, anon, authenticated;

-- O bloqueio da alteração de tabela protege também a carga inicial.
alter table public.pedidos
  add column if not exists data_pedido date,
  add column if not exists numero_pedido integer check (numero_pedido > 0);

with antigos as (
  select id, (created_at at time zone 'America/Sao_Paulo')::date dia,
    row_number() over (partition by (created_at at time zone 'America/Sao_Paulo')::date
      order by created_at, id) as numero
  from public.pedidos
  where numero_pedido is null
)
update public.pedidos p set data_pedido=a.dia, numero_pedido=a.numero
from antigos a where a.id=p.id;

alter table public.pedidos alter column data_pedido set not null,
  alter column numero_pedido set not null;
create unique index if not exists pedidos_localizador_diario
  on public.pedidos(data_pedido,numero_pedido);

insert into privado.contadores_pedidos_dia as c(data_pedido,ultimo_numero)
select data_pedido,max(numero_pedido) from public.pedidos group by data_pedido
on conflict(data_pedido) do update set ultimo_numero=greatest(c.ultimo_numero,excluded.ultimo_numero);

create or replace function privado.localizar_pedido() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if new.data_pedido is distinct from old.data_pedido or new.numero_pedido is distinct from old.numero_pedido
       or new.created_at is distinct from old.created_at then
      raise exception 'O localizador e a data de criação são permanentes.';
    end if;
    return new;
  end if;
  new.data_pedido := (new.created_at at time zone 'America/Sao_Paulo')::date;
  insert into privado.contadores_pedidos_dia as c(data_pedido,ultimo_numero)
    values(new.data_pedido,1)
    on conflict(data_pedido) do update set ultimo_numero=c.ultimo_numero+1
    returning ultimo_numero into new.numero_pedido;
  return new;
end $$;
revoke execute on function privado.localizar_pedido() from public,anon,authenticated;
drop trigger if exists pedidos_localizador on public.pedidos;
create trigger pedidos_localizador before insert or update of numero_pedido,data_pedido,created_at
on public.pedidos for each row execute function privado.localizar_pedido();

-- O número diário nunca participa da identificação do usuário ou da autorização.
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
  select * into b from public.barcas where id=(select barca_id from public.pedidos where id=p_id) for update;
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
    perform privado.substituir_itens(b,p,dados);
    select sum(round(l.quantidade *
      case when t.total_lista >= i.meta_quantidade then l.preco_unitario_com_desconto
      else l.preco_unitario_normal end / l.quantidade_base_preco,2))
    into subtotal from public.itens_pedido l
      join public.itens_barca i on i.id=l.item_barca_id
      join privado.totais_lista t on t.item_barca_id=i.id
      where l.pedido_id=p.id;
  end if;

  update public.pedidos set nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    valor_entrega=entrega, valor_pix=subtotal+entrega, updated_at=clock_timestamp()
    where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return privado.pedido(p);
end $$;

revoke execute on function public.editar_pedido_admin(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.editar_pedido_admin(uuid,jsonb) to authenticated;
commit;
