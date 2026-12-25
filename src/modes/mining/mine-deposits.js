'use strict'

// Older checks used a single monotonically increasing revision for all
// floors. Keep that revision for existing checks until their room changes.
function depositRevision (storage, layer) {
  const last = storage?.lastDeposit
  if (!last?.layer || last.layer === layer) return last?.revision ?? 0
  return storage.depositRevisions?.[layer] ?? storage.depositRevisions?.initial ?? last.revision ?? 0
}

function recordDeposit (storage, layer, confirmedTransferred) {
  const previous = storage.lastDeposit?.revision ?? 0
  storage.depositRevisions ??= { initial: previous }
  storage.depositRevisions[layer] = previous + 1
  storage.lastDeposit = { layer, confirmedTransferred, revision: previous + 1 }
}

module.exports = { depositRevision, recordDeposit }
