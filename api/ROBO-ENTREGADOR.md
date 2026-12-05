# Robô Entregador — primeira etapa técnica

## Regra operacional
O robô não atribui entregas automaticamente. Ele recomenda até cinco entregadores disponíveis por pedido, priorizando quem tem menos entregas ativas. A decisão e a confirmação continuam sob responsabilidade do administrador autorizado.

## Endpoint
`GET /api/admin/dispatch-recommendations`

Requer sessão Supabase válida de um usuário com perfil `admin` e status `approved`.

A resposta contém `policy: human_approval_required`, pedidos prontos sem entregador e candidatos ordenados. Cada candidato inclui identificador, nome, veículo, disponibilidade, quantidade de entregas ativas, pontuação e justificativa.

## Limitações deliberadas
- Não utiliza GPS nem calcula distância: o cadastro atual de entregadores não oferece coordenadas confiáveis.
- Não envia mensagens nem altera pedidos ao gerar recomendações.
- A atribuição continua usando o endpoint existente `PATCH /api/admin/orders/:id/assign-courier`, protegido pelo perfil administrador e pela função SQL `admin_assign_delivery`.
- Células municipais e outros perfis não recebem permissão administrativa por esta alteração.

## Próximas etapas antes da produção
1. Integrar a tela de recomendações ao painel administrativo.
2. Testar com contas reais de administrador e entregador em ambiente de teste.
3. Validar o comportamento no Render e só então publicar.
