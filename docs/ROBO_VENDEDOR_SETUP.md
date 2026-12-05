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
