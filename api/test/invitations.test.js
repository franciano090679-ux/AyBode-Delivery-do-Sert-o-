import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCellInvitationInput } from '../invitations.js';

test('normalizes a valid cell invitation', () => {
  assert.deepEqual(normalizeCellInvitationInput({
    email: '  RESPONSAVEL@EXEMPLO.COM ',
    fullName: '  Maria da Silva ',
    phone: '(89) 99999-0000',
    city: '  Tamboril do Piauí ',
    state: ' pi '
  }), {
    email: 'responsavel@exemplo.com',
    fullName: 'Maria da Silva',
    phone: '(89) 99999-0000',
    city: 'Tamboril do Piauí',
    state: 'PI'
  });
});

test('defaults the state to PI when omitted', () => {
  assert.equal(normalizeCellInvitationInput({
    email: 'maria@example.com', fullName: 'Maria Silva',
    phone: '89999990000', city: 'Tamboril'
  }).state, 'PI');
});

test('rejects invalid email, short phone, missing name, and invalid UF', () => {
  const base = { email: 'maria@example.com', fullName: 'Maria Silva', phone: '89999990000', city: 'Tamboril', state: 'PI' };
  for (const patch of [
    { email: 'not-an-email' },
    { phone: '123' },
    { fullName: 'Ma' },
    { state: 'Piauí' }
  ]) assert.equal(normalizeCellInvitationInput({ ...base, ...patch }), null);
});

test('rejects oversized fields', () => {
  const base = { email: 'maria@example.com', fullName: 'Maria Silva', phone: '89999990000', city: 'Tamboril', state: 'PI' };
  assert.equal(normalizeCellInvitationInput({ ...base, city: 'x'.repeat(101) }), null);
});
