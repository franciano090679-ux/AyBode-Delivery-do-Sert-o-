# Central de Inteligência Integrada — AyBode

Serviço independente para análise cruzada entre OpenAI e Anthropic (Claude).

## Segurança e isolamento
- O serviço roda em uma pasta própria: `ai-central/`.
- Não altera o código principal da loja, a API existente ou o banco de dados.
- Não armazena documentos ou chaves em arquivos do repositório.
- As chaves dos provedores e o token de acesso devem ficar somente nas variáveis secretas do Render.
- A interface não persiste o token no navegador.

## Variáveis de ambiente obrigatórias no Render
- `OPENAI_API_KEY`: chave da API OpenAI.
- `ANTHROPIC_API_KEY`: chave da API Anthropic.
- `CENTRAL_ACCESS_TOKEN`: token privado para autorizar análises.

Opcionais:
- `OPENAI_MODEL` (padrão: `gpt-4.1-mini`)
- `ANTHROPIC_MODEL` (padrão: `claude-sonnet-4-20250514`)

## Rotas
- `GET /`: interface web.
- `GET /health`: verificação de saúde.
- `GET /api/status`: informa somente se as chaves estão configuradas.
- `POST /api/analyze`: envia o mesmo texto aos dois modelos. Exige cabeçalho `x-central-token`.

## Deploy Render
- Runtime: Node
- Build: `cd ai-central && npm install`
- Start: `cd ai-central && npm start`
- Health check: `/health`

A resposta é uma análise auxiliar. Valide documentos, normas, fontes e decisões em canais oficiais; não automatize decisões jurídicas ou comerciais sem revisão humana.
