-- AyBode: acesso administrativo de leitura ao painel do Robô Vendedor.
-- RLS continua habilitado. Somente proprietário autenticado e aprovado pode ler conversas/mensagens.
grant select on public.sales_robot_leads, public.sales_robot_conversations,
  public.sales_robot_messages, public.sales_commissions to authenticated;

drop policy if exists robot_conversations_admin_read on public.sales_robot_conversations;
create policy robot_conversations_admin_read
on public.sales_robot_conversations
for select
to authenticated
using (
  exists (
    select 1 from public.users u
    where u.auth_user_id = (select auth.uid())
      and u.role = 'admin'
      and u.status = 'approved'
  )
);

drop policy if exists robot_messages_admin_read on public.sales_robot_messages;
create policy robot_messages_admin_read
on public.sales_robot_messages
for select
to authenticated
using (
  exists (
    select 1 from public.users u
    where u.auth_user_id = (select auth.uid())
      and u.role = 'admin'
      and u.status = 'approved'
  )
);
