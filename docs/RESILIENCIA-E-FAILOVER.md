# AyBode — resiliência, versão de contingência e failover

## Objetivo

Preservar a versão principal atual e manter a versão anterior como referência de contingência, sem misturar código incompatível nem apagar histórico. A versão de contingência só pode receber tráfego real depois de passar pelos mesmos testes, controles de segurança e validação de banco da versão principal.

## Situação verificada em 05/12/2026

- API principal: serviço Render ativo.
- Interface consumidora antiga: serviço Render suspenso.
- Central de IA: serviço Render suspenso.
- A interface de avaliação está ativa, mas não foi comprovada como réplica integral da aplicação principal.
- O banco Supabase tem zero lojas, produtos, pedidos e células cadastrados no levantamento mais recente.
- Não há comprovação de gateway de pagamento, WhatsApp ou provedor de IA conectado em produção.
- PRs de consumidor/loja/API e painel administrativo ainda não foram integrados à branch de produção nem implantados.

Portanto, hoje existe preservação de código e serviços históricos, mas **não existe failover automático pronto**.

## Desenho recomendado

1. **Primário:** versão atual, validada e publicada.
2. **Secundário:** versão anterior preservada, reconstruída a partir de uma branch imutável e atualizada por integração controlada.
3. **Dados:** um único banco Supabase como fonte de verdade; não permitir duas bases independentes aceitando escrita.
4. **Saúde:** probes separados para processo, autenticação, banco e operações críticas. Um HTTP 200 simples não prova que pedidos e pagamentos funcionam.
5. **Roteamento:** um balanceador ou camada de entrada com health checks e failover. DNS sozinho pode demorar a propagar e não garante troca instantânea.
6. **Escritas financeiras:** idempotência, trilha de auditoria, reconciliação e bloqueio seguro durante indisponibilidade. Nunca aceitar pagamento duas vezes.
7. **Retorno:** depois de recuperar o primário, reconciliar operações e só então devolver o tráfego.

## Regras de segurança

- Nunca executar duas versões com esquemas de banco incompatíveis.
- Nunca permitir que o secundário use credenciais administrativas expostas no navegador.
- Não replicar segredos dentro do repositório.
- Não efetuar deploy, ativar serviço suspenso, alterar DNS ou executar migrações em produção sem validação e autorização.
- Não fazer failover automático de operações financeiras se o estado do pagamento for incerto; colocar a operação em revisão.

## Critérios para declarar pronto

- Ambos os serviços ativos e com custo/quota verificados.
- Mesmo commit ou versões compatíveis e identificadas.
- Migrações aplicadas e testadas com backup/recuperação.
- Testes de login, catálogo, pedido, estoque, taxa, pagamento e permissões aprovados.
- Teste real de queda do primário e retorno do secundário aprovado.
- Monitoramento e alertas operacionais ativos.
- Plano de retorno e reconciliação documentado.

Até que esses critérios sejam cumpridos, o secundário deve ser tratado como **backup de código**, não como réplica pronta para receber clientes.
