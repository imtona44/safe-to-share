import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scan, scanPicture } from './scan.ts'

const found = (text: string) => scan(text).map((f) => `${f.label}: ${text.slice(f.start, f.end)}`)

test('finds card numbers', () => {
  // Published test numbers, not real cards.
  for (const card of ['4111 1111 1111 1111', '4242-4242-4242-4242', '5555555555554444', '3782 822463 10005', '6011111111111117', '3530111333300000', '2223003122003222']) {
    assert.deepEqual(found(`Pay with ${card}, thanks`), [`Card number: ${card}`])
    assert.deepEqual(found(`{"card":"${card}"}`), [`Card number: ${card}`])
  }
})

test('finds phone numbers in common formats', () => {
  for (const phone of [
    '+639171234567', '+63 917 123 4567', '+1 (415) 555-2671', '+44 20 7946 0958', '+49-30-901820',
    '(415) 555-2671', '415-555-2671', '415.555.2671', '555 123 4567',
    '09171234567', '0917 123 4567', '0917-123-4567', '(02) 8123 4567', '020 7946 0958',
  ]) {
    assert.deepEqual(found(`Call ${phone}.`), [`Phone number: ${phone}`])
  }
})

test('finds plain numbers when they are labeled as a phone', () => {
  assert.deepEqual(found('phone: 5551234'), ['Phone number: 5551234'])
  assert.deepEqual(found('"phoneNumber": "4155552671"'), ['Phone number: 4155552671'])
  assert.deepEqual(found('customer_mobile = 9171234567'), ['Phone number: 9171234567'])
})

test('ignores other numbers', () => {
  for (const text of [
    '4111 1111 1111 1112', // fails the card checksum
    'id 1234567890123456',
    'x = 0.4111111111111111',
    'order-4111111111111111-a',
    'time 1766400000000',
    '2026-12-22 18:45:10',
    '192.168.100.200',
    'version 415.555.26710',
    '123e4567-e89b-12d3-a456-426614174000',
    '00000000 0000 0000 0000',
    '0012 3456 7890 1234 5678',
    '100 200 3000',
    'hotel: 12345678',
    'offset +0800',
    'phone: 12',
    'n = t[2]+16777216',
    'printed as +3.140000',
    'the form +000000120',
    'phoneUpdated: 2026-12-22',
    '555-555-5555',
  ]) {
    assert.deepEqual(found(text), [], text)
  }
})

test('in pictures, finds cards with misread digits', () => {
  for (const card of ['4242 4242 A242 A242', '4111 1111 1111 111', '4111 11111111 1112', '4532 O151 1283 0366']) {
    assert.deepEqual(scanPicture(`Card: ${card}\n`).map((f) => f.label), ['Card number'], card)
  }
  for (const text of ['Order 1234567890123456', 'ASIA ASIA ASIA ASIA', '2026 2027 2028']) assert.deepEqual(scanPicture(text), [], text)
})

test('finds passwords and PINs in everyday writing', () => {
  for (const [text, value] of [
    ['The wifi password is dolphin2024', 'dolphin2024'],
    ['the new password is: "Sea-lion"!', null],
    ['Your password is now blue!fish, ok?', 'blue!fish'],
    ['My PIN: 8842', '8842'],
    ['Alarm code for the office is 5512.', '5512'],
    ['Door pin code is 40921.', '40921'],
    ['your new passcode: marlin-31.', 'marlin-31.'],
  ] as const) {
    assert.deepEqual(found(text), value ? [`Secret setting: ${value}`] : [], text)
  }
  for (const text of ['A password is required.', 'the password is 8 characters long', 'Your password is too short!', 'pinned: 2024', 'spin: 1234', 'pass is not 1', 'The access code changed in 2024 pages. Zip code 90210']) {
    assert.deepEqual(found(text), [], text)
  }
})
