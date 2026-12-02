'use strict'
const { main } = require('./host/host')
const { formatLogLine } = require('./common/log-format')
// Failures before the host acquires its process lock must not create a second
// writer for bot.log. Authentication prompts also remain terminal/IPC-only.
main().catch(error => {
  const cancelled = error?.code === 'CANCELLED'
  console.error(formatLogLine(cancelled ? '起動を取り消しました。' : 'Botを起動できませんでした。', { level: cancelled ? 'INFO' : 'ERROR', category: 'system', error }))
  process.exitCode = cancelled ? 0 : 1
})
