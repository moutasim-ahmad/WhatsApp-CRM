import { describe, expect, it } from 'vitest'
import { isOperatorEmail, operatorEmails } from './operator'
import { parseNewClient } from './clients'

describe('operator emails', () => {
  it('parses a comma list, case-insensitively, ignoring junk', () => {
    expect([...operatorEmails(' A@x.com , ,nope, b@y.io ')]).toEqual(['a@x.com', 'b@y.io'])
  })
  it('matches only listed emails', () => {
    expect(isOperatorEmail('A@X.com', 'a@x.com')).toBe(true)
    expect(isOperatorEmail('a@x.com.evil', 'a@x.com')).toBe(false)
    expect(isOperatorEmail(null, 'a@x.com')).toBe(false)
  })
  it('nobody is an operator when the variable is unset', () => {
    expect(isOperatorEmail('a@x.com', undefined)).toBe(false)
    expect(isOperatorEmail('a@x.com', '')).toBe(false)
  })
})

describe('parseNewClient', () => {
  it('normalises the email and defaults the owner name', () => {
    expect(parseNewClient({ name: ' Acme ', owner_email: ' Owner@Acme.COM ' })).toEqual({
      ok: true,
      value: { name: 'Acme', ownerEmail: 'owner@acme.com', ownerName: 'owner' },
    })
  })
  it('rejects a missing name or a bad email', () => {
    expect(parseNewClient({ name: '', owner_email: 'a@b.co' }).ok).toBe(false)
    expect(parseNewClient({ name: 'A', owner_email: 'not-an-email' }).ok).toBe(false)
    expect(parseNewClient(null).ok).toBe(false)
  })
})
