# Mapa do sistema de barcas

A aplicação usa React, TypeScript e Vite. O [mapa geral do produto](docs/PROJECT_MAP.md) detalha as entidades, o ciclo dos pedidos, as regras de preço e a configuração dos ambientes.

## Instalação e dados

Aplique [migration_barcas_paralelas_e_meta.sql](supabase/migration_barcas_paralelas_e_meta.sql) após `migration_reordenar_itens_barca.sql` e antes de publicar a nova interface. A migração substitui o índice único por um índice de consulta. Barcas existentes recebem `tipo = 'normal'` e `pagamentos_liberados = true`.

- `public.barcas` guarda o tipo, a meta geral positiva em `meta_total` para encomendas e a liberação de pagamento. A data limite é opcional. O status controla a abertura.
- `public.itens_barca.sob_encomenda` identifica itens manuais. Eles têm preço por unidade e passo de venda e não entram em vínculos, sincronização ou baixas do estoque permanente, mesmo com nomes iguais. O limite técnico de quantidade é o de `numeric(14,3)`.
- O progresso soma as quantidades de todos os itens dos pedidos não cancelados, sem conversão de unidades. A meta é um mínimo. Pode ser ultrapassada e a equipe também pode liberar o pagamento antes de atingi-la.

## Supabase e acesso

- `criar_nova_barca(dados)` aceita `tipo` e `meta_total`. O banco inicia encomendas coletivas com pagamentos bloqueados.
- `ler_barca_admin(p_barca)` usa o tenant da sessão. `ler_barca(p_token,p_ambiente,p_barca)` usa o ambiente da vitrine e o token para o pedido pessoal. O ID é opcional. A leitura traz a barca selecionada e resumos em `barcas_abertas`. O painel também recebe `barcas_fechadas`.
- `adicionar_encomenda_barca` e `liberar_pagamentos_barca` exigem gestor ou CEO do ambiente e uma barca de meta não arquivada.
- Reservas usam `AGUARDANDO_PIX`. Antes da liberação a leitura pública omite o objeto Pix, a fila de pendências exclui as reservas e o banco bloqueia informar Pix, pagar depois e confirmar pagamento. A liberação mantém os pedidos e tokens e habilita a conferência normal.

## Telas e serviços

`src/components/Barcas.tsx` reúne seletor, progresso, liberação, cópia de link e inclusão manual. `AdminPage.tsx` separa conferência, configuração, compras e etiquetas por barca. Estoque, pendências e histórico continuam por ambiente. Após a liberação, a conferência oferece cobrança pelo WhatsApp com cliente, barca, itens, total e chave Pix.

`ClientePage.tsx` e `Checkout.tsx` alternam entre reserva e pagamento. Links diretos usam `/?barca=<id>` ou `/?ambiente=teste&barca=<id>`. A troca mantém o ambiente e não repassa o token de outra barca.

`supabaseStorage.ts` chama as RPCs. Na demonstração local, `storageService.ts` mantém a chave anterior e armazena barcas adicionais no sufixo `-paralelas` por ambiente. Os dados locais servem apenas para demonstração.

Na vitrine, `ClientePage.tsx` renderiza `Produto.tsx` em “Escolha seus produtos”. O utilitário `src/utils/identificarProduto.ts` separa o emoji inicial do título, ignora carrinhos no nome e usa um monograma de até duas letras quando falta emoji. `src/index.css` mantém o espaço de 60 × 60 px e destaca os produtos selecionados com borda verde e ✓.

## Verificação

`tests/ambiente.test.mjs` aplica as migrações em PGlite e verifica pedidos paralelos, acesso entre ambientes, liberação e saldo físico. `tests/barca.test.mjs` cobre seleção local, reserva acima da meta, cobrança e fluxo normal. Execute `npm run lint`, `npx tsc --noEmit`, `npm test` e `npm run build`.

## Histórico de Alterações

- 2026-12-30 — Ajustada a leitura de emojis dos cards para tratar espaços invisíveis, seletores de apresentação e carrinhos no texto. Incluídos testes dos títulos e monogramas.

- 2026-12-30 — Substituído o carrinho genérico dos cards por emoji ou monograma com indicação de seleção.

- 2026-12-30 — Incluídas barcas paralelas, encomendas coletivas, itens manuais, links por barca, liberação de Pix e cobrança pelo WhatsApp. Atualizados os testes e o mapa do produto.
