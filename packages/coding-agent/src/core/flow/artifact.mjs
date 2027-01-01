// 将节点输出保存为 Host 资源库中的可追溯产物。
import { putResource } from './resources.mjs'

export function putArtifact(home, params = {}, ctx = {}) {
  const value = params.value
  const data = Buffer.isBuffer(value)
    ? value
    : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value ?? '', null, 2), 'utf8')
  return putResource(home, {
    data,
    name: params.name || 'artifact.txt',
    mimeType: params.mimeType || 'text/plain',
    kind: params.kind || 'artifact',
    environmentId: ctx.environmentId || null,
    sourceNode: ctx.nodeId || params.sourceNode || null,
    runId: ctx.runId || null,
    originalPath: params.originalPath || null,
  })
}
