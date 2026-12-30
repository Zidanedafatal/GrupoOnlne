# Mapa Oficial do SaaS - Gestão de Compras Coletivas

Este documento é a fonte única da verdade para arquitetura, modelo de dados, regras de negócio e evolução do produto.

## 1. Visão Geral e Proposta de Valor

O produto transforma a gestão de compras coletivas feita em grupos de WhatsApp em uma experiência web mobile-first. O organizador abre uma **barca** (lista de compra coletiva de mercado ou atacado), cadastra produtos e metas de quantidade e compartilha o link com os clientes.

O cliente anota o pedido e pode alterá-lo ou cancelá-lo antes de sinalizar o Pix. A lista define o desconto por produto. O Pix é opcional no momento da anotação e a conferência é manual.

Proposta de valor:

- Cliente: participação simples, sem login, com progresso da meta e cálculo claro do valor.
- Organizador: conferência manual de pagamentos, consolidação automática de compras e separação por cliente.
- Produto: persistência desacoplada, com adaptadores local e Supabase.

## 2. Entidades e Modelo de Dados

Todos os tipos TypeScript oficiais ficam em `src/types/index.ts`.

### 2.1 Tipos compartilhados

- `StatusBarca`: `"ABERTA" | "FECHADA" | "ENCERRADA"`.
- `StatusPedido`: `"CANCELADO" | "PAGO" | "AGUARDANDO_CONFIRMACAO" | "AGUARDANDO_PIX"`.
- `UnidadeMedida`: `"g" | "kg" | "un" | "pct" | "cx" | "ml" | "l"`.
- `TipoChavePix`: `"CPF" | "CNPJ" | "EMAIL" | "TELEFONE" | "ALEATORIA"`.
- Datas são strings ISO 8601 (`string`).
- Valores monetários são números em reais, com duas casas decimais na apresentação.

### 2.2 `Barca`

Representa uma lista de compra coletiva de mercado ou atacado.

| Campo | Tipo | Obrigatório | Descrição |
|---|---|---:|---|
| `id` | `string` | Sim | Identificador único. |
| `titulo` | `string` | Sim | Nome exibido aos clientes. |
| `descricao` | `string` | Sim | Instruções ou contexto da compra. |
| `status` | `StatusBarca` | Sim | Controla abertura para novos pedidos. |
| `encerradaEm` | `string` | Não | Instante do arquivamento em ISO 8601. |
| `encerramentoEm` | `string` | Não | Prazo anunciado em ISO 8601. O status controla o fechamento. |
| `valorEntrega` | `number` | Sim | Taxa fixa em reais para novos pedidos. O padrão é zero. |
| `tipo` | `normal` ou `meta` | No banco | Regra de cobrança da barca. |
| `metaTotal` | `number` | Para meta | Quantidade geral positiva. |
| `totalReservado` | `number` | Não | Quantidade acumulada na leitura. |
| `pagamentosLiberados` | `boolean` | No banco | Autoriza o fluxo de pagamento. |
| `barcasAbertas`, `barcasFechadas` | `ResumoAtiva[]` | Não | Seletor do ambiente. As fechadas aparecem no painel. |
| `pix` | `ConfiguracaoPix` | No cadastro | Omitido da leitura pública enquanto a cobrança estiver bloqueada. |
| `itens` | `ItemBarca[]` | Sim | Produtos disponíveis. |
| `pedidoTokenId` | `string` | Não | ID do pedido acessível pelo token apresentado. |
| `reservas` | `Record<string, QuantidadesReservadas>` | Não | Agregados do servidor por ID de produto. |
| `totalPagos` | `number` | Não | Contagem administrativa sem identificação dos clientes. |
| `checklist` | `Checklist` | Não | Marcações da rodada local, ausentes antes do primeiro uso ou após a limpeza. |
| `pedidos` | `Pedido[]` | Sim | Pedidos associados à barca. |
| `createdAt` | `string` | Sim | Criação ISO 8601. |
| `updatedAt` | `string` | Sim | Última alteração ISO 8601. |

Relacionamentos:

- Uma `Barca` possui muitos `ItemBarca`.
- Uma `Barca` possui muitos `Pedido`.
- `ItemBarca.barcaId` referencia `Barca.id`.
- `Pedido.barcaId` referencia `Barca.id`.

### 2.3 `ItemBarca`

Representa um produto e suas metas/preços. O campo booleano `sobEncomenda` identifica o item manual de uma barca com meta.

| Campo | Tipo | Obrigatório | Descrição |
|---|---|---:|---|
| `id` | `string` | Sim | Identificador único do item. |
| `barcaId` | `string` | Sim | Referência à barca. |
| `nome` | `string` | Sim | Nome comercial do produto. |
| `unidade` | `UnidadeMedida` | Sim | Unidade do produto. |
| `passoQuantidade` | `number` | Sim | Incremento de venda, como 1 g. |
| `quantidadeBasePreco` | `number` | Sim | Quantidade coberta pelo preço, como 100 ou 1000 g. |
| `quantidadeDisponivel` | `number` | Sim | Estoque total da barca, incluindo reservas. |
| `quantidadeMeta` | `number` | Sim | Quantidade na lista necessária para liberar desconto. |
| `precoNormal` | `number` | Sim | Preço unitário antes da meta. |
| `precoComDesconto` | `number` | Sim | Preço unitário após a meta. |
| `ativo` | `boolean` | Sim | Define se o item aparece para novos pedidos. |

### 2.4 `Pedido`

Representa um pedido de um cliente.

| Campo | Tipo | Obrigatório | Descrição |
|---|---|---:|---|
| `id` | `string` | Sim | Identificador único. |
| `barcaId` | `string` | Sim | Referência à barca. |
| `dataPedido` | `string` | Sim no banco | Data civil de criação em America/Sao_Paulo, no formato AAAA-MM-DD. |
| `numeroPedido` | `number` | Sim no banco | Número diário global a partir de 1. |
| `nomeCliente` | `string` | Sim | Nome informado pelo cliente. |
| `whatsappCliente` | `string` | Sim | WhatsApp informado pelo cliente. |
| `status` | `StatusPedido` | Sim | Estado do pagamento. |
| `itens` | `ItemPedido[]` | Sim | Itens pedidos. |
| `valorEntrega` | `number` | Não | Taxa da barca capturada ao criar o pedido. Ausência equivale a zero. |
| `valorPix` | `number` | Não | Estimativa incluindo entrega enquanto anotado, preservada ao sinalizar o Pix. |
| `comprovanteUrl` | `string` | Não | URL opcional do comprovante. |
| `createdAt` | `string` | Sim | Criação ISO 8601. |
| `updatedAt` | `string` | Sim | Última alteração ISO 8601. |

Relacionamentos:

- Um `Pedido` pertence a uma `Barca`.
- Um `Pedido` possui muitos `ItemPedido`.
- `ItemPedido.pedidoId` referencia `Pedido.id`.
- `ItemPedido.itemBarcaId` referencia `ItemBarca.id`.

### 2.5 `ItemPedido`

Representa uma linha do pedido e mantém o preço informado no momento da criação.

| Campo | Tipo | Obrigatório | Descrição |
|---|---|---:|---|
| `id` | `string` | Sim | Identificador único da linha. |
| `pedidoId` | `string` | Sim | Referência ao pedido. |
| `itemBarcaId` | `string` | Sim | Referência ao produto da barca. |
| `quantidade` | `number` | Sim | Quantidade solicitada. |
| `divisaoSeparacao` | `number[]` | Não | Quantidades de 2 a 20 pacotes cuja soma corresponde ao total da linha. |
| `quantidadeBasePreco` | `number` | Sim | Base capturada na criação. |
| `precoUnitarioNormal` | `number` | Sim | Preço normal capturado no pedido. |
| `precoUnitarioComDesconto` | `number` | Sim | Preço com desconto capturado no pedido. |

### 2.6 `ConfiguracaoPix`

| Campo | Tipo | Obrigatório | Descrição |
|---|---|---:|---|
| `tipoChave` | `TipoChavePix` | Sim | Tipo da chave estática. |
| `chavePix` | `string` | Sim | Chave copia e cola ou chave estática. |
| `beneficiario` | `string` | Sim | Nome do beneficiário. |
| `whatsappOrganizador` | `string` | Sim | WhatsApp usado para comprovante. |
| `qrCodeUrl` | `string` | Não | URL opcional de QR Code estático. |

### 2.7 Tipos de resultado dos cálculos

Os tipos abaixo são contratos auxiliares usados pelas funções puras em `src/utils`.

**`QuantidadesReservadas`**

- `quantidadeNaLista`: soma dos três estados ativos. Único campo público do agregado.
- `quantidadeAnotada`: soma sem Pix. Este campo e as duas contagens abaixo só existem para gestor e modo local.
- `quantidadePago`: quantidade somada de pedidos `PAGO`.
- `quantidadeAguardandoConfirmacao`: quantidade somada de pedidos `AGUARDANDO_CONFIRMACAO`.

**`ResultadoMetaProduto`**

- `quantidadeNaLista`: quantidade usada na meta.
- `quantidadeMeta`: meta do produto.
- `percentualProgresso`: percentual limitado entre 0 e 100.
- `atingiuMeta`: indica se a quantidade na lista alcançou a meta.

**`ResultadoValorPedido`**

- `valorNormal`: total usando preço normal em todas as linhas.
- `valorComDesconto`: total aplicando desconto somente nos itens com meta atingida.
- `valorEntrega`: taxa fixa do pedido, sem desconto.
- `totalNormal` e `totalComDesconto`: respectivos subtotais dos produtos acrescidos da taxa uma única vez, em centavos.
- `economia`: diferença entre `valorNormal` e `valorComDesconto`.

**`ItemConsolidadoCompras`**

- `itemBarcaId`: referência ao produto.
- `nome`: nome do produto.
- `unidade`: unidade de medida.
- `quantidade`: soma das linhas pagas, incluindo pendentes de confirmação ou toda a lista conforme filtro.
- `precoUnitario`: preço escolhido pela meta do produto.
- `valorTotal`: `(quantidade / quantidadeBasePreco) * precoUnitario`.
- `atingiuMeta`: indica se a meta foi atingida.

### 2.8 Contrato assíncrono da Etapa 1

- Em modo local, `getBarca()` inicializa o mock somente se a chave local estiver ausente.
- `saveBarca(barca)` salva configurações e catálogo, preservando os pedidos persistidos.
- `createPedido(entrada, versao?)` verifica `updatedAt` quando a versão é informada e recebe `NovoPedido` com `barcaId`, `nomeCliente`, `whatsappCliente` (strings) e `itens` (lista de `itemBarcaId` string e `quantidade` numérica positiva e finita). O serviço gera IDs e datas, captura preços de produtos ativos e inicia em `AGUARDANDO_PIX`.
- `updatePedidoStatus(id, status)` segue a RN-15. A conferência pode devolver o pedido para `AGUARDANDO_PIX`. O estado `PAGO` é final.
- `resetDadosTeste()` restaura a demonstração em desenvolvimento.
- Os totais usam arredondamento em centavos por linha. O consolidado estima custos com preços atuais do catálogo. A inclusão opcional de pendências não altera as metas.

### 2.9 Compras e separação

- `Barca.checklist.compras` é um `Record<string, number>` que associa o ID do produto à quantidade conferida. A marca só vale quando a quantidade consolidada coincide com a registrada.
- `Barca.checklist.embalados` contém IDs únicos de linhas de pedido. A sacola fica separada quando todas as linhas do pedido estão marcadas.
- `atualizarChecklist(barcaId, acao)` exige sessão ADMIN e recebe uma `AcaoChecklist` de compra, embalagem ou limpeza. A limpeza abrange os três filtros e preserva pagamentos e pedidos. As marcações não alteram a versão do catálogo usada no checkout.
- O resumo conta clientes pelo WhatsApp normalizado e mantém um cartão por pedido. A cópia inclui todos os produtos do filtro atual e o total estimado. O link de aviso abre o WhatsApp com a mensagem preenchida.

## 3. Requisitos Funcionais

### 3.1 Cliente (`/`)

- RF-C01: abrir a barca pelo link, sem login ou cadastro.
- RF-C02: exibir título, descrição, status e lista de produtos ativos.
- RF-C03: exibir preço normal, preço com desconto e quantidade meta por produto.
- RF-C04: mostrar a base pública sólida e a seleção atual listrada. O selo e o preço estimado acompanham a projeção sem expor pagamentos.
- RF-C05: ocultar contadores por pagamento na vitrine.
- RF-C06: permitir montar o pedido e alterar quantidades.
- RF-C07: calcular e exibir valor normal e valor com desconto do pedido.
- RF-C08: exigir nome e WhatsApp antes de finalizar.
- RF-C09: criar pedido em `AGUARDANDO_PIX`.
- RF-C10: exibir chave Pix estática e QR Code opcional.
- RF-C11: permitir copiar a chave Pix.
- RF-C12: permitir clicar em "Já fiz o pagamento", mudando o pedido para `AGUARDANDO_CONFIRMACAO`.
- RF-C13: permitir enviar comprovante ao WhatsApp do organizador.
- RF-C14: impedir novos pedidos quando a barca estiver `FECHADA`.

- RF-C15: revisão e Pix mostram quantidade, preço por base, subtotal, selo normal ou promocional, faltante na lista, oferta futura e resumo normal, misto ou promocional com economia.
- RF-C16: o cartão pessoal permite alterar, descartar, cancelar, copiar link e abrir Pix separadamente. `EdicaoPedido` exige itens e aceita nomeCliente e whatsappCliente opcionais. O link `/?pedido=<token>` equivale ao acesso ao pedido. Não o compartilhe. Token e ID ficam no localStorage por ambiente, projeto e barca, com leitura da sessão antiga.

### 3.2 Admin Conferência

- RF-AC01: acessar `/admin` com e-mail e senha.
- RF-AC02: listar pedidos por status.
- RF-AC03: visualizar dados do cliente, itens e valor.
- RF-AC04: conferir extrato manualmente, sem integração bancária.
- RF-AC05: confirmar Pix e mudar pedido para `PAGO`.
- RF-AC06: manter pedidos em `AGUARDANDO_CONFIRMACAO` até confirmação.
- RF-AC07: rejeitar/retornar pedido ao fluxo de Pix quando necessário.

### 3.3 Admin Compras/Separação

- RF-APS01: gerar Lista Consolidada de Compras com soma dos itens pagos.
- RF-APS02: usar apenas pedidos `PAGO` por padrão na Lista de Compras.
- RF-APS03: exibir quantidade, unidade e custo estimado por produto.
- RF-APS04: gerar Lista de Separação por Cliente com itens pagos.
- RF-APS05: agrupar os itens por cliente e permitir leitura operacional.
- RF-APS06: permitir incluir pedidos aguardando confirmação apenas por opção explícita do organizador.

### 3.4 Admin Configuração

- RF-CONF01: editar título, descrição e status da barca.
- RF-CONF02: cadastrar, editar e desativar produtos.
- RF-CONF03: configurar preço normal, preço com desconto e quantidade meta.
- RF-CONF04: configurar chave Pix estática, beneficiário e QR Code opcional.
- RF-CONF05: configurar WhatsApp do organizador.
- RF-CONF06: editar o prazo, os passos, as bases e o estoque dos produtos.
- RF-CONF07: resetar dados de teste somente em ambiente de desenvolvimento.

- RF-CONF08: cadastrar e editar em oito campos (nome, cobrança, passo, base, meta, preço normal, preço promocional e saldo livre). Unidade e quilo usam passo e base 1. Gramas usa passo 1 e base 100 por padrão. Ambos são editáveis. Preservar pacotes, caixas e parâmetros personalizados na mesma unidade. Bloquear troca de unidade com pedidos e rejeitar promoção acima do preço normal.
- RF-CONF09: exibir saldo livre descontando as reservas da RN-18. Ao salvar, somar as reservas ao saldo informado para gravar `quantidadeDisponivel`. Produtos novos não têm reservas.

## 4. Requisitos Não-Funcionais

- RNF-01 Mobile-first: layout funcional e legível a partir de 375px.
- RNF-02 Performance: renderização inicial rápida, sem chamadas externas no MVP.
- RNF-03 Sem login de cliente: `/` deve funcionar sem autenticação ou cadastro.
- RNF-04 Segurança mínima: acesso administrativo restrito à sessão ADMIN local no MVP.
- RNF-05 Arquitetura desacoplada: componentes dependem de `src/services`, nunca de `localStorage` diretamente.
- RNF-06 Persistência substituível: a camada de serviço usa Promises e poderá trocar `localStorage` por Supabase sem reescrever componentes.
- RNF-07 Tipagem: interfaces oficiais em `src/types/index.ts`.
- RNF-08 Responsividade: telas devem funcionar em celular e desktop.
- RNF-09 Sem integração bancária: o MVP usa confirmação manual.
- RNF-10 Manutenibilidade: funções de cálculo são puras e isoladas em `src/utils`.

## 5. Regras de Negócio

1. **RN-01 - Meta:** somar todos os pedidos não cancelados, incluindo o próprio pedido uma vez.
2. **RN-02 - Visibilidade:** somente o gestor vê a divisão por pagamento. O token dá acesso apenas ao próprio pedido anotado ou em conferência.
3. **RN-03 - Anotado na lista:** `AGUARDANDO_PIX` já reserva estoque. Com token válido e barca aberta o cliente pode editar e cancelar somente nesse estado.
4. **RN-04 - Barra de progresso:** a base é o total da lista menos a quantidade do pedido em edição, com mínimo zero. Somar o carrinho uma vez e limitar os percentuais a 0–100%. A prévia não reserva estoque. A meta atual determina o desconto até a sinalização ou confirmação do Pix.
5. **RN-05 - Meta atingida:** `atingiuMeta` é verdadeiro quando a quantidade na lista é maior ou igual à quantidade meta.
6. **RN-06 - Valor normal:** o valor normal do pedido soma `(quantidade / quantidadeBasePreco) * precoUnitarioNormal` de cada linha.
7. **RN-07 - Valor com desconto:** o valor com desconto usa `precoUnitarioComDesconto` somente nos itens cuja meta foi atingida pela quantidade na lista; demais itens usam preço normal.
8. **RN-08 - Preços capturados:** o pedido mantém os preços da criação ou última edição. A estimativa acompanha a meta até a sinalização do Pix ou a confirmação direta do gestor.
9. **RN-09 - Pagamento manual:** o Pix é uma chave estática/QR Code estático; o sistema nunca integra API bancária no MVP.
10. **RN-10 - Confirmação manual:** o organizador confirma no painel após conferir o pagamento, inclusive quando recebe o comprovante pelo WhatsApp.
11. **RN-11 - Barca fechada:** quando `status = FECHADA`, somente o gestor pode lançar pedidos manuais.
12. **RN-12 - Lista de Compras padrão:** somente pedidos `PAGO` entram na Lista Consolidada de Compras.
13. **RN-13 - Separação padrão:** somente pedidos `PAGO` entram na Lista de Separação por Cliente.
14. **RN-14 - Filtros:** apenas pagos por padrão, pagos com pedidos em conferência ou toda a lista ativa.
15. **RN-15 - Status de pedido:** o fluxo padrão é `AGUARDANDO_PIX` -> `AGUARDANDO_CONFIRMACAO` -> `PAGO`. O gestor também pode passar de `AGUARDANDO_PIX` diretamente para `PAGO`.
16. **RN-16 - Entrada inválida:** quantidade deve ser maior que zero e o pedido deve conter ao menos um item.
17. **RN-17 - Reset de teste:** `resetDadosTeste` restaura o mock inicial e deve ficar restrito ao ambiente de desenvolvimento.

18. **RN-18 - Estoque:** saldo = estoque total − quantidade na lista. Na edição, devolver a reserva antiga antes de validar a nova. Cancelamento libera saldo imediatamente. A sinalização do Pix não duplica a reserva.
19. **RN-19 - Peso:** usar a base da linha para ambos os preços e arredondar em centavos por linha. Mostrar 300g ou 1,2 kg. O rodapé conta produtos distintos.
20. **RN-20 - Cancelamento:** o gestor pode cancelar em qualquer estado de espera ou devolver uma conferência para aguardando Pix. Pago e cancelado são finais. A remoção de produtos com pedidos é lógica.
21. **RN-21 - Gestor:** no modo local, `/admin` exige e-mail `admin@barca.com` e senha de teste `admin123`, perfil `ADMIN`. O authService oferece login, logout e getSession assíncronos com sessionStorage. Apenas o gestor configura, confirma, devolve, cancela e reseta. A proteção local é demonstrativa. No modo Supabase o gestor precisa de uma conta Auth e autorização em `privado.gestores`.

22. **RN-22 - Entrega:** o gestor informa o valor por pedido com ponto ou vírgula. Zero significa entrega grátis ou retirada. A edição do pedido e as mudanças de meta preservam a taxa capturada na criação. A promoção só afeta produtos. O cliente vê a taxa da barca na vitrine e o detalhamento de itens, entrega e total na revisão, no cartão do pedido, no Pix e no WhatsApp.
23. **RN-23 - Conferência e separação:** a conferência prioriza o valor do Pix registrado. A lista de compras estima apenas o custo dos produtos. A separação omite valores por padrão. Com `incluirTotal`, soma os totais dos pedidos de cada pessoa e identifica a entrega já incluída, quando positiva.

24. **RN-24 - Localizador:** exibir Pedido #N e a data nas telas do cliente, Pix, conferência, separação e avisos. O contador global é atualizado atomicamente no PostgreSQL. A sequência recomeça à meia-noite em America/Sao_Paulo. Cancelar não libera números. O modo local numera o histórico do navegador. Número e data não autorizam ações. UUID e token pessoal continuam independentes.
25. **RN-25 - Edição administrativa:** a RPC `editar_pedido_admin(p_id, dados)` exige `e_gestor()`, bloqueia barca e pedido e rejeita cancelados. Preserva status, UUID, token e localizador, mesmo com a barca fechada. Editar apenas contato ou entrega mantém linhas e subtotal. Alterar itens aplica catálogo e metas atuais, desconta a reserva anterior na validação do estoque e reinicia a embalagem deste pedido. O gestor confere diferenças de Pix manualmente. O total do pedido atualizado não comprova uma nova transferência.

## 6. Roadmap das 5 Etapas

### Etapa 1 - Fundação e Mapa

- Projeto React + Vite + TypeScript + Tailwind.
- Estrutura de pastas.
- Mapa oficial.
- Tipos, mock, cálculos puros e serviço assíncrono.
- Rotas placeholders.

### Etapa 2 - Tela do Cliente + Pix

- Tela mobile-first da barca.
- Montagem de pedido, validações e progresso.
- Pix estático, copiar chave, "Já fiz o pagamento" e WhatsApp.

### Etapa 3 - Admin Conferência e Config

- Login do gestor por e-mail e senha.
- Conferência de pedidos e mudança de status.
- Configuração da barca, produtos e Pix.

### Etapa 4 - Lista de Compras e Separação

- Lista Consolidada de Compras.
- Lista de Separação por Cliente.
- Filtros e opções explícitas de inclusão.

### Etapa 5 - Supabase implementado

- `supabaseClient.ts` seleciona o modo remoto quando as duas variáveis estão preenchidas fora de testes. O modo local preserva o mock, o histórico local e o reset em desenvolvimento. Os dados locais não são importados automaticamente.
- `authService.ts` usa Supabase Auth com sessão na aba. A função `e_gestor()` verifica o UID autorizado em `privado.gestores`. RLS restringe leitura e escrita de dados privados mesmo para outras contas autenticadas.
- `storageService.ts` delega ao adaptador `supabaseStorage.ts`. `supabaseMapping.ts` converte os nomes, incluindo `quantidadeMeta` ↔ `meta_quantidade` e `precoComDesconto` ↔ `preco_desconto`.
- `barcas` contém configuração Pix em JSONB. `itens_barca`, `pedidos` e `itens_pedido` têm vínculos por UUID. `checklist_operacional` guarda compras em JSONB e IDs embalados em UUID[] por barca.
- `ler_barca` retorna o catálogo, os totais agregados e, com o token pessoal, o pedido correspondente, inclusive após pagamento. Só o gestor vê todos os pedidos e o checklist.
- `criar_pedido` captura preços e calcula o valor no servidor. `alterar_status` exige um UUID secreto distinto do ID para sinalizar o Pix. A barca deve estar aberta para criar, editar e cancelar pelo cliente. O Pix pode ser sinalizado após o fechamento. A aprovação é exclusiva do gestor.
- `salvar_barca` e `marcar_checklist` conferem a autorização e aplicam alterações de forma transacional. As operações de escrita da aplicação bloqueiam a linha da barca durante a transação.

#### Publicação

**Banco com histórico de barcas** — execute [migration_operacao_whatsapp.sql](../supabase/migration_operacao_whatsapp.sql) e depois [migration_configuracoes_sistema.sql](../supabase/migration_configuracoes_sistema.sql) e [migration_template_comprovante_cliente.sql](../supabase/migration_template_comprovante_cliente.sql), `migration_ajuste_seguranca.sql`, `migration_saldo_reuso_barca.sql`, `migration_divisao_e_gramas_livres.sql` e `migration_etiquetas_e_grupo_pagos.sql` no SQL Editor antes de publicar o frontend. A migration é incremental e pode ser reaplicada.

**Banco com localizador e edição administrativa** — antes da migration de WhatsApp, aplique [migration_encerrar_e_historico_barcas.sql](../supabase/migration_encerrar_e_historico_barcas.sql) no SQL Editor antes de publicar o frontend. Se houver várias barcas ativas, a migration mantém a mais recente por criação e UUID e arquiva as demais. As gravações da aplicação passam exclusivamente pelas RPCs. Integrações com escrita direta nas cinco tabelas pelo papel `authenticated` devem usar essas funções.

**Instalação nova** — execute `schema.sql`, `migration_lista_alterar_pedido.sql`, `migration_taxa_entrega.sql`, `migration_localizador_e_edicao_admin.sql`, `migration_encerrar_e_historico_barcas.sql`, `migration_operacao_whatsapp.sql`, `migration_configuracoes_sistema.sql`, `migration_template_comprovante_cliente.sql`, `migration_ajuste_seguranca.sql`, `migration_saldo_reuso_barca.sql`, opcionalmente `seed.sql`, `migration_divisao_e_gramas_livres.sql` e por último `migration_etiquetas_e_grupo_pagos.sql`. Em projetos existentes, execute apenas os passos pendentes. Após registrar o gestor principal, conclua a instalação com a migration de isolamento descrita ao final deste documento.

Em **Authentication → Users → Add user → Create new user**, informe o e-mail principal `magaiver@live.com` e uma senha exclusiva do gestor. Confirme o e-mail e copie o **User UID**. Em **SQL Editor**, substitua o texto entre aspas pelo UID e execute a consulta abaixo para conceder acesso administrativo.

```sql
insert into privado.gestores (id)
values ('COLE-O-UID-AQUI'::uuid)
on conflict do nothing;
```

Aplique agora a migration de isolamento conforme a seção **Ambiente principal e ambiente de teste** antes de publicar a nova versão.

4. Em **Connect**, copie a URL do projeto. Em **Settings → API Keys**, copie a chave pública `sb_publishable_...` ou a chave legada `anon`. Use apenas uma delas. Nunca exponha `service_role`, chave secreta ou senha do banco no Vite.
5. Copie `.env.example` para `.env` e preencha os dois valores. Reinicie o Vite. Na Vercel ou Netlify, configure as mesmas variáveis no projeto e faça novo deploy.

```dotenv
VITE_SUPABASE_URL=https://SEU-PROJETO.supabase.co
VITE_SUPABASE_ANON_KEY=COLE-A-CHAVE-PUBLICA
```

6. Acesse `/admin` com a conta criada. Em **Configurar Barca**, substitua os dados fictícios do Pix e do WhatsApp antes de divulgar o link. Para testar, use uma janela anônima em `/`, crie um pedido fictício e simule o envio sem transferir dinheiro. Recarregue o painel e confira o pedido. A atualização entre dispositivos ocorre por nova leitura, sem assinatura em tempo real.

## Ciclo e histórico de barcas

Um ambiente pode ter várias barcas abertas e fechadas em paralelo. O seletor do painel mantém a conferência, configuração, compras e etiquetas na barca escolhida. O histórico, as pendências e o estoque permanente abrangem o ambiente inteiro. A vitrine lista as abertas e aceita `?barca=<id>` junto com o parâmetro de ambiente. Veja [o mapa do sistema](../SYSTEM_MAP.md) para as RPCs e a ordem de atualização.

A barca normal mantém o Pix disponível. Na encomenda coletiva, a soma das quantidades dos pedidos não cancelados alimenta o progresso geral. A equipe pode liberar pagamentos antes ou depois da meta. A reserva continua com o mesmo pedido e token. Itens manuais sob encomenda ficam fora do estoque permanente e da cópia de catálogo.

O ciclo de cada barca é independente. Em `ABERTA`, a lista aceita pedidos. **Fechar barca** passa para `FECHADA`, pausa os pedidos e mantém a operação do gestor. É possível reabrir ou escolher **Encerrar e arquivar barca**. Confira os pagamentos pendentes antes de confirmar. A transição para `ENCERRADA` é definitiva.

O **Histórico** é exclusivo do gestor e preserva pedidos, localizadores, entregas, valores de Pix, compras e separação em somente leitura. Cancelamentos continuam nos detalhes e ficam fora dos totais. A lista de separação continua disponível para cópia. Sem barca ativa, `ler_barca` e `getBarca` retornam `null`, inclusive para links pessoais antigos.

Em **Nova barca**, o Pix, WhatsApp e a entrega da última rodada vêm preenchidos e podem ser alterados. Desmarque a cópia para começar sem produtos. A cópia recalcula o estoque e mantém preço, ordem e meta dos produtos ativos e gera novos IDs. Pedidos e marcações começam vazios. A nova barca começa fechada por padrão para revisão do estoque.

Na demonstração local, a chave `barca-saas-frios-v3-historico` armazena as rodadas encerradas. A chave original continua lendo dados anteriores e guarda `null` após arquivar para evitar recriar a demonstração.

## Operação pelo WhatsApp

No topo do painel, **Copiar link da loja** e **Abrir área do cliente** usam a origem atual e o ambiente do gestor, mesmo sem barca ativa. **Compartilhar barca** inclui o ID da barca selecionada na divulgação e no aviso de meta ou Pix. Confira a prévia antes de enviar. O link local serve para testes. A cobrança individual inclui itens, entrega, total atual, chave Pix e titular. O código `AAAAMMDD-N` usa o dia de São Paulo e a sequência existente. A RPC expõe `codigo_pedido` e `numero_pedido_dia` derivados desses dados. O código é apenas um identificador para atendimento.

Em **Conferência de Pix**, use **+ Novo pedido manual** com barca aberta ou fechada. Ajuste a entrega para zero na retirada e escolha Anotado ou Já pago. O gestor pode usar **Confirmar pago** diretamente em um pedido anotado após conferir o recebimento. Em `AGUARDANDO_PIX`, a meta considera toda a lista sem cancelados. O cálculo arredonda cada linha e soma uma entrega. A passagem para `AGUARDANDO_CONFIRMACAO` ou `PAGO` fixa o valor. Devolver para anotado reativa o recálculo. O histórico encerrado permanece bloqueado.

Cliente e gestor podem incluir ou limpar a observação de até 200 caracteres. Ela aparece no pedido e na separação, inclusive no texto copiado. Confira as observações antes de compartilhar a lista de separação.

Use **Atualizar** no painel ou **Atualizar lista** na loja. Ao voltar à aba com o modal fechado, o app consulta a rodada novamente e mantém o carrinho da mesma barca. O arquivo `index.html` inclui metadados Open Graph. Publique `dist` com a regra de SPA de `vercel.json` na Vercel ou de `public/_redirects` na Netlify para permitir acesso direto a `/admin`.

## Configurações do sistema

Em bancos com a migration de WhatsApp aplicada, execute [migration_configuracoes_sistema.sql](../supabase/migration_configuracoes_sistema.sql) e depois [migration_template_comprovante_cliente.sql](../supabase/migration_template_comprovante_cliente.sql). A reaplicação mantém os valores existentes. A tabela tem uma linha por gestor, RLS e acesso por RPC. A loja consulta os textos públicos e o campo opcional comprovante_cliente em ler_textos_sistema(). As RPCs ler_configuracoes_sistema e salvar_configuracoes_sistema exigem gestor. Uma versão desatualizada impede a gravação.

Em /admin, Configurações permanece disponível sem barca ativa. Salve as alterações antes de sair da aba. Os modelos de divulgação, meta e cobrança usam as variáveis indicadas em cada campo. Descrição, entrega, cópia de produtos e abertura inicial afetam apenas a criação de novas barcas. A entrega vazia herda o último valor. Conta e backup exporta os dados operacionais em JSON, sem credenciais ou tokens. Mantenha o arquivo em local privado. Na demonstração, as configurações ficam no armazenamento local do navegador.

### Comprovante do cliente

Com a migration de configurações já instalada, aplique migration_template_comprovante_cliente.sql e depois migration_ajuste_seguranca.sql. Os demais modelos e padrões de operação permanecem restritos ao gestor.

Em **Configurações → WhatsApp → Comprovante do cliente**, clique nas variáveis para inseri-las no cursor e confira a prévia com dados fictícios. Use {nome}, {pedido} (número e data), {codigo}, {barca}, {itens}, {entrega}, {total} e {observacao}. O modelo é público. Evite inserir dados privados fixos. Após editar ou restaurar o padrão, salve as configurações.

No checkout, **Enviar comprovante no WhatsApp** preenche a mensagem com os valores do Pix e remove linhas vazias. Sem modelo salvo, a loja usa o padrão. O cliente anexa o comprovante no WhatsApp. A conferência continua manual.

### Acesso pelas RPCs

Após a migration do comprovante, aplique [migration_ajuste_seguranca.sql](../supabase/migration_ajuste_seguranca.sql). A loja usa ler_barca para o catálogo. As funções do painel verificam a autorização do gestor. Integrações externas com leitura direta das tabelas pelos papéis anon ou authenticated devem migrar para as RPCs antes desse ajuste.

### Conferência do estoque entre barcas

Após o ajuste de segurança, aplique [migration_saldo_reuso_barca.sql](../supabase/migration_saldo_reuso_barca.sql) antes de publicar o frontend. A versão anterior de criar_nova_barca ignora os novos campos e copia o estoque cheio.

Em **Nova barca**, marque **Reaproveitar produtos da última barca**. A conferência usa os produtos ativos da rodada encerrada mais recente e os totais de ler_barca_encerrada. Com 40 unidades, 20 pagas, 5 anotadas e 3 canceladas, os modos de modoCopiaEstoque produzem os seguintes saldos.

| Modo | Cálculo | Saldo |
|---|---|---:|
| SALDO_PAGOS (padrão) | Desconta somente PAGO | 20 |
| SALDO_LISTA | Desconta pagos, anotados e em confirmação | 15 |
| ESTOQUE_CHEIO | Mantém o estoque original após reposição | 40 |

Cancelados ficam fora da conta. Escolha o modo antes de ajustar quantidades, pois trocar o modo recalcula os campos. Desmarcar exclui o produto da cópia. Estoque zero cria um produto pausado. A meta original é preservada mesmo acima do saldo. Revise os avisos antes de abrir a nova barca, fechada por padrão.

NovaBarcaInput aceita itensReuso com itemOrigemId, incluir e quantidadeDisponivel opcional em até três casas decimais. O adaptador converte para itens_reuso e modo_copia_estoque. A RPC calcula os saldos pela view privado.totais_lista e aplica apenas as exceções informadas. O modo local usa conferirEstoque com as mesmas regras.

### Acesso pessoal e novo pedido no mesmo aparelho

O botão **Copiar link do meu pedido** gera um link pessoal na raiz da loja com o parâmetro pedido. Guarde o link em privado. Quando o navegador bloqueia a cópia, selecione o texto no campo exibido e copie manualmente.

A loja aceita o formato anterior com #pedido. Valida o UUID e consulta a barca ativa antes de substituir o acesso anterior. Um link inválido preserva o acesso salvo. Após processar o link, a loja remove o parâmetro da URL. O endereço inicial pode constar nos registros da hospedagem. No Supabase, o acesso segue as regras de ler_barca para pedidos anotados, em conferência ou pagos. Na demonstração local, os dados e o link funcionam apenas no navegador que contém o pedido.

**Fazer novo pedido** permite copiar o link antes de limpar a referência local e o carrinho. Com a barca fechada, **Sair deste pedido neste aparelho** oferece a mesma saída. O pedido, seu status e suas reservas permanecem intactos. Use **Falar com o gestor** para solicitar ajustes.

## Venda em gramas e divisão na separação

Aplique [migration_divisao_e_gramas_livres.sql](../supabase/migration_divisao_e_gramas_livres.sql) após o reuso e os dados de exemplo, antes de publicar a loja. O passo antigo de 100 g passa a 1 g. Preço, base, meta e estoque permanecem iguais. Cada linha é arredondada uma vez para centavos, independentemente dos pacotes.

O checkout e a edição administrativa aceitam até 20 pacotes positivos em múltiplos do passo. A soma define a quantidade. Alterar a quantidade principal desfaz a divisão. ItemPedido.divisaoSeparacao é opcional e corresponde a itens_pedido.divisao_separacao (jsonb). Uma lista vazia ou unitária válida equivale a null. Omitir a divisão na edição remove a anterior.

As quatro RPCs usam privado.substituir_itens. Na edição administrativa sem troca de quantidades, apenas as linhas com embalagem alterada perdem a marcação de separação. As leituras por token e pelo gestor usam privado.pedido. A separação, os cards e {itens} mostram os pacotes. A lista consolidada soma o total de cada produto.

## Endereço, etiquetas e grupo de pagos

Aplique [migration_etiquetas_e_grupo_pagos.sql](../supabase/migration_etiquetas_e_grupo_pagos.sql) após a migration de divisão e gramas, antes de publicar o frontend. As quatro RPCs de pedido aceitam endereco opcional. Na edição, omitir preserva o endereço e enviar texto vazio limpa o campo. O gestor pode consultar o histórico. O cliente consulta o próprio pedido com token na barca ativa.

Em **Configurações → WhatsApp**, configure o link HTTP ou HTTPS do grupo. Deixe em branco para desativar. O padrão ao_informar libera o convite após **Já fiz o pagamento** (AGUARDANDO_CONFIRMACAO) e continua válido em PAGO. Em ao_confirmar, apenas PAGO libera o acesso do cliente. A RPC alterar_status mantém as transições existentes. A loja atualiza ler_barca após o aviso de pagamento. A leitura pública de textos não inclui o convite. A demonstração local armazena os dados no navegador e não oferece o isolamento de um servidor.

No painel da barca ativa, selecione **Não cancelados** ou **Somente pagos** e use **Gerar etiquetas (PDF)**. O navegador gera uma página de 100 × 150 mm por pedido com jsPDF e public/referencia.entrega.jpg. A cidade e o CEP fixos são cobertos. Inclua esses dados no endereço. Pedidos antigos sem endereço deixam o espaço em branco. O PDF contém dados pessoais e deve ser guardado em local privado.

O código BR com 14 dígitos é aleatório a cada geração. O código de barras e o QR pertencem à imagem de referência. Use as etiquetas para organização interna. Elas não comprovam postagem nem fornecem rastreamento de transportadora.

## Ambiente principal e ambiente de teste

### Ativação no Supabase

1. Aplique as migrations até `migration_etiquetas_e_grupo_pagos.sql`. Em instalações novas, execute o seed opcional na ordem indicada acima. Cadastre a conta principal e registre o UID em `privado.gestores` antes da próxima etapa.
2. Execute [migration_ambiente_teste_isolado.sql](../supabase/migration_ambiente_teste_isolado.sql) no SQL Editor como postgres. Na primeira execução, ela exige exatamente uma conta gestora com o e-mail `magaiver@live.com`. Se essa verificação falhar, a transação é revertida. Os dados anteriores, inclusive histórico, tokens, configurações e contadores diários, ficam vinculados a esse UID. Reaplicar a migration mantém as associações. Outros gestores preexistentes precisam de um ambiente próprio para entrar.
3. Crie o segundo usuário em **Authentication → Users**, com e-mail e senha próprios. Copie o UID dessa conta. No SQL Editor, substitua o marcador abaixo pelo UID de teste. O comando preserva contas já associadas a outro ambiente. Verifique se ele retorna o UID esperado e o ambiente `teste`.

```sql
insert into privado.gestores as g (id, ambiente)
values ('COLE-O-UID-DE-TESTE'::uuid, 'teste')
on conflict (id) do update set ambiente = excluded.ambiente
where g.ambiente is null or g.ambiente = excluded.ambiente
returning id, ambiente;
```

4. Execute [migration_links_loja.sql](../supabase/migration_links_loja.sql) após a migration de isolamento para definir explicitamente a loja principal como padrão das RPCs públicas. Publique o frontend atualizado. No painel principal, selecione **Abrir ambiente de teste** e entre com a segunda conta. Confira o selo **AMBIENTE DE TESTE**. O perfil novo começa com configurações padrão e sem barca. Cadastre uma barca e produtos fictícios. Use **Abrir área do cliente** ou **Copiar link da loja** para testar a compra.

| Ambiente | Painel | Loja | Link pessoal |
|---|---|---|---|
| Principal | `/admin` | `/` | `/?pedido=<token>` |
| Teste | `/admin?ambiente=teste` | `/?ambiente=teste` | `/?ambiente=teste&pedido=<token>` |

O endereço da loja de teste é público. Qualquer visitante com esse link pode consultar o catálogo e fazer um pedido nessa loja. Use dados de demonstração. Pix e links externos do WhatsApp podem levar a serviços reais.

### Isolamento

- Cada gestor tem um UID e um identificador de ambiente único. O painel usa `meu_ambiente()` e `ler_barca_admin()`. As RPCs administrativas validam a conta autenticada. Nenhuma delas aceita o titular enviado pelo navegador.
- Barcas, pedidos, checklist, configurações e contadores usam `tenant_id`. Produtos e linhas de pedido herdam o titular pelas chaves estrangeiras da barca. O histórico, o reuso de produtos, a numeração diária e a seleção das barcas disponíveis valem por gestor.
- A vitrine usa uma sessão pública. As RPCs `ler_barca`, `ler_textos_sistema`, `criar_pedido`, `editar_pedido`, `cancelar_meu_pedido` e `alterar_status` aceitam `p_ambiente` opcional. Sem parâmetro, a vitrine solicita a loja principal. O painel lê a barca pela RPC ler_barca_admin. O histórico usa ler_barca_encerrada com o titular da sessão, sem acesso público. Um ambiente inexistente não retorna o catálogo principal. A consulta do pedido e do grupo de pagos continua dependendo do token e do status.
- Em modo local, as chaves usam os prefixos `principal:` e `teste:`. Só o principal lê chaves legadas. Para a demonstração sem Supabase, use `admin@barca.com` em `/admin` ou `teste@barca.com` em `/admin?ambiente=teste`, ambos com senha `admin123`. O teste local começa com produtos fictícios e sem pedidos. O armazenamento do navegador serve para demonstração e não substitui o isolamento no banco.
