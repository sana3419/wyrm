// Central registry for UI action identifiers emitted by buttons, menus and dynamic DOM.
;(() => {
  const actions = new Map()
  function register(id, meta = {}) {
    if (typeof id !== 'string' || !id) return
    const previous = actions.get(id)
    actions.set(id, { ...(previous || {}), ...meta, id, lastSeenAt: Date.now() })
  }
  function scan(root = document) {
    for (const element of root.querySelectorAll?.('[data-a]') || []) register(element.dataset.a, { source: 'dom' })
    return list()
  }
  const list = () => [...actions.values()].map(({ lastSeenAt, ...entry }) => entry)
  const has = (id) => actions.has(id)
  window.UIActionRegistry = { register, scan, list, has }
  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => scan(), { once: true })
    document.addEventListener('click', (event) => {
      const target = event.target.closest?.('[data-a]')
      if (target) register(target.dataset.a, { source: 'event' })
    }, true)
  }
})()
