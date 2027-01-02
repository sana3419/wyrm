import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const flow = read('public/flow-ui.js')
const css = read('public/style.css')
const index = read('public/index.html')

test('Flow node cards share status, tags, summary, metrics and actions', () => {
  assert.match(flow, /function typeTagOf/)
  assert.match(flow, /function modelTagOf/)
  assert.match(flow, /function metricsOf/)
  assert.match(flow, /fx-node-status/)
  assert.match(flow, /fx-tag-model/)
  assert.match(flow, /fx-nsum/)
  assert.match(flow, /fc-node-open/)
  assert.match(flow, /fc-node-run/)
  assert.match(flow, /fc-node-resume/)
  assert.match(flow, /text: '已通过'/)
})

test('Flow node actions map to properties, debug and recovery', () => {
  assert.match(flow, /case 'fc-node-open': sel = v; renderProps\(true\)/)
  assert.match(flow, /case 'fc-node-run': sel = v; openRunPanel\(v\)/)
  assert.match(flow, /case 'fc-node-resume': openRecovery\(\)/)
})

test('Flow module keeps its existing host entry and uses scoped dark theme', () => {
  assert.match(flow, /window\.openFlowCanvas = openFlowCanvas/)
  assert.match(flow, /dlg\.className = 'flowx'/)
  assert.match(index, /id="modal"/)
  assert.match(css, /\.flowx \{[\s\S]*?--bg: #111318/)
  assert.match(css, /\.fx-node \{[\s\S]*?width: 240px; height: 132px/)
  assert.match(css, /\.fx-nodeact/)
})
