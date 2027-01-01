// 画布人工审批队列：按 runId + nodePath 去重，保持服务端 waitingAll 顺序。
;(() => {
  class FlowApprovalQueue {
    constructor() { this.items = [] }
    key(item) { return String(item?.runId || '') + '/' + String(item?.nodePath || item?.nodeId || '') }
    replace(items, runId) {
      const map = new Map()
      for (const item of Array.isArray(items) ? items : []) {
        const normalized = item?.runId ? item : { ...item, runId }
        if (normalized?.runId && (normalized.nodePath || normalized.nodeId)) map.set(this.key(normalized), normalized)
      }
      this.items = [...map.values()]
      return this
    }
    add(item) {
      if (!item?.runId || !(item.nodePath || item.nodeId)) return this
      const key = this.key(item)
      const index = this.items.findIndex((entry) => this.key(entry) === key)
      if (index >= 0) this.items[index] = item
      else this.items.push(item)
      return this
    }
    remove(item) {
      const key = this.key(item)
      this.items = this.items.filter((entry) => this.key(entry) !== key)
      return this
    }
    get current() { return this.items[0] || null }
    get length() { return this.items.length }
  }
  window.FlowApprovalQueue = FlowApprovalQueue
})()
