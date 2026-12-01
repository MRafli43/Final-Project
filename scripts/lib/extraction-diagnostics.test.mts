import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractionFailure } from './extraction-diagnostics.mjs'

test('diagnostics retain stage, error name, and useful message without error internals', () => {
  const error = new TypeError('Cannot read properties of undefined')
  assert.deepEqual(extractionFailure('load-job', error), {
    stage: 'load-job',
    name: 'TypeError',
    message: error.message,
  })
  const failure = extractionFailure('save', new Error('Write failed\nparams: private description'))
  assert.equal(failure.message, 'Write failed')
  assert.ok(!JSON.stringify(failure).includes('private description'))
  assert.ok(!('stack' in failure))
})

test('diagnostics redact secrets, headers, credentials, and payloads', () => {
  const original = process.env.DIAGNOSTIC_TEST_TOKEN
  process.env.DIAGNOSTIC_TEST_TOKEN = 'fictional-sensitive-value'
  try {
    for (const message of [
      'Failure fictional-sensitive-value',
      'Failure headers: Authorization: confidential',
      'Failure https://user:password@example.com/request?key=confidential',
      'Failure payload: {"description":"confidential"}',
      'Failure {"description":"confidential"}',
      'Failure "confidential"',
    ]) {
      const diagnostic = JSON.stringify(extractionFailure('extract', new Error(message)))
      assert.ok(!diagnostic.includes('confidential'))
      assert.ok(!diagnostic.includes('fictional-sensitive-value'))
      assert.ok(!diagnostic.includes('user:password'))
    }
  } finally {
    if (original === undefined) delete process.env.DIAGNOSTIC_TEST_TOKEN
    else process.env.DIAGNOSTIC_TEST_TOKEN = original
  }
})

test('Zod diagnostics select issue paths and messages, never input payloads', () => {
  const error = Object.assign(new Error('raw model payload must not appear'), {
    name: 'ZodError',
    issues: [
      {
        path: ['requirements', 0, 'importance'],
        message: 'Invalid option',
        input: 'private payload',
      },
    ],
  })
  assert.deepEqual(extractionFailure('save', error), {
    stage: 'save',
    name: 'ZodError',
    message: 'Validation failed; see issues',
    issues: [{ path: 'requirements.0.importance', message: 'Invalid option' }],
  })
})
