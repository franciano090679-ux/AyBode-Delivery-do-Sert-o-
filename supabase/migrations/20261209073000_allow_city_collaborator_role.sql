-- The delivery dispatch workflow recognizes the city collaborator role.
-- Keep this role constraint aligned with collaborator authorization in
-- collaborator_offer_delivery().
alter table public.users drop constraint if exists users_role_check;
alter table public.users
  add constraint users_role_check
  check (role = any (array['admin','lojista','entregador','cliente','celula','colaborador','vendedor']::text[]));
