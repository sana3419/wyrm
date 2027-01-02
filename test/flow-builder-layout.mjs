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

test('Flow edges use smooth curves, arrow markers, states and branch/loop labels', () => {
  assert.match(flow, /function edgeState/)
  assert.match(flow, /function edgeKind/)
  assert.match(flow, /C \$\{x1 \+ dx\}/)
  assert.match(flow, /fx-arrow-ok/)
  assert.match(flow, /fx-arrow-run/)
  assert.match(flow, /fx-arrow-bad/)
  assert.match(flow, /kind === 'loop' \? '循环' : '分支'/)
  assert.match(css, /\.fx-edge-run \.fx-evis/)
  assert.match(css, /\.fx-edge-ok \.fx-evis/)
  assert.match(css, /\.fx-edge-loop \.fx-evis/)
})

test('Flow minimap renders nodes and viewport and supports navigation', () => {
  assert.match(flow, /function renderMinimap/)
  assert.match(flow, /fx-mini-node/)
  assert.match(flow, /fx-mini-viewport/)
  assert.match(flow, /minimap\?\.addEventListener\('pointerdown'/)
  assert.match(css, /\.fx-minimap/)
})

test('Flow properties expose input, config, output and test tabs', () => {
  assert.match(flow, /function inputHtml/)
  assert.match(flow, /function outputHtml/)
  assert.match(flow, /function testHtml/)
  assert.match(flow, /function configHtml/)
  assert.match(flow, /fc-prop-tab/)
  assert.match(css, /\.fx-proptabs/)
})

test('Flow run drawer summarizes status, duration, executions and artifacts', () => {
  assert.match(flow, /function runSummaryHtml/)
  assert.match(flow, /fx-runsummary/)
  assert.match(flow, /重跑/)
  assert.match(flow, /查看产物/)
  assert.match(css, /\.fx-runsummary/)
})
