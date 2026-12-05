# Robô Entregador — primeira etapa técnica

## Regra operacional
O robô não atribui entregas automaticamente. Ele recomenda até cinco entregadores disponíveis por pedido, priorizando quem tem menos entregas ativas e equilibrando as sugestões entre os pedidos retornados. A decisão e a confirmação continuam sob responsabilidade do administrador autorizado.

## Endpoint
`GET /api/admin/dispatch-recommendations`

Requer sessão Supabase válida de um usuário com perfil `admin` e status `approved`.

A resposta contém `policy: human_approval_required`, pedidos prontos sem entregador e candidatos ordenados. Cada candidato inclui `courierId` (ID real da tabela `couriers`), nome, veículo, disponibilidade, quantidade de entregas ativas, pontuação e justificativa.

## Limitações deliberadas
- Não utiliza GPS nem calcula distância: o cadastro atual de entregadores não oferece coordenadas confiáveis.
- A carga considera todos os pedidos `out_for_delivery`, consultados em páginas ordenadas por ID para evitar truncamento no limite padrão da API.
- Para não sugerir o mesmo entregador como primeira opção para todos os pedidos da fila, a resposta usa uma carga projetada temporária entre as sugestões. Isso não reserva nem atribui o entregador; a decisão humana continua obrigatória.
- A consulta de entregadores usa o campo `courier_id` retornado pela função `admin_list_couriers`; não presume um campo `id` inexistente.
- Não envia mensagens nem altera pedidos ao gerar recomendações.
- A atribuição continua usando o endpoint existente `PATCH /api/admin/orders/:id/assign-courier`, protegido pelo perfil administrador e pela função SQL `admin_assign_delivery`.
- Células municipais e outros perfis não recebem permissão administrativa por esta alteração.

## Próximas etapas antes da produção
1. Integrar a tela de recomendações ao painel administrativo.
2. Testar com contas reais de administrador e entregador em ambiente de teste.
3. Validar o comportamento no Render e só então publicar.
4. A verificação de sintaxe da API foi adicionada ao GitHub Actions (`npm run check`); ainda é necessário aguardar e conferir o resultado do workflow e realizar testes integrados com contas de teste.
