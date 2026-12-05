# AyBode — Robô Vendedor

## Componentes desta versão
- Chat flutuante na página inicial (arquivo `assets/sales-robot-widget.js`).
- Endpoint de conversa em `POST /api/sales/assistant`.
- Webhook Meta WhatsApp em `GET/POST /webhooks/whatsapp`.
- Persistência de conversas, mensagens, leads e atribuição por código de vendedor na migration `api/migrations/20261205_robo_vendedor.sql`.

## Configuração obrigatória no Render (serviço aybode-delivery-api)
Adicionar como variáveis de ambiente, sem publicar valores em código:
- `SUPABASE_SERVICE_ROLE_KEY`: chave service_role do projeto Supabase; somente no servidor.
- `META_VERIFY_TOKEN`: segredo escolhido para a verificação do webhook.
- `META_APP_SECRET`: App Secret do aplicativo Meta, usado para validar a assinatura.
- `META_WHATSAPP_TOKEN`: token de acesso da WhatsApp Cloud API.
- `META_PHONE_NUMBER_ID`: identificador do número de telefone na Cloud API.

Já existentes no serviço:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`

Não colocar nenhuma dessas chaves no navegador, GitHub ou conversa.

## Configuração da Meta
Depois que a versão estiver publicada e as variáveis estiverem definidas:
1. Cadastrar como callback URL: `https://aybode-delivery-api.onrender.com/webhooks/whatsapp`.
2. Usar exatamente o valor definido em `META_VERIFY_TOKEN` para verificar o webhook.
3. Assinar o campo `messages` da WhatsApp Business Account.
4. Fazer teste controlado de mensagem recebida e resposta enviada.

## Ordem segura de ativação
1. Revisar e testar a migration em ambiente de desenvolvimento.
2. Configurar as variáveis no Render.
3. Publicar API e interface a partir desta branch após validação.
4. Aplicar a migration no projeto correto.
5. Configurar e validar o webhook da Meta.
6. Testar conversa web, conversa WhatsApp, atribuição por código e permissões.

## Limitações desta entrega inicial
- As respostas do robô são um fluxo inicial de atendimento por intenções/FAQ, não um modelo generativo de IA.
- O fluxo de WhatsApp depende de conta WhatsApp Business Platform/Cloud API aprovada e das variáveis acima.
- A migration ainda não foi aplicada em produção.
- Não há execução automática de pagamentos de comissão; os registros de comissão precisam ser alimentados por confirmação confiável do provedor de pagamento.
- O endpoint público do chat pode responder sem persistência, mas gravar conversas/leads exige a chave service_role no servidor.

## Painel do Vendedor Parceiro
- Página: `/vendedor.html`.
- Login usa Supabase Auth; a senha nunca é enviada para a API do Robô Vendedor.
- Painel: `GET /api/seller/dashboard`, autenticado com sessão Supabase e protegido por RLS.
- Administração: `POST /api/admin/salespeople` cria cadastro pendente a partir de um usuário existente e de uma Célula ativa; `PATCH /api/admin/salespeople/:id/status` aprova ou bloqueia. Ambos exigem administrador aprovado e service role no servidor.
- A lista geral de cadastros do proprietário inclui o papel `vendedor`.

## Variáveis e chaves
- `SUPABASE_ANON_KEY` deve continuar configurada no serviço da API (é a chave pública/cliente).
- `SUPABASE_SERVICE_ROLE_KEY` é obrigatória para operações administrativas do robô e gravação de conversas. Obter no painel do Supabase e cadastrar somente no Environment do Render.
- `APP_ORIGIN` deve ser o domínio público real da página inicial que hospeda o widget; sem ele, o painel mostra um link gerado no próprio domínio do vendedor.
- `META_VERIFY_TOKEN`, `META_APP_SECRET`, `META_WHATSAPP_TOKEN` e `META_PHONE_NUMBER_ID` são obrigatórias para ativar o WhatsApp.

## Comissões
A função `public.record_sales_commission` recebe o valor líquido em centavos inteiros, verifica vendedor ativo e colaborador ativo quando houver, calcula os percentuais em centavos e impede reutilizar o mesmo identificador de pagamento. Ela só pode ser executada pelo papel `service_role`.
A função não substitui o webhook do provedor de pagamento. Nenhuma comissão deve ser registrada com base em informação enviada pelo navegador ou em pagamento ainda não confirmado.

## Integração com a Central de IA existente
O Robô Vendedor tenta usar a Central de IA já existente no AyBode por `POST /api/analyze`. Se a central estiver indisponível, usa respostas locais de contingência.
Configurar na API do AyBode:
- `AI_CENTRAL_URL=https://aybode-ai-central.onrender.com`
- `CENTRAL_ACCESS_TOKEN`: mesmo segredo configurado na Central de IA.
A Central de IA está atualmente suspensa no Render. Ela também precisa ter `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` e `CENTRAL_ACCESS_TOKEN` configurados. Não copiar chaves para GitHub ou para o chat. A reativação pode gerar uso de APIs externas e cobrança conforme os planos dos provedores.
