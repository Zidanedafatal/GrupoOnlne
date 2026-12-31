import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizarWhatsApp, interpretarAcesso } from '../src/services/clientes.ts'

test('WhatsApp conserva DDD 55 e o nono dígito, com ou sem DDI e máscara', () => {
  for (const numero of ['11999998888','5533334455','55987654321']) {
    const completo = '55' + numero
    assert.equal(normalizarWhatsApp(numero), completo)
    assert.equal(normalizarWhatsApp(completo), completo)
    assert.equal(normalizarWhatsApp('+55 (' + numero.slice(0,2) + ') ' + numero.slice(2)), completo)
  }
  assert.throws(() => normalizarWhatsApp('1234'), /DDD/)
})

test('login separa falha de serviço, credenciais, espera e sessão expirada', t => {
  const log = t.mock.method(console, 'error', () => {})
  assert.equal(interpretarAcesso('status', null), null)
  assert.throws(() => interpretarAcesso('entrar', { erro: 'credenciais_invalidas' }), /WhatsApp ou PIN/)
  assert.throws(() => interpretarAcesso('entrar', { erro: 'limite_tentativas', tentar_em: '2026-12-31T16:00:00Z' }), /Tente novamente às/)
  assert.equal(log.mock.callCount(), 0)
  assert.throws(() => interpretarAcesso('entrar', null), /Falha técnica/)
  assert.throws(() => interpretarAcesso('entrar', { status: 'aprovado' }), /Falha técnica/)
  assert.equal(log.mock.callCount(), 2)
})
