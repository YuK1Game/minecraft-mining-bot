'use strict'

const { createLogPanel } = require('../../dashboard/logs')

function panel (options = {}) {
  const element = (tag = 'div') => {
    let own = ''
    const listeners = new Map()
    return {
      tag, className: '', children: [], hidden: false, title: '', parent: null,
      get textContent () { return own + this.children.map(child => child.textContent).join('') },
      set textContent (value) { own = String(value); this.children = [] },
      set innerHTML (value) { throw new Error('The log view must render text, never HTML') },
      append (...nodes) { for (const node of nodes) insert(this, node, false) },
      prepend (...nodes) { for (const node of nodes.slice().reverse()) insert(this, node, true) },
      remove () { if (this.parent) { const index = this.parent.children.indexOf(this); if (index >= 0) this.parent.children.splice(index, 1) } this.parent = null },
      addEventListener (name, fn) { listeners.set(name, fn) },
      removeEventListener (name, fn) { if (listeners.get(name) === fn) listeners.delete(name) },
      emit (name) { listeners.get(name)?.({ target: this }) }
    }
  }
  function insert (parent, node, first) {
    if (node.tag === 'fragment') {
      const children = node.children.slice()
      for (const child of first ? children.reverse() : children) insert(parent, child, first)
      return
    }
    node.remove(); node.parent = parent
    if (first) parent.children.unshift(node)
    else parent.children.push(node)
  }
  const ids = Object.fromEntries(['log-view', 'log-category', 'log-level', 'log-search', 'log-count', 'follow-log', 'log-status', 'log-dot', 'log-placeholder'].map(id => [id, element()]))
  Object.assign(ids['log-view'], { scrollTop: 0, scrollHeight: 0 })
  ids['follow-log'].checked = true
  ids['log-category'].value = ids['log-level'].value = 'all'
  ids['log-search'].value = ''
  const timers = new Set(), createdTags = []
  const document = { getElementById: id => ids[id], createElement: tag => { createdTags.push(tag); return element(tag) }, createDocumentFragment: () => element('fragment') }
  const view = createLogPanel({ document, setTimer: fn => { timers.add(fn); return fn }, clearTimer: fn => timers.delete(fn), ...options })
  const rows = () => ids['log-view'].children.slice().reverse().map(row => ({
    time: row.children[0].textContent, level: row.children[1].textContent, kind: row.children[2].textContent,
    shown: row.children[3].children[0].textContent,
    repeat: row.children[3].children[1].hidden ? null : row.children[3].children[1].textContent,
    title: row.title, hidden: row.hidden, cls: row.className
  }))
  const push = (...values) => { view.push(...values); view.flush(); return rows() }
  return { view, ids, rows, push, timers, document, createdTags }
}

module.exports = { panel }
