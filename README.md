# Barca de mercado e atacado

Etapa 5 · Catálogo, compras por peso, Pix manual e painel do gestor com PostgreSQL, RLS e Supabase Auth. Consulte o [mapa do projeto](docs/PROJECT_MAP.md).

## Executar

Com Node.js 24 e npm, rode `npm ci` e `npm run dev`. Use localhost ou HTTPS. A loja fica em `/` e o painel em `/admin`.

## Localizador diário e edição pelo gestor

**Banco com histórico de barcas** — execute apenas [migration_operacao_whatsapp.sql](supabase/migration_operacao_whatsapp.sql) no SQL Editor antes de publicar o frontend. A migration é incremental e pode ser reaplicada.

**Banco com localizador e edição administrativa** — antes da migration de WhatsApp, aplique [migration_encerrar_e_historico_barcas.sql](supabase/migration_encerrar_e_historico_barcas.sql) no SQL Editor antes de publicar o frontend. Se houver várias barcas ativas, a migration mantém a mais recente por criação e UUID e arquiva as demais. As gravações da aplicação passam exclusivamente pelas RPCs. Integrações com escrita direta nas cinco tabelas pelo papel `authenticated` devem usar essas funções.

**Instalação nova** — execute `schema.sql`, `migration_lista_alterar_pedido.sql`, `migration_taxa_entrega.sql`, `migration_localizador_e_edicao_admin.sql`, `migration_encerrar_e_historico_barcas.sql`, `migration_operacao_whatsapp.sql` e, se desejar, `seed.sql`, nessa ordem. Em projetos existentes, execute apenas os passos pendentes.

Em Conferência de Pix, busque por número, nome ou data. O número diário é compartilhado entre barcas. Use a data para diferenciar pedidos de dias distintos. O gestor pode editar pedidos não cancelados inclusive em barca fechada até o arquivamento. Se o Pix já foi enviado, confira o valor anterior e acerte a diferença manualmente.

O link pessoal permite editar ou cancelar enquanto a barca estiver aberta e o Pix não tiver sido sinalizado. Guarde-o em privado. O total público reúne todas as anotações ativas. A conferência por status fica no painel.

## Configurar um novo projeto Supabase

1. Crie um projeto gratuito no [Supabase](https://supabase.com/dashboard). Use um projeto novo.
2. Em **SQL Editor → New query**, cole todo o arquivo `supabase/schema.sql` e clique em **Run** uma vez. Execute em seguida as cinco migrations na ordem indicada acima. Em outra consulta, execute `supabase/seed.sql` para testar com os quatro produtos. Sem o seed, crie a primeira barca no painel do gestor.
3. Em **Authentication → Users → Add user → Create new user**, informe o e-mail e uma senha exclusiva do gestor. Confirme o e-mail e copie o **User UID**. Em **SQL Editor**, substitua o texto entre aspas pelo UID e execute a consulta abaixo para conceder acesso administrativo.

```sql
insert into privado.gestores (id)
values ('COLE-O-UID-AQUI'::uuid)
on conflict do nothing;
```

4. Em **Connect**, copie a URL do projeto. Em **Settings → API Keys**, copie a chave pública `sb_publishable_...` ou a chave legada `anon`. Use apenas uma delas. Nunca exponha `service_role`, chave secreta ou senha do banco no Vite.
5. Copie `.env.example` para `.env` e preencha os dois valores. Reinicie o Vite. Na Vercel ou Netlify, configure as mesmas variáveis no projeto e faça novo deploy.

```dotenv
VITE_SUPABASE_URL=https://SEU-PROJETO.supabase.co
VITE_SUPABASE_ANON_KEY=COLE-A-CHAVE-PUBLICA
```

6. Acesse `/admin` com a conta criada. Em **Configurar Barca**, substitua os dados fictícios do Pix e do WhatsApp antes de divulgar o link. Para testar, use uma janela anônima em `/`, crie um pedido fictício e simule o envio sem transferir dinheiro. Recarregue o painel e confira o pedido. A atualização entre dispositivos ocorre por nova leitura, sem assinatura em tempo real.

O cadastro de clientes é desnecessário. Desative cadastros públicos de usuários no Auth se usar apenas contas criadas pelo gestor. Para revogar o acesso de um gestor, exclua seu UID de `privado.gestores`. Consulte a documentação sobre [chaves públicas](https://supabase.com/docs/guides/api/api-keys) e [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Modos e publicação

- Com as duas variáveis, a aplicação usa Supabase. Falhas de rede ou autorização não redirecionam gravações para o navegador.
- Sem uma das variáveis, a aplicação usa a demonstração local com `admin@barca.com` e `admin123`. Não publique esse modo para uso real. Dados anteriores em localStorage não são enviados automaticamente.
- O acesso pessoal é salvo no navegador por barca. A anotação já reserva estoque. Em modo local, links funcionam apenas onde os dados estão armazenados.
- Na hospedagem, use `npm run build`, publique `dist` e redirecione as rotas da SPA para `index.html`, inclusive acesso direto a `/admin`.
- Valide com `npm run lint`, `npx tsc --noEmit`, `npm test` e `npm run build`. Os testes usam armazenamento isolado e PostgreSQL em memória via PGlite, com papéis e identidade simulados. Não acessam o projeto remoto.

## Ciclo e histórico de barcas

Há no máximo uma barca ativa. Em `ABERTA`, a lista aceita pedidos. **Fechar barca** passa para `FECHADA`, pausa os pedidos e mantém a operação do gestor. É possível reabrir ou escolher **Encerrar e arquivar barca**. Confira os pagamentos pendentes antes de confirmar. A transição para `ENCERRADA` é definitiva.

O **Histórico** é exclusivo do gestor e preserva pedidos, localizadores, entregas, valores de Pix, compras e separação em somente leitura. Cancelamentos continuam nos detalhes e ficam fora dos totais. A lista de separação continua disponível para cópia. Sem barca ativa, `ler_barca` e `getBarca` retornam `null`, inclusive para links pessoais antigos.

Em **Nova barca**, o Pix, WhatsApp e a entrega da última rodada vêm preenchidos e podem ser alterados. Desmarque a cópia para começar sem produtos. A cópia mantém preço, estoque, ordem e meta dos produtos ativos e gera novos IDs. Pedidos e marcações começam vazios. A nova barca começa fechada por padrão para revisão do estoque.

Na demonstração local, a chave `barca-saas-frios-v3-historico` armazena as rodadas encerradas. A chave original continua lendo dados anteriores e guarda `null` após arquivar para evitar recriar a demonstração.

## Operação pelo WhatsApp

No topo do painel, **Compartilhar barca** gera o link público da raiz do site, a divulgação e o aviso de meta ou Pix. Confira a prévia antes de enviar. O link local serve para testes. A cobrança individual inclui itens, entrega, total atual, chave Pix e titular. O código `AAAAMMDD-N` usa o dia de São Paulo e a sequência existente. A RPC expõe `codigo_pedido` e `numero_pedido_dia` derivados desses dados. O código é apenas um identificador para atendimento.

Em **Conferência de Pix**, use **+ Novo pedido manual** com barca aberta ou fechada. Ajuste a entrega para zero na retirada e escolha Anotado ou Já pago. O gestor pode usar **Confirmar pago** diretamente em um pedido anotado após conferir o recebimento. Em `AGUARDANDO_PIX`, a meta considera toda a lista sem cancelados. O cálculo arredonda cada linha e soma uma entrega. A passagem para `AGUARDANDO_CONFIRMACAO` ou `PAGO` fixa o valor. Devolver para anotado reativa o recálculo. O histórico encerrado permanece bloqueado.

Cliente e gestor podem incluir ou limpar a observação de até 200 caracteres. Ela aparece no pedido e na separação, inclusive no texto copiado. Confira as observações antes de compartilhar a lista de separação.

Use **Atualizar** no painel ou **Atualizar lista** na loja. Ao voltar à aba com o modal fechado, o app consulta a rodada novamente e mantém o carrinho da mesma barca. O arquivo `index.html` inclui metadados Open Graph. Publique `dist` com a regra de SPA de `vercel.json` na Vercel ou de `public/_redirects` na Netlify para permitir acesso direto a `/admin`.
