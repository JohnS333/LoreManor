import test from 'node:test'
import assert from 'node:assert/strict'
import { readGeminiText, retryDelayMs } from './src/services/eventExtraction.ts'

test('jitter spreads retries without exceeding the 16 minute cap', t => {
  let sample = 0
  t.mock.method(Math, 'random', () => sample)
  assert.equal(retryDelayMs(1), 60000)
  assert.equal(retryDelayMs(10000), 960000)
  sample = 0.5
  assert.equal(retryDelayMs(1), 57000)
  assert.equal(retryDelayMs(10000), 912000)
})

test('high demand backs off exponentially and continues retrying at the cap', async t => {
  const minutes = [1, 2, 4, 8, 16, 16, 16]
  const replies = [...minutes.map(() => 503), 200]
  const mock = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(JSON.parse(options.body).service_tier, 'flex')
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
  for (let i = 1; i <= minutes.length; i++) {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(status.attempt, i)
    const delay = status.retryAt - Date.now()
    const ceiling = minutes[i - 1] * 60000
    assert.ok(delay >= ceiling * 0.9 && delay <= ceiling)
    t.mock.timers.tick(delay - 1)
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

test('lost acknowledgement and interrupted responses reconnect without a second POST', async t => {
  const { startJob } = await import('./../client/src/services/api.ts')
  const messages = []
  const replies = [
    new Response('', { status: 202 }),
    new Response('{"id":', { status: 202 }),
    new Response('<html>proxy error</html>', { status: 502 }),
    new Response('', { status: 200 }),
    Response.json({ brief: 'finished' }),
  ]
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => replies.shift())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const job = startJob('/api/shorts/generate', { projectID: 'example' }, message => messages.push(message))
  for (let i = 0; i < 4; i++) {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(messages[i], 'Reconnecting…')
    t.mock.timers.tick(5000)
  }
  assert.deepEqual(await (await job).json(), { brief: 'finished' })
  const [first, ...polls] = fetchMock.mock.calls
  assert.equal(first.arguments[1].method, 'POST')
  const key = first.arguments[1].headers['X-Job-ID']
  assert.ok(key)
  assert.equal(polls.length, 4)
  for (const poll of polls) {
    assert.equal(poll.arguments[0], '/api/prompts/' + key)
    assert.equal(poll.arguments[1].method, undefined)
  }
})
