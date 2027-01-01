import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  crossVerifyReceiptChecks,
  evaluateAutoDoneEligibility,
  extractObservedWorkerVerification,
  extractToolResultCallId,
  isToolResultError,
} from '../lib/state.js'

const STAGES = [
  { id: 'stg_todo', name: 'To Do', category: 'unstarted', projectId: null },
  { id: 'stg_progress', name: 'In Progress', category: 'started', projectId: null },
  { id: 'stg_waiting', name: 'Needs Me', category: 'started', projectId: null },
  { id: 'stg_review', name: 'Review', category: 'started', projectId: null },
  { id: 'stg_done', name: 'Done', category: 'completed', projectId: null },
]

const BASE_TASK = {
  id: 'TASK-169',
  uid: 'tsk_169',
  title: 'W4 verification',
  statusId: 'stg_progress',
  projectId: 'prj_general',
  evidences: [],
}

const BASE_DISPATCH = {
  taskId: 'TASK-169',
  grantTier: 'edit_verify',
  cwd: '/tmp/repo',
  baseHeadSha: '1111111111111111111111111111111111111111',
  baseDirtyFingerprint: 'fp0',
  writePaths: ['workbench/github-panel/src/client.js'],
  allowTestEdits: true,
}

const MUTATED_GIT = {
  available: true,
  branch: 'main',
  headSha: '1111111111111111111111111111111111111111',
  changedFiles: ['workbench/github-panel/src/client.js'],
  dirty: true,
  dirtyFingerprint: 'fp1',
}

const RECEIPT = {
  v: 1,
  status: 'done',
  summary: 'Built and tested.',
  mode: 'edit_uncommitted',
  changedFiles: ['workbench/github-panel/src/client.js'],
  checks: [{ cmd: 'pnpm run test:workbench', status: 'pass', detail: '324 passed' }],
  unverified: [],
  nextAction: 'none',
}

test('crossVerifyReceiptChecks accepts isError === false with exitCode == null and rejects real failures', () => {
  const nullExit = crossVerifyReceiptChecks(RECEIPT.checks, [
    { cmd: 'pnpm run test:workbench', isError: false, exitCode: null },
  ])
  assert.equal(nullExit.verified, true)
  assert.equal(nullExit.forgedChecks, false)
  assert.equal(nullExit.matchedChecks.length, 1)
  assert.equal(nullExit.hasObservedPassingCheck, true)

  const undefExit = crossVerifyReceiptChecks(RECEIPT.checks, [
    { cmd: 'pnpm run test:workbench', isError: false, exitCode: undefined },
  ])
  assert.equal(undefExit.verified, true)
  assert.equal(undefExit.forgedChecks, false)

  const errNullExit = crossVerifyReceiptChecks(RECEIPT.checks, [
    { cmd: 'pnpm run test:workbench', isError: true, exitCode: null },
  ])
  assert.equal(errNullExit.verified, false)
  assert.equal(errNullExit.forgedChecks, true)
  assert.equal(errNullExit.failedObservedChecks.length, 1)

  const nonZeroNotErr = crossVerifyReceiptChecks(RECEIPT.checks, [
    { cmd: 'pnpm run test:workbench', isError: false, exitCode: 2 },
  ])
  assert.equal(nonZeroNotErr.verified, false)
  assert.equal(nonZeroNotErr.forgedChecks, true)

  const zeroWithErr = crossVerifyReceiptChecks(RECEIPT.checks, [
    { cmd: 'pnpm run test:workbench', isError: true, exitCode: 0 },
  ])
  assert.equal(zeroWithErr.verified, false)
  assert.equal(zeroWithErr.forgedChecks, true)

  const missingResult = crossVerifyReceiptChecks(RECEIPT.checks, [
    { cmd: 'pnpm run test:workbench', isError: false, exitCode: null, hasResult: false, ok: false },
  ])
  assert.equal(missingResult.verified, false)
  assert.equal(missingResult.forgedChecks, true)
})

test('extractObservedWorkerVerification handles DSH canonical tool/result without exitCode and avoids forged_receipt_checks', () => {
  // Canonical DSH SessionEvent<'tool/result'> carries callId in data.message.source.callId,
  // isError in data.message.isError, and omits numeric exitCode when bash succeeds.
  const canonicalEvents = [
    { type: 'tool/call', data: { callId: 'e1', name: 'edit', arguments: { path: 'workbench/github-panel/src/client.js', edits: [{ oldText: 'a', newText: 'b' }] } } },
    { type: 'tool/result', data: { turn: 1, step: 1, message: { role: 'toolResult', source: { callId: 'e1', toolName: 'edit' }, isError: false, content: [{ type: 'text', text: 'edited' }] } } },
    { type: 'tool/call', data: { callId: 'b1', name: 'bash', arguments: { command: 'pnpm run test:workbench' } } },
    {
      type: 'tool/result',
      data: {
        turn: 1,
        step: 2,
        message: {
          role: 'toolResult',
          source: { callId: 'b1', toolName: 'bash' },
          isError: false,
          content: [{ type: 'text', text: 'HTTP status: 404 rejected cleanly\n324 passed' }],
        },
      },
    },
  ]

  assert.equal(extractToolResultCallId(canonicalEvents[3].data), 'b1')
  assert.equal(isToolResultError(canonicalEvents[3].data), false)

  const obs = extractObservedWorkerVerification(canonicalEvents, {
    dispatch: BASE_DISPATCH,
    gitFact: MUTATED_GIT,
    parsedReceipt: RECEIPT,
  })
  assert.equal(obs.forgedChecks, false)
  assert.equal(obs.matchedChecks.length, 1)
  assert.equal(obs.failedObservedChecks.length, 0)
  assert.equal(obs.observedCommands[0].exitCode, null)
  assert.equal(obs.observedCommands[0].isError, false)
  assert.equal(obs.observedCommands[0].ok, true)

  const decision = evaluateAutoDoneEligibility({
    dispatch: BASE_DISPATCH,
    task: BASE_TASK,
    stages: STAGES,
    workerOutcome: 'ready',
    finalReplyChars: 240,
    parsedReceipt: RECEIPT,
    gitFact: MUTATED_GIT,
    mutatingToolCallsCount: 1,
    observedVerification: obs,
  })
  assert.notEqual(decision.reason, 'forged_receipt_checks')
  assert.equal(decision.action, 'move_review')
})

test('extractObservedWorkerVerification handles flat tool/result with isError === false and exitCode === null, while rejecting message.isError === true or missing result', () => {
  const flatNullExitObs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'b1', name: 'bash', arguments: { command: 'pnpm run test:workbench' } } },
    { type: 'tool/result', data: { callId: 'b1', isError: false, exitCode: null } },
  ], { dispatch: BASE_DISPATCH, gitFact: MUTATED_GIT, parsedReceipt: RECEIPT })
  assert.equal(flatNullExitObs.forgedChecks, false)
  assert.equal(flatNullExitObs.observedCommands[0].ok, true)

  const canonicalErrObs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'b2', name: 'bash', arguments: { command: 'pnpm run test:workbench' } } },
    {
      type: 'tool/result',
      data: {
        turn: 1,
        step: 2,
        message: { role: 'toolResult', source: { callId: 'b2', toolName: 'bash' }, isError: true, content: [{ type: 'text', text: '1 failed' }] },
      },
    },
  ], { dispatch: BASE_DISPATCH, gitFact: MUTATED_GIT, parsedReceipt: RECEIPT })
  assert.equal(canonicalErrObs.forgedChecks, true)
  const errDecision = evaluateAutoDoneEligibility({
    dispatch: BASE_DISPATCH,
    task: BASE_TASK,
    stages: STAGES,
    workerOutcome: 'ready',
    finalReplyChars: 240,
    parsedReceipt: RECEIPT,
    gitFact: MUTATED_GIT,
    mutatingToolCallsCount: 1,
    observedVerification: canonicalErrObs,
  })
  assert.equal(errDecision.reason, 'forged_receipt_checks')

  const missingResultObs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'b3', name: 'bash', arguments: { command: 'pnpm run test:workbench' } } },
  ], { dispatch: BASE_DISPATCH, gitFact: MUTATED_GIT, parsedReceipt: RECEIPT })
  assert.equal(missingResultObs.forgedChecks, true)
  assert.equal(missingResultObs.observedCommands[0].hasResult, false)
  assert.equal(missingResultObs.observedCommands[0].ok, false)
})
