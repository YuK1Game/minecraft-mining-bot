'use strict'

const { createLiveLog } = require('./live-log')
const { formatLogLine } = require('../common/log-format')

// Created by main, never by importing the host.
function createBotLog ({ file, now = Date.now, output = console.log } = {}) {
  const liveLog = createLiveLog({ file })
  function log (message, options = {}) {
    const line = formatLogLine(message, { ...options, now: now() })
    liveLog.write(line)
    // A terminal that has gone away must not prevent durable logging or game
    // safety processing. The file sink keeps its own bounded failure counters.
    try { output(line) } catch {}
    return line
  }
  for (const level of ['debug', 'info', 'warn', 'error']) log[level] = (message, options = {}) => log(message, { ...options, level })
  return { log, liveLog }
}

module.exports = { createBotLog }
