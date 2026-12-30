import { validarReuso } from './reuso.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { configurado, isSupabaseConfigured } from '../src/services/supabaseClient.ts'
import { doBanco, paraBanco } from '../src/services/supabaseMapping.ts'
import { mockBarca } from '../src/data/mockData.ts'

test('modo local em testes e sem configuração completa', () => {
  assert.equal(isSupabaseConfigured, false)
  assert.equal(configurado('url','key','test'), false)
  assert.equal(configurado('url',' '), false)
  assert.equal(configurado(undefined,'key'), false)
  assert.equal(configurado('url','key','production'), true)
})

test('mapeamento bidirecional de catálogo, pedido, Pix e checklist', () => {
  const b = { ...mockBarca, checklist: { compras: { produto_a: 10 }, embalados: ['linha'] } }
  const sql = paraBanco(b)
  assert.equal(sql.itens[0].meta_quantidade, 3000)
  assert.equal(sql.itens[0].preco_desconto, 3.7)
  assert.equal(sql.pedidos[0].itens[0].preco_unitario_com_desconto, 3.7)
  assert.equal(sql.pix.chave_pix, b.pix.chavePix)
  assert.deepEqual(doBanco(sql), b)
})

test('PostgreSQL: RLS, catálogo agregado, posse, estoque, gestor, checklist', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  const gestor = '30000000-0000-4000-8000-000000000001'
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('app.uid',true),'')::uuid $$;
    insert into auth.users values ('${gestor}');
  `)
  for (const nome of ['schema','seed','seed','migration_lista_alterar_pedido','migration_lista_alterar_pedido']) await db.exec(await readFile('supabase/'+nome+'.sql','utf8'))
  await db.exec(`insert into privado.gestores values ('${gestor}'); set role anon;`)
  const rpc = async (sql, ...args) => doBanco((await db.query('select public.' + sql + ' as resposta', args)).rows[0].resposta)
  const ler = () => rpc('ler_barca()')
  const b = await ler()
  assert.equal(b.itens.length,4)
  const item = b.itens[0]
  const linhas = (q, i=item) => ({itemBarcaId:i.id,quantidade:q})
  const criar = q => rpc('criar_pedido($1)', JSON.stringify(paraBanco({
    barcaId:b.id,nomeCliente:'Teste',whatsappCliente:'5511999998888',status:'PAGO',valorPix:0,itens:[linhas(q)],
  })))
  const editar = (a,itens,token=a.token) => rpc('editar_pedido($1,$2,$3)',a.pedido.id,token,
    JSON.stringify(paraBanco({itens,nomeCliente:'Novo nome'})))
  const cancelar = (a,token=a.token) => rpc('cancelar_meu_pedido($1,$2)',a.pedido.id,token)
  const status = (a,s,token=null) => rpc('alterar_status($1,$2,$3)',a.pedido.id,s,token)
  const gestorOn = () => db.exec(`set role authenticated; set app.uid='${gestor}'`)
  const anon = () => db.exec('reset app.uid; set role anon')
  const salvar = dados => rpc('salvar_barca($1)',JSON.stringify(paraBanco(dados)))
  await assert.rejects(db.query('select * from pedidos'),/permission denied/)
  await assert.rejects(db.query('delete from barcas'),/permission denied/)
  await assert.rejects(criar(55), /Quantidade/)
  const a = await criar(2000)
  const outro = await criar(1000)
  assert.equal(a.pedido.valorPix,84)
  assert.equal(outro.pedido.valorPix,37)
  assert.equal(a.pedido.status,'AGUARDANDO_PIX')
  assert.deepEqual((await ler()).pedidos,[])
  assert.deepEqual((await ler()).reservas[item.id],{quantidadeNaLista:3000})
  assert.ok(!('totalPagos' in await ler()))
  await assert.rejects(editar(a,[linhas(100)],outro.token),/indisponível/)
  await assert.rejects(cancelar(a,outro.token),/indisponível/)
  await assert.rejects(editar(a,[]),/sem itens/)
  await assert.rejects(editar(a,[linhas(50)]),/Quantidade/)
  const editado = await editar(a,[linhas(4000),linhas(200,b.itens[1])])
  assert.equal(editado.itens.length,2)
  assert.equal(editado.nomeCliente,'Novo nome')
  assert.equal(editado.valorPix,154.4)
  await assert.rejects(editar(a,[linhas(4100)]),/Estoque/)
  await assert.rejects(criar(100),/Estoque/)
  assert.equal((await rpc('ler_barca($1)',a.token)).pedidos[0].itens.length,2)
  assert.equal((await editar(a,[linhas(3000)])).itens.length,1)
  assert.equal((await ler()).reservas[b.itens[1].id].quantidadeNaLista,0)
  await cancelar(outro)
  assert.equal((await ler()).reservas[item.id].quantidadeNaLista,3000)
  await assert.rejects(status(a,'AGUARDANDO_CONFIRMACAO',outro.token),/indisponível/)
  await assert.rejects(status(a,'PAGO',a.token),/permitida/)
  await status(a,'AGUARDANDO_CONFIRMACAO',a.token)
  await assert.rejects(editar(a,[linhas(100)]),/bloqueado/)
  await assert.rejects(cancelar(a),/bloqueado/)
  const privado = await rpc('ler_barca($1)',a.token)
  assert.equal(privado.pedidos.length,1)
  assert.equal(privado.pedidos[0].status,'AGUARDANDO_CONFIRMACAO')
  assert.deepEqual(privado.reservas[item.id],{quantidadeNaLista:3000})
  await db.exec('set role authenticated')
  assert.equal(await rpc('e_gestor()'),false)
  assert.equal((await db.query('select * from pedidos')).rows.length,0)
  await assert.rejects(salvar(b),/restrito/)
  await gestorOn()
  await status(a,'PAGO')
  await anon()
  assert.deepEqual((await rpc('ler_barca($1)',a.token)).pedidos,[])
  await assert.rejects(editar(a,[linhas(100)]),/bloqueado/)
  const c = await criar(1000)
  const d = await criar(1000)
  await status(c,'AGUARDANDO_CONFIRMACAO',c.token)
  await gestorOn()
  const admin = await ler()
  assert.equal(admin.totalPagos,1)
  assert.equal(admin.pedidos[0].tokenPix,undefined)
  assert.deepEqual(admin.reservas[item.id],{quantidadeNaLista:5000,quantidadeAnotada:1000,
    quantidadeAguardandoConfirmacao:1000,quantidadePago:3000})
  const marcar = acao => rpc('marcar_checklist($1,$2)',b.id,JSON.stringify(acao))
  await marcar({tipo:'compra',id:item.id,quantidade:5000,marcado:true,incluir:'todos'})
  await marcar({tipo:'embalar',id:d.pedido.itens[0].id,marcado:true,incluir:'todos'})
  assert.equal((await ler()).checklist.compras[item.id],5000)
  await marcar({tipo:'limpar'})
  assert.equal((await ler()).checklist,undefined)
  const baixo = structuredClone(admin)
  baixo.itens[0].quantidadeDisponivel=4900
  await assert.rejects(salvar(baixo),/Estoque/)
  assert.equal((await salvar({...admin,status:'FECHADA'})).status,'FECHADA')
  await assert.rejects(salvar(admin), /alterada/)
  await anon()
  await assert.rejects(criar(100),/fechada/)
  await assert.rejects(editar(d,[linhas(100)]),/fechada/)
  await assert.rejects(cancelar(d),/fechada/)

  // Atualização sobre um banco já populado e com pedidos de vários status.
  await db.exec('reset role')
  const migration = await readFile('supabase/migration_taxa_entrega.sql','utf8')
  await db.exec(migration)
  await db.exec(migration)
  await gestorOn()
  const antiga = await ler()
  assert.equal(antiga.valorEntrega,0)
  assert.ok(antiga.pedidos.every(p => p.valorEntrega === 0))
  await assert.rejects(salvar({...antiga, valorEntrega:-0.001}), /entrega/)
  await assert.rejects(salvar({...antiga, valorEntrega:'NaN'}), /entrega/)
  const aberta = await salvar({...antiga, status:'ABERTA', valorEntrega:7.995})
  assert.equal(aberta.valorEntrega,8)
  const legado = {...aberta}
  delete legado.valorEntrega
  assert.equal((await salvar(legado)).valorEntrega,8)
  await anon()
  await cancelar(d)
  const novo = await criar(200)
  assert.equal(novo.pedido.valorEntrega,8)
  assert.equal(novo.pedido.valorPix,15.4)
  const cliente = await rpc('ler_barca($1)', novo.token)
  assert.equal(cliente.valorEntrega,8)
  assert.equal(cliente.pedidos[0].valorEntrega,8)
  assert.deepEqual(cliente.reservas[item.id],{quantidadeNaLista:4200})
  assert.ok(!('totalPagos' in cliente))
  await gestorOn()
  const gratis = await salvar({...await ler(), valorEntrega:0})
  assert.equal(gratis.valorEntrega,0)
  assert.equal(gratis.pedidos.find(p => p.id === novo.pedido.id).valorPix,15.4)
  await anon()
  const alterado = await editar(novo,[linhas(300),linhas(100,b.itens[1])])
  assert.equal(alterado.valorEntrega,8)
  assert.equal(alterado.valorPix,22.3)
  const semFrete = await criar(100)
  assert.equal(semFrete.pedido.valorEntrega,0)
  assert.equal(semFrete.pedido.valorPix,3.7)
  await status(novo,'AGUARDANDO_CONFIRMACAO',novo.token)
  assert.equal((await rpc('ler_barca($1)',novo.token)).pedidos[0].valorPix,22.3)

  await db.exec('reset role')
  const localizador = await readFile('supabase/migration_localizador_e_edicao_admin.sql','utf8')
  await db.exec(localizador)
  const numeros = async () => (await db.query('select id,numero_pedido,data_pedido::text from public.pedidos order by created_at,id')).rows
  const antigos = await numeros()
  await db.exec(localizador)
  assert.deepEqual(await numeros(),antigos)
  for (const dia of new Set(antigos.map(p => p.data_pedido))) {
    const grupo = antigos.filter(p => p.data_pedido === dia)
    assert.deepEqual(grupo.map(p => p.numero_pedido),grupo.map((_,i) => i+1))
  }
  await anon()
  const recente = await criar(100)
  assert.ok(recente.pedido.numeroPedido > 1)
  const adminEditar = (id, itens, taxa=5) => rpc('editar_pedido_admin($1,$2)',id,JSON.stringify(paraBanco({
    nomeCliente:'Cliente corrigido', whatsappCliente:'5511988887777', valorEntrega:taxa, itens,
  })))
  await assert.rejects(adminEditar(a.pedido.id,[linhas(100)]),/permission denied/)
  await assert.rejects(db.query('select * from privado.contadores_pedidos_dia'),/permission denied/)
  await db.exec('set role authenticated')
  await assert.rejects(adminEditar(a.pedido.id,[linhas(100)]),/restrito/)
  await gestorOn()
  const fechada = await salvar({...await ler(),status:'FECHADA'})
  await assert.rejects(adminEditar(outro.pedido.id,[linhas(100)]),/cancelado/)
  await assert.rejects(adminEditar(a.pedido.id,[linhas(5000)]),/Estoque/)
  await assert.rejects(adminEditar(a.pedido.id,[linhas(150)]),/Quantidade/)
  await assert.rejects(adminEditar(a.pedido.id,[]),/sem itens/)
  await assert.rejects(adminEditar(a.pedido.id,[linhas(100)],-1),/entrega/)
  for (const [ref,estado] of [[a,'PAGO'],[novo,'AGUARDANDO_CONFIRMACAO'],[recente,'AGUARDANDO_PIX']]) {
    const antes = fechada.pedidos.find(p => p.id===ref.pedido.id)
    const edit = await adminEditar(ref.pedido.id,[linhas(200,b.itens[1])])
    assert.equal(edit.status,estado)
    assert.equal(edit.id,antes.id)
    assert.equal(edit.numeroPedido,antes.numeroPedido)
    assert.equal(edit.dataPedido,antes.dataPedido)
    assert.equal(edit.valorPix,11.4)
    assert.equal(edit.nomeCliente,'Cliente corrigido')
    assert.equal(edit.whatsappCliente,'5511988887777')
    assert.equal(edit.tokenPix,undefined)
  }
  await anon()
  const pessoal = await rpc('ler_barca($1)',recente.token)
  assert.deepEqual(pessoal.pedidos.map(p=>p.id),[recente.pedido.id])
  assert.deepEqual(pessoal.reservas[b.itens[1].id],{quantidadeNaLista:600})
  await assert.rejects(editar(recente,[linhas(100)]),/fechada/)
  await db.exec('reset role')
  const outra = (await db.query("insert into public.barcas(titulo,pix) select 'Outra',pix from public.barcas limit 1 returning id")).rows[0].id
  const inserir = async (barca, data) => (await db.query(
    "insert into public.pedidos(barca_id,nome_cliente,whatsapp_cliente,valor_pix,created_at) values ($1,'Teste','5511999998888',0,$2) returning numero_pedido,data_pedido::text",
    [barca,data])).rows[0]
  assert.deepEqual(await inserir(b.id,'2024-05-02T02:59:58Z'),{numero_pedido:1,data_pedido:'2024-05-01'})
  assert.equal((await inserir(outra,'2024-05-02T02:59:59Z')).numero_pedido,2)
  assert.deepEqual(await inserir(outra,'2024-05-02T03:00:00Z'),{numero_pedido:1,data_pedido:'2024-05-02'})
  await assert.rejects(db.query('update public.pedidos set numero_pedido=999'),/permanentes/)

  await db.query('update public.itens_barca set ativo=false where id=$1',[b.itens.at(-1).id])
  await db.query(`insert into public.checklist_operacional(barca_id,compras) values ($1,$2)
    on conflict (barca_id) do update set compras=excluded.compras`,[b.id,JSON.stringify({[item.id]:200})])
  const migracao = await readFile('supabase/migration_encerrar_e_historico_barcas.sql','utf8')
  await db.exec(migracao)
  await db.exec(migracao)
  const historico = () => rpc('listar_barcas_encerradas()')
  const detalhe = () => rpc('ler_barca_encerrada($1)',b.id)
  const encerrar = id => rpc('encerrar_barca($1)',id)
  const criarRodada = status => rpc('criar_nova_barca($1)',JSON.stringify(paraBanco({
    titulo:'Rodada nova',pix:b.pix,valorEntrega:7,status,copiarItensDeBarcaId:b.id,
  })))
  await anon()
  for (const papel of ['anon','authenticated']) {
    await db.exec('set role '+papel)
    for (const consultar of [historico,detalhe,()=>encerrar(outra),()=>criarRodada()]) {
      await assert.rejects(consultar(),/permission denied|restrito/)
    }
  }
  await gestorOn()
  assert.equal((await ler()).id,outra)
  const arquivo = await detalhe()
  assert.equal(arquivo.status,'ENCERRADA')
  assert.equal(arquivo.checklist.compras[item.id],200)
  assert.ok(arquivo.itens.some(i=>!i.ativo))
  assert.equal(arquivo.pedidos.find(p=>p.id===a.pedido.id).numeroPedido,a.pedido.numeroPedido ?? fechada.pedidos.find(p=>p.id===a.pedido.id).numeroPedido)
  const [res] = await historico()
  assert.equal(res.totalPedidos,arquivo.pedidos.filter(p=>p.status!=='CANCELADO').length)
  assert.equal(res.valorTotalPago,11.4)
  assert.equal(res.valorTotalLista,arquivo.pedidos.filter(p=>p.status!=='CANCELADO')
    .reduce((total,p)=>total+Math.round(p.valorPix*100),0)/100)
  assert.equal(paraBanco(res).encerrada_em,arquivo.encerradaEm)
  assert.equal(res.totalAguardando,arquivo.pedidos.filter(p=>p.status==='AGUARDANDO_CONFIRMACAO').length)
  await assert.rejects(salvar(fechada),/encerrada/)
  await assert.rejects(status(a,'PAGO'),/encerrada/)
  await assert.rejects(marcar({tipo:'limpar'}),/encerrada/)
  await assert.rejects(adminEditar(a.pedido.id,[linhas(100)]),/encerrada/)
  await assert.rejects(criarRodada(),/Encerre/)
  await encerrar(outra)
  assert.equal(await ler(),null)
  await anon()
  assert.equal(await rpc('ler_barca($1)',recente.token),null)
  assert.equal((await db.query('select * from public.itens_barca')).rows.length,0)
  await gestorOn()
  const rodada = await criarRodada('ABERTA')
  assert.equal((await ler()).id,rodada.id)
  assert.equal(rodada.valorEntrega,7)
  assert.deepEqual(rodada.pedidos,[])
  assert.equal(rodada.checklist,undefined)
  assert.deepEqual(rodada.itens.map(i=>i.nome),arquivo.itens.filter(i=>i.ativo).map(i=>i.nome))
  assert.ok(rodada.itens.every(i=>i.barcaId===rodada.id && !arquivo.itens.some(j=>j.id===i.id)))
  await assert.rejects(criarRodada(),/Encerre/)
  await assert.rejects(encerrar(rodada.id),/Feche/)
  await assert.rejects(salvar({...rodada,status:'ENCERRADA'}),/encerrar_barca/)
  await salvar({...rodada,status:'FECHADA'})
  await encerrar(rodada.id)
  assert.equal((await historico())[0].id,rodada.id)
  assert.deepEqual(await detalhe(),arquivo)
  const revisao = await criarRodada()
  assert.equal(revisao.status,'FECHADA')
  await encerrar(revisao.id)
  const vazia = await rpc('criar_nova_barca($1)', JSON.stringify(paraBanco({titulo:'Do zero',pix:b.pix})))
  assert.deepEqual(vazia.itens,[])
  assert.equal(vazia.valorEntrega,0)

  await db.exec('reset role; reset app.uid')
  const operacao = await readFile('supabase/migration_operacao_whatsapp.sql','utf8')
  await db.exec(operacao)
  await db.exec(operacao)
  await gestorOn()
  await encerrar(vazia.id)
  const novaLista = await criarRodada('ABERTA')
  const produto = novaLista.itens[0]
  Object.assign(produto,{quantidadeMeta:300,quantidadeDisponivel:500,passoQuantidade:100,
    quantidadeBasePreco:100,precoNormal:5,precoComDesconto:4})
  await salvar(novaLista)
  const dados = {barcaId:novaLista.id,nomeCliente:'Cris',whatsappCliente:'5511998888888',
    observacao:'  Fatiar fino ',itens:[linhas(100,produto)]}
  const manual = (extra={}) => rpc('criar_pedido_admin($1)',JSON.stringify(paraBanco({...dados,...extra})))
  await anon()
  const clientePix = await rpc('criar_pedido($1)',JSON.stringify(paraBanco(dados)))
  assert.equal(clientePix.pedido.valorPix,12)
  assert.equal(clientePix.pedido.observacao,'Fatiar fino')
  const editarNota = extra => rpc('editar_pedido($1,$2,$3)',clientePix.pedido.id,clientePix.token,
    JSON.stringify(paraBanco({itens:dados.itens,...extra})))
  assert.equal((await editarNota({})).observacao,'Fatiar fino')
  assert.equal((await editarNota({observacao:'  Separar  '})).observacao,'Separar')
  for (const papel of ['anon','authenticated']) {
    await db.exec('set role '+papel)
    await assert.rejects(manual(),/permission denied|restrito/)
    await assert.rejects(status(clientePix,'PAGO',clientePix.token),/permitida/)
  }
  await gestorOn()
  const anotado = await manual({observacao:'x'.repeat(210)})
  assert.equal(anotado.numeroPedido,clientePix.pedido.numeroPedido+1)
  assert.equal(anotado.numeroPedidoDia,anotado.numeroPedido)
  assert.equal(anotado.observacao.length,200)
  assert.equal(anotado.tokenPix,undefined)
  assert.equal(anotado.valorPix,12)
  const corrigirNota = extra => rpc('editar_pedido_admin($1,$2)',anotado.id,
    JSON.stringify(paraBanco({itens:dados.itens,...extra})))
  assert.equal((await corrigirNota({})).observacao.length,200)
  assert.equal((await corrigirNota({observacao:''})).observacao,'')
  await salvar({...await ler(),status:'FECHADA'})
  const pago = await manual({statusInicial:'PAGO',valorEntrega:0})
  assert.equal(pago.valorPix,4)
  assert.equal(pago.status,'PAGO')
  assert.equal(pago.numeroPedido,anotado.numeroPedido+1)
  await assert.rejects(manual({itens:[linhas(300,produto)]}),/Estoque/)
  await assert.rejects(manual({itens:[linhas(50,produto)]}),/Quantidade/)
  await assert.rejects(manual({statusInicial:'CANCELADO'}),/Status/)
  assert.equal((await status({pedido:anotado},'PAGO')).valorPix,11)
  await anon()
  assert.deepEqual((await ler()).pedidos,[])
  for (const papel of ['anon','authenticated']) {
    await db.exec('set role '+papel)
    const vitrine = await ler()
    assert.deepEqual(vitrine.pedidos, [])
    assert.doesNotMatch(JSON.stringify(vitrine), /nomeCliente|whatsappCliente|observacao|tokenPix|totalPagos|quantidadePago|AGUARDANDO_CONFIRMACAO|PAGO/)
    const pessoal = await rpc('ler_barca($1)',clientePix.token)
    assert.deepEqual(pessoal.pedidos.map(p => p.id),[clientePix.pedido.id])
    assert.ok(!JSON.stringify(pessoal).includes(clientePix.token))
    assert.equal(pessoal.pedidos[0].tokenPix,undefined)
  }
  await anon()
  assert.equal((await status(clientePix,'AGUARDANDO_CONFIRMACAO',clientePix.token)).valorPix,11)
  await gestorOn()
  const congelada = await ler()
  congelada.itens[0].quantidadeMeta=500
  assert.equal((await salvar(congelada)).pedidos.find(p=>p.id===anotado.id).valorPix,11)
  assert.equal((await status(clientePix,'PAGO')).valorPix,11)
  await encerrar(novaLista.id)
  await assert.rejects(manual(),/encerrada/)

  await db.exec('reset role')
  const migrationConfig = await readFile('supabase/migration_configuracoes_sistema.sql','utf8')
  await db.exec(migrationConfig)
  await gestorOn()
  const config = await rpc('ler_configuracoes_sistema()')
  const gravar = c => rpc('salvar_configuracoes_sistema($1)',JSON.stringify(paraBanco(c)))
  config.textos.semBarca = 'Em breve'
  config.templatesWhatsapp.meta = 'Interno'
  config.padroesOperacao.entrega = '8,50'
  const salvo = await gravar(config)
  await assert.rejects(gravar(config), /alteradas/)
  await assert.rejects(gravar({...salvo,textos:{marca:42}}), /campos/)
  await db.exec('reset role')
  await db.exec(migrationConfig)
  await anon()
  assert.deepEqual(await rpc('ler_textos_sistema()'),config.textos)
  await assert.rejects(db.query('select * from configuracoes_sistema'),/permission denied/)
  await assert.rejects(rpc('ler_configuracoes_sistema()'),/permission denied/)
  await db.exec('set role authenticated')
  await assert.rejects(gravar(salvo),/restrito/)
  await assert.rejects(rpc('ler_configuracoes_sistema()'),/restrito/)
  await gestorOn()
  assert.deepEqual(await rpc('ler_configuracoes_sistema()'),salvo)

  await db.exec('reset role')
  const comprovante = await readFile('supabase/migration_template_comprovante_cliente.sql','utf8')
  await db.exec(comprovante)
  await gestorOn()
  const modelos = { ...salvo.templatesWhatsapp, divulgacao: 'Privado', cobranca: 'Pix privado' }
  await assert.rejects(gravar({...salvo,templatesWhatsapp:{...modelos,comprovanteCliente:42}}), /campos/)
  const configComprovante = await gravar({...salvo,templatesWhatsapp:{...modelos,comprovanteCliente:'Pix de {nome}'}})
  await db.exec('reset role')
  await db.exec(comprovante)
  await anon()
  assert.deepEqual(await rpc('ler_textos_sistema()'), {...config.textos,comprovanteCliente:'Pix de {nome}'})
  await assert.rejects(gravar(configComprovante), /permission denied/)
  await assert.rejects(rpc('ler_configuracoes_sistema()'), /permission denied/)
  await gestorOn()
  assert.deepEqual(await rpc('ler_configuracoes_sistema()'),configComprovante)
  assert.deepEqual((await gravar({...configComprovante,templatesWhatsapp:modelos})).templatesWhatsapp,configComprovante.templatesWhatsapp)

  const antesAjuste = await rpc('ler_configuracoes_sistema()')
  await db.exec('reset role')
  const ajuste = await readFile('supabase/migration_ajuste_seguranca.sql','utf8')
  await db.exec(ajuste)
  await db.exec(ajuste)
  const tabelas = await db.query(`
    select n.nspname, c.relname, c.relrowsecurity, c.relkind,
      has_table_privilege('anon',c.oid,'SELECT, INSERT, UPDATE, DELETE') as anon,
      has_table_privilege('authenticated',c.oid,'SELECT, INSERT, UPDATE, DELETE') as autenticado
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','privado') and c.relkind in ('r','v')`)
  assert.equal(tabelas.rows.length,11)
  for (const r of tabelas.rows) {
    assert.equal(r.anon || r.autenticado, false, r.relname)
    if (r.relkind === 'r') assert.ok(r.relrowsecurity, r.relname)
  }
  const funcoes = await db.query(`
    select p.proname, p.proconfig, has_function_privilege('anon',p.oid,'execute') as anon,
      has_function_privilege('authenticated',p.oid,'execute') as autenticado
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','privado') and p.prosecdef`)
  for (const f of funcoes.rows) assert.ok(f.proconfig?.includes('search_path=""'), f.proname)
  for (const nome of ['salvar_barca','encerrar_barca','criar_nova_barca','listar_barcas_encerradas',
    'ler_barca_encerrada','editar_pedido_admin','criar_pedido_admin','marcar_checklist',
    'ler_configuracoes_sistema','salvar_configuracoes_sistema']) {
    const f = funcoes.rows.find(r => r.proname === nome)
    assert.equal(f?.anon,false,nome)
    assert.equal(f?.autenticado,true,nome)
  }
  await gestorOn()
  assert.ok((await historico()).length)
  assert.deepEqual(await rpc('ler_configuracoes_sistema()'),antesAjuste)
  await anon()
  assert.equal((await rpc('ler_textos_sistema()')).comprovanteCliente,'Pix de {nome}')

  await db.exec('reset role')
  const reuso = await readFile('supabase/migration_saldo_reuso_barca.sql','utf8')
  await db.exec(reuso)
  await db.exec(reuso)
  await anon()
  await assert.rejects(criarRodada(),/permission denied/)
  await db.exec('set role authenticated')
  await assert.rejects(criarRodada(),/restrito/)
  await gestorOn()
  await validarReuso({
    criar:entrada=>rpc('criar_nova_barca($1)',JSON.stringify(paraBanco(entrada))),
    salvar, manual, cancelar:pedido=>status({pedido},'CANCELADO'), encerrar,
    publico:async () => { await anon(); const loja = await ler(); await gestorOn(); return loja },
    pix:b.pix, modelo:produto,
  })
})

test('gramas livres e pacotes nas RPCs atuais', async t => {
  const { resumirCarrinho } = await import('../src/utils/barcaCalculations.ts')
  const db = new PGlite()
  t.after(() => db.close())
  const gestor = '30000000-0000-4000-8000-000000000001'
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('app.uid',true),'')::uuid $$;
    insert into auth.users values ('${gestor}');
  `)
  const aplicar = async nome => db.exec(await readFile('supabase/'+nome+'.sql','utf8'))
  for (const nome of ['schema','seed','migration_lista_alterar_pedido','migration_taxa_entrega',
    'migration_localizador_e_edicao_admin','migration_encerrar_e_historico_barcas','migration_operacao_whatsapp',
    'migration_configuracoes_sistema','migration_template_comprovante_cliente','migration_ajuste_seguranca',
    'migration_saldo_reuso_barca']) await aplicar(nome)
  const produto = async () => (await db.query('select * from itens_barca order by ordem limit 1')).rows[0]
  const antes = await produto()
  assert.equal(Number(antes.passo_quantidade),100)
  await aplicar('migration_divisao_e_gramas_livres')
  await aplicar('migration_divisao_e_gramas_livres')
  await aplicar('migration_etiquetas_e_grupo_pagos')
  await aplicar('migration_etiquetas_e_grupo_pagos')
  assert.deepEqual(await produto(),{...antes,passo_quantidade:'1.000'})
  await db.exec("update itens_barca set passo_quantidade=50 where ordem=2")
  await db.exec(`insert into privado.gestores values ('${gestor}'); set role anon;`)
  const rpc = async (sql, ...args) => doBanco((await db.query('select public.' + sql + ' as resposta', args)).rows[0].resposta)
  const ler = () => rpc('ler_barca()')
  const b = await ler()
  assert.equal(b.itens.length,4)
  const item = b.itens[0]
  const linhas = (q, i=item) => ({itemBarcaId:i.id,quantidade:q})
  const dados = itens => JSON.stringify(paraBanco({barcaId:b.id,nomeCliente:'Ana',whatsappCliente:'5511999998888',itens}))
  const criar = itens => rpc('criar_pedido($1)',dados(itens))
  const linha = (q,d,i) => ({...linhas(q,i),divisaoSeparacao:d})
  let reservado = 0
  for (const q of [1,237]) {
    const {pedido} = await criar([linhas(q)])
    assert.equal(pedido.valorPix,resumirCarrinho(b,{[item.id]:q}).totalComDesconto)
    reservado += q
    assert.equal((await ler()).reservas[item.id].quantidadeNaLista,reservado)
  }
  for (const d of [[3,5],[0,9],[-1,10],['3',6],{},Array(21).fill(1)]) {
    await assert.rejects(criar([linha(9,d)]),/pacote/i)
  }
  await assert.rejects(criar([linha(100,[25,75],b.itens[1])]),/múltiplo/)
  const itens = [linha(9,[3,3,3],b.itens[3]),linha(350,[150,200])]
  const a = await criar(itens)
  assert.deepEqual((await ler()).pedidos,[])
  const conferir = p => {
    for (const i of itens) assert.deepEqual(p.itens.find(l => l.itemBarcaId===i.itemBarcaId).divisaoSeparacao,i.divisaoSeparacao)
  }
  conferir((await rpc('ler_barca($1)',a.token)).pedidos[0])
  for (const d of [[9],[]]) {
    const p = await rpc('editar_pedido($1,$2,$3)',a.pedido.id,a.token,dados([linha(9,d)]))
    assert.equal(p.itens[0].divisaoSeparacao,undefined)
  }
  await db.exec("set role authenticated; set app.uid='"+gestor+"'")
  const admin = await rpc('criar_pedido_admin($1)',dados(itens))
  conferir(admin)
  const editar = items => rpc('editar_pedido_admin($1,$2)',admin.id,dados(items))
  await assert.rejects(editar([itens[0],linha(350,[10,20])]),/soma/)
  const sem = await editar(itens.map(({itemBarcaId,quantidade})=>({itemBarcaId,quantidade})))
  assert.ok(sem.itens.every(l => !l.divisaoSeparacao))
  conferir(await editar(itens))
  await t.test('endereço e link por token, conforme status e modo', async () => {
    const anon = () => db.exec('reset app.uid; set role anon')
    const painel = () => db.exec("set role authenticated; set app.uid='"+gestor+"'")
    const link = 'https://chat.whatsapp.com/teste'
    const config = await rpc('ler_configuracoes_sistema()')
    assert.equal(config.modoLiberacaoGrupoPagos,'ao_informar')
    const salvar = c => rpc('salvar_configuracoes_sistema($1)',JSON.stringify(paraBanco(c)))
    await assert.rejects(salvar({...config,linkGrupoPagos:'javascript:alert(1)'}),/URL/)
    const salvo = await salvar({...config,linkGrupoPagos:link})
    const entrada = endereco => JSON.stringify({...JSON.parse(dados([linhas(2)])),endereco})
    const manual = await rpc('criar_pedido_admin($1)',entrada(' Rua A '))
    assert.equal(manual.endereco,'Rua A')
    assert.equal((await rpc('editar_pedido_admin($1,$2)',manual.id,entrada(' Rua B '))).endereco,'Rua B')
    await anon()
    const {pedido,token} = await rpc('criar_pedido($1)',entrada(' Rua C '))
    assert.equal(pedido.endereco,'Rua C')
    const meu = () => rpc('ler_barca($1)',token)
    await rpc('editar_pedido($1,$2,$3)',pedido.id,token,entrada(' Rua D '))
    assert.equal((await meu()).pedidos[0].endereco,'Rua D')
    assert.equal((await meu()).linkGrupoPagos,undefined)
    await rpc('alterar_status($1,$2,$3)',pedido.id,'AGUARDANDO_CONFIRMACAO',token)
    assert.equal((await meu()).linkGrupoPagos,link)
    assert.equal((await ler()).linkGrupoPagos,undefined)
    assert.deepEqual((await ler()).pedidos,[])
    assert.equal((await rpc('ler_barca($1)',a.token)).linkGrupoPagos,undefined)
    assert.equal((await rpc('ler_textos_sistema()')).linkGrupoPagos,undefined)
    await painel()
    await salvar({...salvo,modoLiberacaoGrupoPagos:'ao_confirmar'})
    await anon()
    assert.equal((await meu()).linkGrupoPagos,undefined)
    await painel()
    await rpc('alterar_status($1,$2)',pedido.id,'PAGO')
    await anon()
    assert.equal((await meu()).linkGrupoPagos,link)
    assert.equal((await meu()).pedidoTokenId,pedido.id)
    await painel()
  })
  await rpc('salvar_barca($1)',JSON.stringify(paraBanco({...await ler(),status:'FECHADA'})))
  await rpc('encerrar_barca($1)',b.id)
  const arquivo = await rpc('ler_barca_encerrada($1)',b.id)
  conferir(arquivo.pedidos.find(p => p.id===admin.id))
  assert.ok(arquivo.pedidos.some(p => p.endereco==='Rua D'))
})
