begin;

create or replace function public.criar_nova_barca(dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare nova uuid; origem uuid; estado text; taxa numeric;
  modo text := coalesce(dados->>'modo_copia_estoque','SALDO_PAGOS');
  ajustes jsonb := coalesce(dados->'itens_reuso','[]'::jsonb);
begin
  if not public.e_gestor() then raise exception 'Acesso restrito.'; end if;
  if exists(select from public.barcas where status in ('ABERTA','FECHADA')) then
    raise exception 'Encerre a barca atual antes de criar uma nova.';
  end if;
  estado := coalesce(dados->>'status','FECHADA');
  if estado not in ('ABERTA','FECHADA') or jsonb_typeof(dados->'titulo') is distinct from 'string'
    or btrim(dados->>'titulo')='' or jsonb_typeof(dados->'descricao') not in ('string','null')
    or jsonb_typeof(dados->'pix') is distinct from 'object'
    or exists(select from unnest(array['tipo_chave','chave_pix','beneficiario','whatsapp_organizador']) k
              where jsonb_typeof(dados->'pix'->k) is distinct from 'string')
    then raise exception 'Confira título, descrição, status e Pix.'; end if;
  if jsonb_typeof(dados->'valor_entrega') <> 'number' then raise exception 'Entrega inválida.'; end if;
  taxa := coalesce((dados->>'valor_entrega')::numeric,0);
  if taxa<0 then raise exception 'Entrega inválida.'; end if;
  origem := (dados->>'copiar_itens_de_barca_id')::uuid;
  if origem is not null and not exists(select from public.barcas where id=origem and status='ENCERRADA')
    then raise exception 'Catálogo de origem inválido.'; end if;
  if modo not in ('SALDO_PAGOS','SALDO_LISTA','ESTOQUE_CHEIO')
    or jsonb_typeof(ajustes) <> 'array' then raise exception 'Modo ou ajustes de estoque inválidos.'; end if;
  if exists (
    select from jsonb_array_elements(ajustes) a
    left join public.itens_barca i on i.id=(a->>'item_origem_id')::uuid and i.barca_id=origem and i.ativo
    where i.id is null or jsonb_typeof(a->'incluir') is distinct from 'boolean'
      or (a ? 'quantidade_disponivel' and (jsonb_typeof(a->'quantidade_disponivel') <> 'number'
        or (a->>'quantidade_disponivel')::numeric < 0
        or (a->>'quantidade_disponivel')::numeric >= 100000000000
        or round((a->>'quantidade_disponivel')::numeric,3) <> (a->>'quantidade_disponivel')::numeric))
  ) or exists (
    select from jsonb_array_elements(ajustes) a group by (a->>'item_origem_id')::uuid having count(*) > 1
  ) then raise exception 'Confira os produtos e as quantidades de reuso.'; end if;

  insert into public.barcas(titulo,descricao,status,pix,valor_entrega,encerramento_em)
    values(btrim(dados->>'titulo'),coalesce(dados->>'descricao',''),estado,dados->'pix',taxa,
      nullif(dados->>'encerramento_em','')::timestamptz)
    on conflict do nothing returning id into nova;
  if nova is null then raise exception 'Encerre a barca atual antes de criar uma nova.'; end if;
  insert into public.itens_barca(barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
    quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,ordem,ativo)
    select nova,i.nome,i.unidade,i.passo_quantidade,i.quantidade_base_preco,
      s.saldo,i.meta_quantidade,i.preco_normal,i.preco_desconto,i.ordem,s.saldo > 0
    from public.itens_barca i
    left join privado.totais_lista t on t.item_barca_id=i.id
    left join jsonb_to_recordset(ajustes) a(item_origem_id uuid,incluir boolean,quantidade_disponivel numeric)
      on a.item_origem_id=i.id
    cross join lateral (
      select coalesce(a.quantidade_disponivel, greatest(0, i.quantidade_disponivel -
        case modo when 'SALDO_PAGOS' then coalesce(t.pago,0)
                  when 'SALDO_LISTA' then coalesce(t.total_lista,0) else 0 end)) as saldo
    ) s
    where i.barca_id=origem and i.ativo and coalesce(a.incluir,true);
  return public.ler_barca();
end $$;

revoke execute on function public.criar_nova_barca(jsonb) from public,anon,authenticated;
grant execute on function public.criar_nova_barca(jsonb) to authenticated;

commit;
