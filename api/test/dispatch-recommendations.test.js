import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDispatchRecommendations } from '../dispatch-recommendations.js';

const order = id => ({
  id, shop_id: 7, total: 35, delivery_address: 'Rua Central', created_at: '2026-12-05T10:00:00Z'
});
const courier = (id, name, availability = 'available') => ({
  courier_id: id, full_name: name, vehicle_type: 'moto', availability
});

test('prioriza entregador disponível com menor carga ativa', () => {
  const result = buildDispatchRecommendations({
    orders: [order(1)],
    couriers: [courier(10, 'Ana'), courier(20, 'Beto')],
    assigned: [{ courier_id: 10 }, { courier_id: 10 }]
  });
  assert.equal(result.recommendations[0].candidates[0].courierId, 20);
  assert.equal(result.recommendations[0].candidates[1].activeDeliveries, 2);
  assert.equal(result.policy, 'human_approval_required');
});

test('não recomenda entregadores offline ou sem identificador', () => {
  const result = buildDispatchRecommendations({
    orders: [order(1)],
    couriers: [courier(10, 'Ana', 'offline'), { full_name: 'Sem ID', availability: 'available' }]
  });
  assert.equal(result.recommendations[0].status, 'no_courier_available');
  assert.deepEqual(result.recommendations[0].candidates, []);
});

test('equilibra sugestões entre pedidos sem atribuir entregas', () => {
  const result = buildDispatchRecommendations({
    orders: [order(1), order(2)],
    couriers: [courier(10, 'Ana'), courier(20, 'Beto')]
  });
  assert.equal(result.recommendations[0].candidates[0].courierId, 10);
  assert.equal(result.recommendations[1].candidates[0].courierId, 20);
  assert.equal(result.recommendations[0].status, 'awaiting_human_choice');
});

test('limita a lista a cinco candidatos e não altera os pedidos', () => {
  const orders = [order(1)];
  const couriers = Array.from({ length: 7 }, (_, i) => courier(i + 1, 'Entregador ' + i));
  const snapshot = structuredClone(orders);
  const result = buildDispatchRecommendations({ orders, couriers });
  assert.equal(result.recommendations[0].candidates.length, 5);
  assert.deepEqual(orders, snapshot);
});
