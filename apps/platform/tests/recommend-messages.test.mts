import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyRecommendationsMessage } from '../src/lib/recommend-messages.ts'

test('the empty recommendation state uses the exact product copy', () => {
  assert.equal(
    emptyRecommendationsMessage,
    'Belum ada lowongan yang cukup relevan dengan profil dan level pilihanmu di database saat ini.',
  )
})

test('the empty recommendation state never asks for another CV or a target role', () => {
  assert.doesNotMatch(emptyRecommendationsMessage, /unggah|upload|cv|posisi|target/i)
})
