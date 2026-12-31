import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: ['--no-sandbox'],
})
try {
  fs.mkdirSync('.qa', { recursive: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  page.setDefaultTimeout(3500)
  page.on('pageerror', (err) => console.error('page error', err))
  page.on('console', (msg) => {
    if (['warning', 'error'].includes(msg.type())) console.log(msg.text().slice(0, 150))
  })
  await page.goto(process.env.WYRM_URL || 'http://127.0.0.1:4317')
  await page.waitForSelector('.diff')
  assert.match(await page.title(), /Wyrm/)
  const brandIcon = page.locator('.brand img')
  assert.equal(await brandIcon.getAttribute('src'), '/brand/wyrm.svg')
  assert.equal(await brandIcon.getAttribute('alt'), '')
  assert.equal(await page.locator('.brand .name').textContent(), 'Wyrm')
  assert.equal((await brandIcon.boundingBox()).width, 35)
  const replyIcon = page.locator('.who img').first()
  assert.equal(await replyIcon.getAttribute('src'), '/brand/wyrm.svg')
  assert.equal((await replyIcon.boundingBox()).width, 28)
  assert.equal(await page.locator('img[src*="lockup"]').count(), 0)
  assert.equal(await page.locator('.who').first().textContent(), '')
  const loaded = await page.evaluate(async () => {
    const images = [...document.querySelectorAll('img.logo')]
    await Promise.all(images.map((img) => img.decode()))
    return images.length >= 2 && images.every((img) => img.naturalWidth > 0)
  })
  assert(loaded)
  await page.screenshot({ path: '.qa/workbench.png' })
  const action = (a) =>
    page
      .locator('[data-a="' + a + '"]:visible')
      .first()
      .click()
  await page.locator('.tools>summary').click()
  assert.equal(await page.locator('.tool:visible').count(), 4)
  await action('hooks')
  await page.getByText('所有终端命令均需确认').waitFor()
  await action('close')
  await action('flows')
  await page.getByText('扫描项目文件', { exact: true }).first().waitFor()
  await page.locator('#query').fill('概览')
  await page.locator('#matches button').first().waitFor()
  await action('chat')
  await page.locator('.tools>summary').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: '.qa/mobile.png' })
  await action('left')
  await page.locator('.brand .name').waitFor({ state: 'visible' })
  assert.equal(await page.locator('.brand .name').textContent(), 'Wyrm')
  await page.locator('#shade').click({ position: { x: 380, y: 100 } })
  await action('right')
  await page.getByText('执行计划', { exact: false }).first().waitFor()
  await page.locator('#shade').click({ position: { x: 10, y: 100 } })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  // Exercise the renderer with isolated SSE fixtures, without changing the user's sessions.
  const frame = await browser.newPage()
  await frame.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.fixture = this
      }
    }
  })
  await frame.goto(page.url())
  const state = (await (await frame.request.get(new URL('/state', page.url()).href)).json()).payload
  const id = state.sessions[0].id
  state.busy = [id]
  async function display(expected, executing = [], pending = []) {
    await frame.evaluate((payload) => window.fixture.onmessage({ data: JSON.stringify({ payload }) }), {
      ...state,
      executing,
      pending,
    })
    assert.equal(await frame.locator('#activity').getAttribute('data-phase'), expected)
  }
  await display('thinking')
  assert.equal(
    await frame.locator('.eye').evaluate((el) => getComputedStyle(el).animationName),
    'dragon-breathe',
  )
  await display('executing', [id])
  assert.equal(
    await frame.locator('.glint path').evaluate((el) => getComputedStyle(el).animationName),
    'dragon-run',
  )
  const initial = await frame.locator('.glint').elementHandle()
  await display('executing', [id])
  assert(await initial.evaluate((el) => el.isConnected))
  await display('approval', [id], [{ session: id, token: 'test', name: 'bash', input: 'pwd' }])
  await frame.emulateMedia({ reducedMotion: 'reduce' })
  await display('thinking')
  assert.equal(await frame.locator('.eye').evaluate((el) => getComputedStyle(el).animationName), 'none')
  state.busy = []
  await display('idle')
  assert(await frame.locator('#activity').isHidden())
  console.log('desktop/mobile, SVGs, thought, execution, approval and reduced motion OK')
  frame.setDefaultTimeout(4000)
  const errors = []
  frame.on('pageerror', (err) => errors.push(err.message))
  const sendFrame = async (type, payload) =>
    frame.evaluate(
      ({ type, payload, id }) =>
        window.fixture.onmessage({ data: JSON.stringify({ type, sessionId: id, payload }) }),
      { type, payload, id },
    )
  const chat = state.sessions[0]
  chat.messages.push({ role: 'user', text: '请检查项目依赖。' })
  const index = chat.messages.length
  state.busy = [id]
  chat.children = [{ id: 'child', title: '检查依赖', status: 'in_progress', log: '' }]
  await sendFrame('snapshot', state)
  const baseline = await frame.locator('.diff').first().elementHandle()
  const current = frame.locator('[data-message="' + index + '"]')
  await sendFrame('message_delta', { index, delta: '第一' })
  await current.getByText('第一').waitFor()
  await sendFrame('message_delta', { index, delta: '第二' })
  await current.getByText('第一第二').waitFor()
  await sendFrame('message_delta', { index, delta: '第三' })
  await current.getByText('第一第二第三').waitFor()
  const tool = { id: 't', name: 'read', args: { path: 'a.py' }, done: false, output: '' }
  await sendFrame('tool_started', { index, tool })
  await current.locator('.tools').waitFor()
  await sendFrame('tool_finished', {
    index,
    tool: { ...tool, done: true, output: 'ok' },
    executing: false,
    added: [{ role: 'diff', file: 'a.py', lines: [['+', 'def foo():']] }],
    start: index + 1,
  })
  await frame.locator('[data-message="' + (index + 1) + '"] .diff').waitFor()
  assert.match(await frame.locator('.filetype').last().textContent(), /PY/i)
  await sendFrame('plan_updated', { plan: [{ id: 'test', title: '验证计划同步', status: 'in_progress' }] })
  await frame.locator('#inspector').getByText('验证计划同步').waitFor()
  // v0.3: the execution timeline mirrors the plan in the middle column.
  await frame.locator('#timeline .tl-item.in_progress').getByText('验证计划同步').waitFor()
  await frame.locator('#timeline [data-a=tlstep]').click()
  assert(await frame.locator('#inspector .step.flash').count())
  assert(await baseline.evaluate((el) => el.isConnected))
  await frame.locator('[data-a=log]').first().click()
  await sendFrame('subagent_delta', { id: 'child', delta: '检查中' })
  await sendFrame('subagent_delta', { id: 'child', delta: '…' })
  assert.equal(await frame.locator('[data-log]').textContent(), '检查中…')
  await frame.locator('dialog [data-a=close]').click()
  const artifact = {
    type: 'custom/asset',
    mimeType: 'application/json',
    content: { k: 123 },
    meta: { name: 'demo.json' },
  }
  chat.messages.push({ role: 'assistant', text: '项目检查结果', artifact })
  state.busy = []
  const nodes = [
    { id: 's', title: '扫描项目' },
    { id: 'a', title: '检查依赖' },
    { id: 'b', title: '统计类型' },
    { id: 'r', title: '生成报告' },
  ]
  state.workflows = [
    {
      id: 'demo',
      name: '项目质量检查',
      description: '检查依赖与文件类型，汇总成报告。',
      tags: [],
      nodes,
      edges: [
        { from: 's', to: 'a' },
        { from: 's', to: 'b' },
        { from: 'a', to: 'r' },
        { from: 'b', to: 'r' },
      ],
    },
  ]
  chat.lastRun = {
    id: 'run-fixture',
    workflowId: 'demo',
    nodes: nodes.map((node, i) => ({
      ...node,
      status: ['completed', 'completed', 'pending', 'pending'][i],
      output: '已检查 18 个依赖，未发现版本冲突。',
    })),
  }
  await sendFrame('snapshot', state)
  assert.equal(await frame.evaluate((a) => artifactBlob(a).type, artifact), 'application/json')
  const [dl] = await Promise.all([
    frame.waitForEvent('download'),
    frame.locator('.art [data-a=download]').last().click(),
  ])
  assert.equal(dl.suggestedFilename(), 'demo.json')
  assert.deepEqual(JSON.parse(fs.readFileSync(await dl.path(), 'utf8')), artifact.content)
  assert.equal(
    await frame.evaluate(
      async () =>
        await artifactBlob({
          type: 'application/octet-stream',
          content: 'QUJD',
          meta: { encoding: 'base64' },
        }).text(),
    ),
    'ABC',
  )
  await frame.locator('[data-a=flows]').first().click()
  await sendFrame('workflow_updated', {
    runId: 'run-fixture',
    status: 'in_progress',
    nodes: [{ ...nodes[2], status: 'in_progress' }],
  })
  await frame.locator('.dag-node.in_progress').waitFor()
  // v0.3: workflow timeline mirrors the DAG; clicking a dot selects the node.
  await frame.locator('#timeline .tl-item').first().waitFor()
  await frame.locator('#timeline [data-a=tlnode]').nth(1).click()
  assert.equal(await frame.locator('.dag-node[aria-pressed=true]').count(), 1)
  // v0.3: topology() must survive edges referencing missing nodes.
  assert.equal(
    await frame.evaluate(() => {
      try {
        return topology([{ id: 'x', title: '孤点' }], [{ from: 'x', to: 'ghost' }], '').includes('dag')
      } catch {
        return false
      }
    }),
    true,
  )
  // v0.3: nested subagent tree with source badges and per-child stop.
  chat.children = [
    { id: 'p1', title: '检索子题一', status: 'in_progress', log: '', runId: 'run-fixture', nodeId: 'a', usage: { total: 42 } },
    { id: 'g1', parentId: 'p1', title: '嵌套核验', status: 'completed', log: 'ok', runId: 'run-fixture', nodeId: 'a' },
  ]
  await sendFrame('snapshot', state)
  await frame.locator('[data-a=chat]').first().click()
  assert.equal(await frame.locator('.childrow').count(), 2)
  assert.equal(await frame.locator('.childrow .badge').first().textContent(), 'run-fixt·a')
  assert.match(await frame.locator('.childrow .usage').textContent(), /42 tok/)
  assert.equal(await frame.locator('.childrow [data-a=stop]').count(), 1)
  assert((await frame.locator('.childrow').nth(1).getAttribute('style')).includes('--depth:1'))
  // v0.3: open provenance renderers.
  const sourcesArtifact = {
    type: 'application/vnd.wyrm.sources+json',
    content: JSON.stringify([
      { title: '来源甲', url: 'https://example.com/a', snippet: '论据', verified: true },
      { title: '来源乙', url: 'https://example.org/b', snippet: '存疑论据', verified: false },
    ]),
    meta: { name: 'sources.json' },
  }
  chat.messages.push({ role: 'assistant', text: '研究完成', artifact: sourcesArtifact })
  await sendFrame('snapshot', state)
  assert.equal(await frame.locator('.source-card').count(), 2)
  assert.equal(await frame.locator('.source-card .ok').textContent(), '已核验')
  assert.equal(await frame.locator('.source-card.doubtful .warn').textContent(), '存疑')
  const reportArtifact = {
    type: 'application/vnd.wyrm.report+json',
    content: JSON.stringify({ markdown: '# 报告\n\n结论 [1]。', sources: [{ title: '来源甲', url: 'https://example.com/a' }] }),
    meta: { name: '研究报告.md' },
  }
  chat.messages.push({ role: 'assistant', text: '', artifact: reportArtifact })
  await sendFrame('snapshot', state)
  assert.equal(await frame.locator('.art .md h1').last().textContent(), '报告')
  // v0.3.1: combined report+sources export.
  const [md] = await Promise.all([
    frame.waitForEvent('download'),
    frame.locator('.art [data-a=exportreport]').last().click(),
  ])
  const exported = fs.readFileSync(await md.path(), 'utf8')
  assert.match(exported, /## 来源/)
  assert.match(exported, /example\.com/)
  // v0.3: first streaming delta renders Markdown, no plain-text flash.
  const mdIndex = chat.messages.length
  chat.messages.push({ role: 'assistant', text: '' })
  state.busy = [id]
  await sendFrame('snapshot', state)
  await sendFrame('message_delta', { index: mdIndex, delta: '**加粗**' })
  await frame.locator('[data-message="' + mdIndex + '"] .md.streaming strong').waitFor()
  state.busy = []
  await frame.locator('[data-a=flows]').first().click()
  await frame.locator('.dag-node').nth(1).click()
  assert.equal(await frame.locator('.dag>svg path').count(), 8)
  const boxes = await frame
    .locator('.dag-node')
    .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().toJSON()))
  assert.equal(boxes[1].y, boxes[2].y)
  assert(boxes[1].right < boxes[2].left && boxes[0].bottom < boxes[1].top && boxes[2].bottom < boxes[3].top)
  assert(await frame.locator('.dag-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await frame.locator('#inspector').screenshot({ path: '.qa/graph.png' })
  assert.deepEqual(errors, [])
  console.log('SSE patches preserve history, child logs, Python diff, artifact downloads and branched DAG OK')
  const art = await browser.newPage({ viewport: { width: 1200, height: 680 } })
  await art.goto(page.url())
  await art.evaluate(() => {
    document.body.innerHTML =
      '<div id="board" style="width:1200px;height:680px;background:#f6f6fa;padding:24px;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:370px 242px;gap:20px"><div style="border-radius:24px;background:white;display:grid;place-items:center"><img width="365" alt="wyrm" src="/brand/lockup.svg"></div><div style="border-radius:24px;background:#20212a;display:grid;place-items:center"><img width="365" alt="wyrm" src="/brand/lockup-reverse.svg"></div><div style="border-radius:24px;background:white;display:flex;align-items:center;justify-content:space-evenly;grid-column:1/3">' +
      ['wyrm', 'wyrm-mono', 'app', 'app-dark']
        .map((x) => '<img alt="wyrm" width="134" src="/brand/' + x + '.svg">')
        .join('') +
      '</div></div>'
  })
  await art.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
  await art.screenshot({ path: '.qa/brand.png' })
  for (const name of ['app', 'app-dark', 'wyrm', 'lockup', 'lockup-reverse']) {
    await art.setViewportSize({ width: 1024, height: name.startsWith('lockup') ? 330 : 1024 })
    await art.goto(new URL('/brand/' + name + '.svg', page.url()).href)
    await art.screenshot({ path: '.qa/' + name + '-1024.png', omitBackground: true })
  }
} finally {
  await browser.close()
}
