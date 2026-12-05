import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConsumerReply, findConsumerMatches } from '../consumer-assistant.js';

const catalog = [
  { id: 1, shop_id: 3, name: 'Água mineral 20L', description: 'Galão retornável', price: 12.5, shop: 'Mercadinho Central', category: 'Mercado' },
  { id: 2, shop_id: 4, name: 'X-Burger', description: 'Hambúrguer artesanal', price: 18, shop: 'Lanchonete Sertão', category: 'Lanches' }
];

test('matches products using accent-insensitive Portuguese terms', () => {
  const matches = findConsumerMatches('Onde encontro agua mineral?', catalog);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 1);
});

test('returns only products present in the supplied catalogue', () => {
  const result = buildConsumerReply('quero um x burger', catalog);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].shop, 'Lanchonete Sertão');
});

test('does not invent availability when the catalogue is empty', () => {
  const result = buildConsumerReply('água mineral', []);
  assert.deepEqual(result.matches, []);
  assert.match(result.reply, /Ainda não há lojas abertas/);
});
