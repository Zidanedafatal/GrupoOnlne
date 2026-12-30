begin;

create or replace function public.ler_textos_sistema() returns jsonb
language sql stable security definer set search_path = '' as $$
  select textos || jsonb_strip_nulls(jsonb_build_object(
    'comprovante_cliente', templates_whatsapp->>'comprovante_cliente'
  ))
  from public.configuracoes_sistema where id = 1
$$;

create or replace function public.salvar_configuracoes_sistema(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  t jsonb := dados->'textos';
  m jsonb := dados->'templates_whatsapp';
  p jsonb := dados->'padroes_operacao';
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

  update public.configuracoes_sistema c
    set textos=t, padroes_operacao=p, updated_at=clock_timestamp(),
        -- Preserva o modelo quando um painel antigo envia só os três campos originais.
        templates_whatsapp=(templates_whatsapp - array['divulgacao','meta','cobranca']) || m
    where id=1 and updated_at=(dados->>'updated_at')::timestamptz
    returning to_jsonb(c) - 'id' into resultado;
  if not found then raise exception 'Configurações alteradas. Recarregue a página.'; end if;
  return resultado;
end;
$$;

revoke all on function public.ler_textos_sistema(), public.salvar_configuracoes_sistema(jsonb)
  from public, anon, authenticated;
grant execute on function public.ler_textos_sistema() to anon, authenticated;
grant execute on function public.salvar_configuracoes_sistema(jsonb) to authenticated;

commit;
