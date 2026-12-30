begin;

-- O catálogo e os dados de gestão são consultados pelas RPCs.
revoke all on table public.barcas, public.itens_barca, public.pedidos,
  public.itens_pedido, public.checklist_operacional, public.configuracoes_sistema,
  privado.gestores, privado.contadores_pedidos_dia, privado.totais_lista,
  privado.reservas, privado.subtotais_pedido from public, anon, authenticated;

drop policy if exists catalogo on public.barcas;
drop policy if exists produtos on public.itens_barca;

commit;
