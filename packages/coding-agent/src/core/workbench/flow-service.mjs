// Flow 工作台服务：组合 能力注册/Flow引擎/资源/任务/媒体，供 UI 与 Agent 共用。
import { createCapabilityRegistry } from '../flow/capability.mjs'
import { runFlow, validateFlow } from '../flow/flow-engine.mjs'
import * as resources from '../flow/resources.mjs'
import * as tasks from '../flow/tasks.mjs'
import * as media from '../flow/media.mjs'
import fs from 'node:fs'
import path from 'node:path'

export function createFlowService({ home, registry, environments, backend, store, humanInput }) {
  const capability = createCapabilityRegistry({ home, registry, environments })
  const presets = media.presetStore(home)
  const flowDir = path.join(home, 'flows')
  fs.mkdirSync(flowDir, { recursive: true })
  const loadFlow = (id) => { try { return JSON.parse(fs.readFileSync(path.join(flowDir, id, 'workflow.json'), 'utf8')) } catch { return null } }
  const saveFlow = (wf) => {
    const errs = validateFlow(wf)
    if (errs.length) { const e = Error('校验失败'); e.errors = errs; throw e }
    fs.mkdirSync(path.join(flowDir, wf.id), { recursive: true })
    fs.writeFileSync(path.join(flowDir, wf.id, 'workflow.json'), JSON.stringify(wf, null, 2))
    return wf
  }
  const runDir = (runId) => path.join(home, 'flow-runs', runId)
  async function run(wf, params, { runId, environmentId, cwd, owner, signal, resumeValues } = {}) {
    const provider = await environments.getProvider(environmentId || 'local')
    const rid = runId || 'fr-' + Date.now().toString(36)
    fs.mkdirSync(runDir(rid), { recursive: true })
    const persist = (key, out) => { try { fs.writeFileSync(path.join(runDir(rid), 'state.json'), JSON.stringify({ ...(readState(rid)), [key]: out })) } catch {} }
    const ctx = {
      runId: rid, cwd: cwd || provider.info.home, environmentId: environmentId || 'local', provider, signal,
      capability, media: {
        generateImage: (p, c) => media.generateImage(home, p.config || presetConfig(p.preset) || { mode: 'mock' }, p, { ...c, runId: rid }),
        submitVideo: (p, c) => media.submitVideo(home, p.config || presetConfig(p.preset) || { mode: 'mock' }, p, { ...c, runId: rid, owner }),
        synthesizeSpeech: (p, c) => media.synthesizeSpeech(home, p.config || { mode: 'mock' }, p, { ...c, runId: rid }),
        transcribeAudio: (p, c) => media.transcribeAudio(home, p.config || { mode: 'mock' }, p, { ...c, runId: rid }),
      },
      callModel: async (p, inputs, c) => {
        // 复用对话模型能力（backend），不改变主对话模型。
        return { text: p.prompt || '', mock: true }
      },
      humanInput: humanInput || (async () => ({ approved: true })),
      persist, resumeValues, loadFlow,
      budget: { maxIterations: 1000, maxExecutions: 5000 },
    }
    const result = await runFlow(wf, params, ctx)
    fs.writeFileSync(path.join(runDir(rid), 'result.json'), JSON.stringify(result.outputs ?? null))
    return { runId: rid, ...result }
  }
  const readState = (rid) => { try { return JSON.parse(fs.readFileSync(path.join(runDir(rid), 'state.json'), 'utf8')) } catch { return {} } }
  const presetConfig = (id) => presets.list().find((p) => p.id === id)?.config
  return {
    capability, resources, tasks, media, presets,
    validate: (wf) => validateFlow(wf),
    saveFlow, loadFlow,
    listFlows: () => fs.readdirSync(flowDir).map((id) => loadFlow(id)).filter(Boolean),
    run,
    resume: (wf, params, opts) => run(wf, params, { ...opts, resumeValues: new Map(Object.entries(readState(opts.runId))) }),
    debugNode: async (wf, nodeId, params, opts) => {
      const node = (wf.nodes || []).find((n) => n.id === nodeId)
      if (!node) throw Error('节点不存在')
      const single = { nodes: [node], edges: [] }
      return run(single, params, opts)
    },
    readState,
  }
}