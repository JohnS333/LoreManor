// Run on Windows with node --import tsx --test server/shorts.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { shortOperation } from './src/routes/shorts.ts'
import { saveCollection } from './src/services/persistence.ts'
import { eventFilePrefix } from './src/services/downloadedClips.ts'

test('shorts prepare local media, request Hydrogen Flex and preserve prior briefs', async t => {
  const root = await mkdtemp(path.join(process.cwd(), 'short-test-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const projectID = crypto.randomUUID().slice(0, 8)
  const project = { projectID, projectName: 'Test', referencedEvents: ['b','a'], status: 'Auto', creativeDirection: 'Funny' }
  await saveCollection('shortformProjects', root, [project])
  await assert.rejects(saveCollection('shortformProjects', root, [{ ...project, projectID: '../bad' }]))
  const event = { eventID: 'a', sourceType: 'VOD', vodId: null, datetime: '2026-12-18T15:04:09.120Z', starttime: '', endtime: '',
    description: '', shortsViable: true, allocatedTracks: [], projectAllocations: [] }
  const filepath = path.join(root, 'manual.mp4')
  await saveCollection('events', root, [event, { ...event, eventID: 'b', datetime: '2026-12-18T16:00:00.000Z', sourceType: 'manual', filepath }])
  await mkdir(path.join(root, 'downloaded-clips'))
  await mkdir(path.join(root, '.loremanor'))
  await writeFile(path.join(root, '.loremanor/gemini-api-key'), 'mock')
  const cache = path.join(root, 'downloaded-clips', eventFilePrefix('a'))
  await writeFile(cache + '.mp4', 'video')
  await writeFile(cache + '.vtt', 'WEBVTT')
  const call = (action, eventID) => shortOperation(root, projectID, action, eventID)
    .catch(error => ({ error: error.message }))
  const folderPath = path.join(root, 'shortformVideos', projectID)
  const partial = path.join(folderPath, '.clip-' + crypto.randomUUID() + '-Xx1234')
  await mkdir(partial)
  const stale = path.join(partial, '2026-12-18T15-04-09.120Z-ca978112.mp4.part')
  await writeFile(stale, 'partial')
  await writeFile(path.join(partial, 'other.mp4.part'), 'unrelated')
  assert.ok((await call('download')).error)
  await assert.rejects(readFile(stale), { code: 'ENOENT' })
  assert.equal(await readFile(path.join(partial, 'other.mp4.part'), 'utf8'), 'unrelated')
  assert.match((await call('generate')).error, /Prepare every referenced video first/)
  await writeFile(filepath, 'manual')
  const { ready, folder } = await call('download')
  assert.deepEqual(ready, ['a','b'])
  const clips = ['2026-12-18T15-04-09.120Z-ca978112', '2026-12-18T16-00-00.000Z-3e23e816']
  assert.equal(path.basename(folder), projectID)
  // The fixture has cached footage but no VOD to fetch from.
  assert.ok((await call('redownload', 'a')).error)
  assert.deepEqual((await call('details')).ready, ['a', 'b'])
  await writeFile(filepath, 'updated video')
  await call('download')
  const manualClip = path.join(folder, clips[1] + '.mp4')
  assert.equal(await readFile(manualClip, 'utf8'), 'manual')
  await call('redownload', 'b')
  assert.equal(await readFile(manualClip, 'utf8'), 'updated video')
  assert.equal(await readFile(path.join(folder, clips[0] + '.vtt'), 'utf8'), 'WEBVTT')
  let count = 3
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('/upload/')) return new Response('', {headers:{'x-goog-upload-url':'mock'}})
    if (url === 'mock') return Response.json({ file: { name:'files/test', state:'ACTIVE', uri:'test' } })
    if (options.method === 'DELETE') return new Response('')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'gemini-4-hydrogen')
    assert.equal(body.generation_config.thinking_level, 'high')
    assert.equal(body.service_tier, 'flex')
    assert.ok(body.input[0].text.includes('Event group name (context only): ' + JSON.stringify(project.projectName)))
    assert.ok(body.input[0].text.endsWith('Creative direction: ' + project.creativeDirection))
    assert.match(body.input[0].text, /yt-dlp/)
    assert.match(body.input[0].text, /Creator Mic \/ VO/)
    assert.equal(body.input[2].processing.fps, 2)
    assert.equal(body.input[2].resolution, 'low')
    assert.match(body.input[1].text, /Clip 1 of 2 .*2026-12-18T15:04/)
    assert.match(body.input[1].text, /Source VOD: unavailable/)
    assert.match(body.input[3].text, /Clip 2 of 2 .*2026-12-18T16:00/)
    assert.match(body.input[3].text, /Source VOD: unavailable/)
    const files = clips.map(name => name + '.mp4')
    const briefs = Array.from({ length: count }, (_, i) => ({
      title: 'Story ' + i, files, markdown: 'Cut list ' + i,
    }))
    return Response.json({ status:'completed', steps:[{type:'model_output',content:[{type:'text',text:JSON.stringify({ briefs, reason: 'No payoff' })}]}] })
  })
  const result = await call('generate')
  assert.equal(result.current, true, result.error)
  assert.equal(result.briefCount, 3)
  assert.equal(result.brief.match(/^# Short /gm).length, 3)
  assert.equal((await call('details')).briefCount, 3)
  project.projectName = 'Lightning "experiment"'
  await saveCollection('shortformProjects', root, [project])
  assert.equal((await call('details')).current, false)
  const briefPath = path.join(folder, 'EDITBRIEF.md')
  const legacySignature = createHash('sha256').update(JSON.stringify([
    ['a', 'b'],
    ['2026-12-18T15:04:09.120Z', '2026-12-18T16:00:00.000Z'],
    project.creativeDirection,
  ])).digest('hex')
  const savedBrief = await readFile(briefPath, 'utf8')
  await writeFile(briefPath, savedBrief.replace(/^<!-- group [a-f0-9]{64}/, '<!-- group ' + legacySignature))
  const legacyDetails = await call('details')
  assert.equal(legacyDetails.current, true)
  assert.equal(legacyDetails.briefCount, 3)
  const priorDirection = project.creativeDirection
  project.creativeDirection = 'Different direction'
  await saveCollection('shortformProjects', root, [project])
  assert.equal((await call('details')).current, false)
  project.creativeDirection = priorDirection
  await saveCollection('shortformProjects', root, [project])
  assert.ok(result.brief.includes(clips[0] + '.mp4, ' + clips[1] + '.mp4'))
  count = 4
  assert.ok((await call('generate')).error)
  count = 0
  const empty = await call('generate')
  assert.equal(empty.current, true)
  assert.equal(empty.briefCount, 0)
  assert.equal(empty.brief, 'No payoff')
  assert.equal((await readdir(path.join(folder,'history'))).length, 1)
  const eventsBefore = await readFile(path.join(root, 'events.json'))
  const other = { ...project, projectID: crypto.randomUUID().slice(0, 8) }
  await saveCollection('shortformProjects', root, [project, other])
  await saveCollection('shortformProjects', root, [other])
  assert.deepEqual(JSON.parse(await readFile(path.join(root, 'shortformProjects.json'), 'utf8')), [other])
  await saveCollection('shortformProjects', root, [])
  assert.deepEqual(await readFile(path.join(root, 'events.json')), eventsBefore)
  assert.equal(await readFile(path.join(folder, clips[0] + '.mp4'), 'utf8'), 'video')
  assert.match(await readFile(path.join(folder, 'EDITBRIEF.md'), 'utf8'), /No payoff/)
})

test('shorts pass source VOD URL, title, and clip VOD offsets into Gemini brief context', async t => {
  const root = await mkdtemp(path.join(process.cwd(), 'short-vod-test-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const projectID = crypto.randomUUID().slice(0, 8)
  const vodId = 'Ss-5CLntGlc'
  const vodUrl = 'https://www.youtube.com/watch?v=' + vodId
  await saveCollection('vods', root, [{
    videoID: vodId,
    videoURL: vodUrl,
    datetime: '2025-11-02T21:00:00.000Z',
    vodTitle: 'Making a Minecraft One Piece Server LIVE',
    thumbnailURL: 'https://i.ytimg.com/vi/Ss-5CLntGlc/hqdefault.jpg',
    extractedEvents: true,
  }])
  await saveCollection('events', root, [
    {
      eventID: 'Ss-5CLntGlc_0022',
      sourceType: 'VOD',
      vodId,
      datetime: '2025-11-02T23:38:54.840Z',
      starttime: '02:38:54.840',
      endtime: '02:40:25.000',
      description: 'Crashed the server pasting a ship',
      shortsViable: true,
      allocatedTracks: [],
      projectAllocations: [],
    },
    {
      eventID: 'FallbackVod_0001',
      sourceType: 'VOD',
      vodId: 'AbCdEf12345',
      datetime: '2025-11-03T01:00:00.000Z',
      starttime: '00:10:00.000',
      endtime: '00:11:30.000',
      description: 'VOD missing from vods.json falls back to canonical YouTube URL',
      shortsViable: true,
      allocatedTracks: [],
      projectAllocations: [],
    },
  ])
  await saveCollection('shortformProjects', root, [{
    projectID,
    projectName: 'Server Crash Test',
    referencedEvents: ['Ss-5CLntGlc_0022', 'FallbackVod_0001'],
    creativeDirection: '',
    status: 'Auto',
  }])
  await mkdir(path.join(root, 'downloaded-clips'))
  await mkdir(path.join(root, '.loremanor'))
  await writeFile(path.join(root, '.loremanor/gemini-api-key'), 'mock')
  for (const id of ['Ss-5CLntGlc_0022', 'FallbackVod_0001']) {
    const cache = path.join(root, 'downloaded-clips', eventFilePrefix(id))
    await writeFile(cache + '.mp4', 'video')
    await writeFile(cache + '.vtt', 'WEBVTT')
  }
  await shortOperation(root, projectID, 'download')
  let capturedInput
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('/upload/')) return new Response('', { headers: { 'x-goog-upload-url': 'mock' } })
    if (url === 'mock') return Response.json({ file: { name: 'files/test', state: 'ACTIVE', uri: 'test' } })
    if (options.method === 'DELETE') return new Response('')
    const body = JSON.parse(options.body)
    capturedInput = body.input
    const files = [body.input[1].text.split('\n')[2], body.input[3].text.split('\n')[2]]
    return Response.json({
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify({
        briefs: [{ title: 'Combined Crash Story', files, markdown: 'Combined brief' }],
        reason: '',
      }) }] }],
    })
  })
  const result = await shortOperation(root, projectID, 'generate')
  assert.equal(result.current, true)
  assert.equal(result.briefCount, 1)
  assert.ok(capturedInput[1].text.includes('Source VOD: ' + vodUrl))
  assert.ok(capturedInput[1].text.includes('VOD title: "Making a Minecraft One Piece Server LIVE"'))
  assert.ok(capturedInput[1].text.includes('Clip VOD window: 02:38:54.840 - 02:40:25.000'))
  assert.ok(capturedInput[3].text.includes('Source VOD: https://www.youtube.com/watch?v=AbCdEf12345'))
  assert.ok(capturedInput[3].text.includes('Clip VOD window: 00:10:00.000 - 00:11:30.000'))
})
