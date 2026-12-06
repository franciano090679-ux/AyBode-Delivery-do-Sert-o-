// Pure recommendation logic, kept separate so it can be tested without database access.
export function buildDispatchRecommendations({ orders = [], couriers = [], assigned = [] } = {}) {
  const loadByCourier = new Map();
  for (const item of assigned) {
    if (item?.courier_id == null) continue;
    const key = String(item.courier_id);
    loadByCourier.set(key, (loadByCourier.get(key) || 0) + 1);
  }

  const available = couriers.filter(courier =>
    courier?.availability === 'available' && courier.courier_id != null
  );
  const projectedLoad = new Map(loadByCourier);

  const recommendations = orders.map(order => {
    const ranked = available.map(courier => {
      const key = String(courier.courier_id);
      const activeDeliveries = loadByCourier.get(key) || 0;
      const suggestedLoad = projectedLoad.get(key) || 0;
      return {
        courierId: courier.courier_id,
        name: String(courier.full_name || 'Entregador'),
        vehicleType: courier.vehicle_type ?? null,
        availability: courier.availability,
        activeDeliveries,
        projectedLoad: suggestedLoad,
        score: Math.max(0, 100 - suggestedLoad * 25),
        reason: activeDeliveries === 0
          ? 'Disponível e sem entrega em andamento.'
          : 'Disponível; possui ' + activeDeliveries + ' entrega(s) em andamento.'
      };
    }).sort((a, b) =>
      b.score - a.score ||
      a.projectedLoad - b.projectedLoad ||
      a.name.localeCompare(b.name, 'pt-BR')
    );

    const recommendation = {
      order: {
        id: order.id,
        shopId: order.shop_id,
        total: order.total,
        deliveryAddress: order.delivery_address,
        createdAt: order.created_at
      },
      candidates: ranked.slice(0, 5),
      status: ranked.length ? 'awaiting_human_choice' : 'no_courier_available'
    };

    // A projected load balances suggestions only; it never reserves or assigns a courier.
    if (ranked.length) {
      const selectedKey = String(ranked[0].courierId);
      projectedLoad.set(selectedKey, (projectedLoad.get(selectedKey) || 0) + 1);
    }
    return recommendation;
  });

  return {
    policy: 'human_approval_required',
    message: 'O robô recomenda; somente o administrador autorizado confirma a atribuição.',
    scoring: 'Prioriza entregadores disponíveis com menor número de entregas ativas. Não usa GPS nem estima distância.',
    recommendations
  };
}
