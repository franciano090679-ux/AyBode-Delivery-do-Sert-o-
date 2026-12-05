# Central de Inteligência — AyBode

Serviço independente para análise de documentos com um ou dois provedores de IA.

## Segurança e isolamento
- O serviço roda em `ai-central/` e não altera a loja, a API principal ou o banco.
- Chaves e token ficam somente nas variáveis secretas do Render; nunca no GitHub, navegador ou conversa.
- A interface não salva o token no navegador.
- Envie apenas documentos necessários; evite dados pessoais e financeiros desnecessários.
- A IA auxilia a análise, mas não substitui conferência humana nem fontes oficiais.

## Credenciais
Obrigatória:
- `CENTRAL_ACCESS_TOKEN`: token privado criado pelo administrador para proteger a central.

Configure pelo menos uma chave:
- `OPENAI_API_KEY`: chave da API OpenAI (provedora principal recomendada).
- `ANTHROPIC_API_KEY`: chave da API Anthropic (opcional, habilita segunda análise).

Apenas uma chave já permite analisar. Com as duas, o sistema executa as duas análises e apresenta os resultados separadamente.

Opcionais:
- `OPENAI_MODEL` (padrão: `gpt-4.1-mini`)
- `ANTHROPIC_MODEL` (padrão: `claude-sonnet-4-20250514`)

**Atenção a custos:** a API é faturada separadamente da assinatura do ChatGPT. Gerar uma chave não significa que haverá crédito gratuito. Não adicione forma de pagamento nem habilite recarga automática sem conferir custos e limites na conta do provedor.

## Rotas
- `GET /`: interface web.
- `GET /health`: saúde do processo.
- `GET /api/status`: informa somente se as chaves estão configuradas.
- `GET /ready`: prontidão quando há token e pelo menos um provedor.
- `POST /api/analyze`: análise; exige `x-central-token`.

## Render
- Runtime: Node
- Build: `cd ai-central && npm install`
- Start: `cd ai-central && npm start`
- Health check: `/health`

O serviço não deve ser ativado até que as credenciais estejam configuradas e o administrador tenha conferido os custos.