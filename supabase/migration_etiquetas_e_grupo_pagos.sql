-- Aplicar após migration_divisao_e_gramas_livres.sql.
begin;

alter table public.pedidos add column if not exists endereco text;
alter table public.configuracoes_sistema
  add column if not exists link_grupo_pagos text,
  add column if not exists modo_liberacao_grupo_pagos text not null default 'ao_informar'
    check (modo_liberacao_grupo_pagos in ('ao_informar','ao_confirmar'));

-- privado.pedido já inclui o endereço via to_jsonb, sem o token.
-- CREATE OR REPLACE mantém os privilégios das funções existentes.
create or replace function public.criar_pedido(dados jsonb, versao timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where id=(dados->>'barca_id')::uuid for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Barca fechada.'; end if;
  if versao is not null and versao <> b.updated_at then raise exception 'A barca mudou. Revise o pedido.'; end if;
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix,valor_entrega,endereco,observacao)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0,b.valor_entrega,nullif(btrim(dados->>'endereco', E' \t\r\n'),''),left(btrim(coalesce(dados->>'observacao','')),200)) returning * into p;
  perform privado.substituir_itens(b,p,dados);
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return jsonb_build_object('pedido',privado.pedido(p),'token',p.token_pix);
end $$;

create or replace function public.editar_pedido(p_id uuid,p_token uuid,dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.barcas; p public.pedidos;
begin
  select * into b from public.barcas where id=(select barca_id from public.pedidos
    where id=p_id and token_pix=p_token) for update;
  if not found or b.status <> 'ABERTA' then raise exception 'Pedido indisponível ou barca fechada.'; end if;
  select * into p from public.pedidos where id=p_id and token_pix=p_token and barca_id=b.id for update;
  if not found or p.status <> 'AGUARDANDO_PIX' then raise exception 'Pedido bloqueado para alterações.'; end if;
  perform privado.substituir_itens(b,p,dados);
  update public.pedidos set endereco=case when dados ? 'endereco' then nullif(btrim(dados->>'endereco', E' \t\r\n'),'') else p.endereco end,
    observacao=case when dados ? 'observacao' then left(btrim(coalesce(dados->>'observacao','')),200) else p.observacao end,
    nome_cliente=coalesce(btrim(dados->>'nome_cliente'),p.nome_cliente),
    whatsapp_cliente=coalesce(dados->>'whatsapp_cliente',p.whatsapp_cliente),
    updated_at=clock_timestamp() where id=p.id;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  perform privado.recalcular_lista(b.id);
  select * into strict p from public.pedidos where id=p.id;
  return privado.pedido(p);
end $$;

create or replace function public.criar_pedido_admin(dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  b public.barcas;
  p public.pedidos;
  estado text;
  entrega numeric;
begin
  if not public.e_gestor() then raise exception 'Acesso restrito ao gestor.'; end if;
  select * into b from public.barcas where id=(dados->>'barca_id')::uuid for update;
  if not found then raise exception 'Barca inválida.'; end if;
  if b.status='ENCERRADA' then raise exception 'Barca encerrada não pode ser alterada.'; end if;
  estado := coalesce(dados->>'status_inicial',dados->>'status','AGUARDANDO_PIX');
  if estado not in ('AGUARDANDO_PIX','PAGO') then raise exception 'Status inicial inválido.'; end if;
  if jsonb_typeof(dados->'valor_entrega') <> 'number' then raise exception 'Valor de entrega inválido.'; end if;
  entrega := coalesce((dados->>'valor_entrega')::numeric,b.valor_entrega);
  if entrega < 0 then raise exception 'Valor de entrega inválido.'; end if;

  -- Primeiro anota para incluir as próprias quantidades na meta antes de travar o valor.
  insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix,valor_entrega,endereco,observacao)
    values(b.id,btrim(dados->>'nome_cliente'),dados->>'whatsapp_cliente',0,entrega,nullif(btrim(dados->>'endereco', E' \t\r\n'),''),left(btrim(coalesce(dados->>'observacao','')),200))
    returning * into p;
  perform privado.substituir_itens(b,p,dados);
  perform privado.recalcular_lista(b.id);
  update public.pedidos set status=estado where id=p.id returning * into p;
  update public.barcas set updated_at=clock_timestamp() where id=b.id;
  return privado.pedido(p);
end $$;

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
    perform privado.substituir_itens(b,p,dados);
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

create or replace function privado.detalhe_barca(p_token uuid, arquivo uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(b) || coalesce((
    select jsonb_build_object('link_grupo_pagos',c.link_grupo_pagos)
    from public.configuracoes_sistema c
    where c.id=1 and c.link_grupo_pagos is not null and (
      (public.e_gestor() and p_token is null) or exists (
        select 1 from public.pedidos p
        where p.barca_id=b.id and p.token_pix=p_token
          and (p.status='PAGO' or (p.status='AGUARDANDO_CONFIRMACAO'
            and c.modo_liberacao_grupo_pagos='ao_informar'))
      )
    )
  ),'{}'::jsonb) || jsonb_build_object(
    'itens', coalesce((select jsonb_agg(to_jsonb(i) - 'ordem' order by i.ordem,i.id)
      from public.itens_barca i where i.barca_id=b.id and (i.ativo or public.e_gestor()
        or exists(select 1 from public.itens_pedido l join public.pedidos p on p.id=l.pedido_id
          where l.item_barca_id=i.id and p.token_pix=p_token and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')))),'[]'::jsonb),
    'pedidos', coalesce((select jsonb_agg(privado.pedido(p) order by p.created_at)
      from public.pedidos p where p.barca_id=b.id and (public.e_gestor()
        or (p.token_pix=p_token and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')))),'[]'::jsonb),
    'pedido_token_id', (select p.id from public.pedidos p where p.barca_id=b.id and p.token_pix=p_token
      and p.status in ('AGUARDANDO_PIX','AGUARDANDO_CONFIRMACAO','PAGO')),
    'reservas', (select coalesce(jsonb_object_agg(i.id,
      jsonb_build_object('quantidade_na_lista',coalesce(t.total_lista,0)) ||
      case when public.e_gestor() then jsonb_build_object('quantidade_pago',coalesce(t.pago,0),
        'quantidade_anotada',coalesce(t.anotado,0),'quantidade_aguardando_confirmacao',coalesce(t.aguardando,0))
        else '{}'::jsonb end),'{}')
      from public.itens_barca i left join privado.totais_lista t on t.item_barca_id=i.id
      where i.barca_id=b.id and (i.ativo or public.e_gestor()))
  ) || case when public.e_gestor() then jsonb_build_object(
    'checklist',(select to_jsonb(c)-'barca_id' from public.checklist_operacional c where c.barca_id=b.id),
    'total_pagos',(select count(*) from public.pedidos p where p.barca_id=b.id and p.status='PAGO')
  ) else '{}'::jsonb end from public.barcas b
  where (arquivo is null and b.status in ('ABERTA','FECHADA'))
     or (b.id=arquivo and b.status='ENCERRADA' and public.e_gestor())
$$;

create or replace function public.salvar_configuracoes_sistema(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  t jsonb := dados->'textos';
  m jsonb := dados->'templates_whatsapp';
  p jsonb := dados->'padroes_operacao';
  link text := nullif(btrim(dados->>'link_grupo_pagos'),'');
  resultado jsonb;
begin
  if public.e_gestor() is not true then raise exception 'Acesso restrito.'; end if;
  if jsonb_typeof(t) is distinct from 'object' or jsonb_typeof(m) is distinct from 'object'
    or jsonb_typeof(p) is distinct from 'object' or octet_length(dados::text) > 65536
  then raise exception 'Configurações inválidas.'; end if;

  if t - array['marca','sem_barca','aguarde','fechada','produtos','promocao','revisar','pagar'] <> '{}'
    or m - array['divulgacao','meta','cobranca','comprovante_cliente'] <> '{}'
    or exists (select from jsonb_each(t || m) where jsonb_typeof(value) <> 'string'
      or btrim(value #>> '{}') = '' or length(value #>> '{}') > case when t ? key then 300 else 3000 end)
    or p - array['descricao','entrega','copiar','abrir'] <> '{}'
    or (p ? 'descricao' and (jsonb_typeof(p->'descricao') <> 'string' or length(p->>'descricao') > 500))
    or (p ? 'copiar' and jsonb_typeof(p->'copiar') <> 'boolean')
    or (p ? 'abrir' and jsonb_typeof(p->'abrir') <> 'boolean')
    or (p ? 'entrega' and (jsonb_typeof(p->'entrega') <> 'string'
      or p->>'entrega' !~ '^([0-9]{1,6}([.,][0-9]{1,2})?)?$'))
  then raise exception 'Confira os campos das configurações.'; end if;

  if link is not null and link !~* '^https?://[[:alnum:]]([[:alnum:].-]*[[:alnum:]])?(:[0-9]{1,5})?([/?#][^[:space:]]*)?$'
    then raise exception 'Informe uma URL HTTP ou HTTPS válida para o grupo.'; end if;

  update public.configuracoes_sistema c
    set link_grupo_pagos=case when dados ? 'link_grupo_pagos' then link else c.link_grupo_pagos end,
        modo_liberacao_grupo_pagos=coalesce(dados->>'modo_liberacao_grupo_pagos',c.modo_liberacao_grupo_pagos),
        textos=t, padroes_operacao=p, updated_at=clock_timestamp(),
        -- Preserva o modelo quando um painel antigo envia só os três campos originais.
        templates_whatsapp=(templates_whatsapp - array['divulgacao','meta','cobranca']) || m
    where id=1 and updated_at=(dados->>'updated_at')::timestamptz
    returning to_jsonb(c) - 'id' into resultado;
  if not found then raise exception 'Configurações alteradas. Recarregue a página.'; end if;
  return resultado;
end;
$$;

commit;
