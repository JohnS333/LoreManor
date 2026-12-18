import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import path from 'node:path'
import express from 'express'

test('restart finds waiting, live and interrupted work without resubmitting prompts', async t => {
  const root = await mkdtemp(path.join(process.cwd(), 'queue-test-'))
  process.env.LOREMANOR_JOB_DIR = path.join(root, 'queue')
  const { readJob, saveJob } = await import('./src/services/jobs.ts')
  const { promptRouter, recoverJobs } = await import('./src/routes/promptQueue.ts')
  const { shortsRouter } = await import('./src/routes/shorts.ts')
  const { saveCollection } = await import('./src/services/persistence.ts')
  const listen = () => express().use(express.json()).use(promptRouter).use(shortsRouter).listen(0, '127.0.0.1')
  let app = listen()
  await new Promise(resolve => app.once('listening', resolve))
  t.after(async () => {
    app.close()
    await rm(root, { recursive: true, force: true })
  })
  const projectID = '1234abcd'
  const base = { id: crypto.randomUUID(), projectDirectory: root, projectID, action: 'generate', attempt: 2, retryAt: Date.now() + 600000 }
  saveJob(base)
  recoverJobs()
  const call = (url, options) => fetch('http://127.0.0.1:' + app.address().port + url, options).then(r => r.json())
  const post = (action, requestID = crypto.randomUUID()) => call('/shorts/' + action, { method:'POST', headers:{'Content-Type':'application/json','X-Job-ID':requestID}, body:JSON.stringify({ projectDirectory:root,projectID }) })
  assert.equal((await post('generate')).id, base.id)
  assert.equal(readJob(base.id).pid, undefined)
  saveJob({ ...base, retryAt:null, submitted:true })
  recoverJobs()
  const pending = '/prompts?' + new URLSearchParams({ projectDirectory: root })
  assert.equal((await call(pending))[0].id, base.id)
  assert.match((await call('/prompts/' + base.id)).error, /duplicate/)
  assert.deepEqual(await call(pending), [])
  await saveCollection('shortformProjects', root, [{ projectID, projectName:'Test', referencedEvents:['a'], status:'Auto', creativeDirection:'' }])
  const filepath = path.join(root,'movie.mp4')
  await writeFile(filepath,'sample')
  await saveCollection('events', root, [{ eventID:'a', sourceType:'manual', filepath, vodId:null, datetime:null, starttime:'', endtime:'', description:'', shortsViable:true, allocatedTracks:[], projectAllocations:[] }])
  const interrupted = { ...base, id:crypto.randomUUID(), action:'download', pid:2147483647, retryAt:null }
  saveJob(interrupted)
  recoverJobs()
  assert.match((await call('/prompts/' + interrupted.id)).error, /Download interrupted/)
  const requestID = crypto.randomUUID()
  const { id } = await post('download', requestID)
  assert.equal(id, requestID)
  const pid = readJob(id).pid
  app.close()
  app = listen()
  await new Promise(resolve => app.once('listening', resolve))
  recoverJobs()
  assert.equal(readJob(id).pid, pid)
  async function completed(key) {
    for (let i=0; i<300 && !readJob(key).finished; i++) await wait(100)
    assert.ok(readJob(key).finished, 'Worker did not complete')
    return call('/prompts/' + key)
  }
  assert.deepEqual((await completed(id)).ready, ['a'])
  assert.equal((await post('download', requestID)).id, id)
  assert.equal(readJob(id).pid, pid)
  await mkdir(path.join(root,'.loremanor'))
  await writeFile(path.join(root,'.loremanor/gemini-api-key'), 'test')
  const saved = { ...base, id:crypto.randomUUID(), retryAt:Date.now()-1, answer:JSON.stringify({ briefs:[], reason:'saved response' }) }
  saveJob(saved)
  recoverJobs()
  const recoveredPID = readJob(saved.id).pid
  recoverJobs()
  assert.equal(readJob(saved.id).pid, recoveredPID)
  assert.equal((await completed(saved.id)).brief, 'saved response')
  assert.match(await readFile(path.join(root,'shortformVideos',projectID,'EDITBRIEF.md'),'utf8'), /saved response/)
})
