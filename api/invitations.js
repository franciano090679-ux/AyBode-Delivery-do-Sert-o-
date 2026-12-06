const clean = value => String(value ?? '').trim();

export function normalizeCellInvitationInput(body = {}) {
  const email = clean(body.email).toLowerCase();
  const fullName = clean(body.fullName);
  const phone = clean(body.phone);
  const city = clean(body.city);
  const state = (clean(body.state) || 'PI').toUpperCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      fullName.length < 3 || fullName.length > 120 ||
      phone.length < 8 || phone.length > 30 ||
      city.length < 2 || city.length > 100 ||
      !/^[A-Z]{2}$/.test(state)) return null;

  return { email, fullName, phone, city, state };
}
