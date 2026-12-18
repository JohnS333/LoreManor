import test from 'node:test'
import assert from 'node:assert/strict'
import { readGeminiText } from './src/services/eventExtraction.ts'
test('high demand queues repeated 10 minute retries and returns the original result', async t => {
  const replies = [503, 503, 503, 503, 200]
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    const status = replies.shift()
    return status === 200
      ? Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'done' }] }] })
      : Response.json({ error: { message: 'gemini-4-hydrogen is currently experiencing high demand', code: 'service_unavailable' } }, { status })
  })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 })
  const status = { attempt: 0 }
  const result = readGeminiText('prompt', 'key', () => {}, undefined, undefined, retryAt => {
    status.retryAt = retryAt
    if (retryAt) status.attempt++
  })
  for (let i = 1; i <= 4; i++) {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(status.attempt, i)
    assert.equal(status.retryAt, Date.now() + 600000)
    t.mock.timers.tick(599999)
    assert.equal(mock.mock.callCount(), i)
    t.mock.timers.tick(1)
  }
  t.mock.timers.reset()
  assert.equal(await result, 'done')
})

test('quota and generic errors do not retry', async t => {
  for (const status of [429, 503, 400]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: status === 429 ? 'Quota exhausted' : 'Service unavailable' } }, { status }))
    await assert.rejects(readGeminiText('prompt','key', () => {}), /Gemini API returned/)
    assert.equal(mock.mock.callCount(), 1)
    mock.mock.restore()
  }
})

test('frontend reports waiting, then retrying, and only polls the original job', async t => {
  const { waitForPrompt } = await import('../client/src/services/api.ts')
  const messages = []
  const pending = retryAt => Response.json({ id: 'example', attempt: 1, retryAt }, { status: 202 })
  const poll = t.mock.method(globalThis, 'fetch', async () =>
    messages.length === 1 ? pending(null) : Response.json({ done: true }))
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 })
  const result = waitForPrompt(pending(Date.now() + 600000), message => messages.push(message))
  await new Promise(resolve => setImmediate(resolve))
  assert.match(messages[0], /High demand.*Retry 1 at/)
  t.mock.timers.tick(30000)
  await new Promise(resolve => setImmediate(resolve))
  assert.match(messages[1], /Retrying/)
  t.mock.timers.tick(3000)
  assert.deepEqual(await (await result).json(), { done: true })
  assert.deepEqual(poll.mock.calls.map(call => call.arguments[0]), ['/api/prompts/example', '/api/prompts/example'])
})
