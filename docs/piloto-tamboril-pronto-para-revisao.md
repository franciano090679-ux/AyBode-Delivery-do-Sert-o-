# AyBode Delivery do Sertão — preparação do piloto de Tamboril

## O que esta entrega prepara
- consumidor.html: interface do consumidor com conta, catálogo de lojas aprovadas e abertas, sacola de uma loja por pedido, criação de pedido, histórico, solicitação de cadastro de loja e Robô Consumidor separado, que responde somente com base no catálogo público e não coleta leads nem dados de contato.
- loja.html: painel do lojista para abrir/fechar a loja, cadastrar produtos, ajustar preço/estoque/disponibilidade e acompanhar pedidos e itens. Fotos são exibidas por URL HTTPS; upload direto de arquivos ainda não está incluído.
- celula-tamboril.html: cadastro seguro da responsável municipal. A própria responsável define a senha; a página não concede privilégios de Célula.
- api/security-guard.js: monitora padrões de requisição suspeitos, volume anormal, falhas de autorização e bloqueios temporários; registra eventos para consulta exclusiva do administrador.
- api/migrations/20261205_pilot_tamboril_safety.sql: cria configuração central da taxa de entrega, log de segurança e correção de reposição de estoque ao cancelar pedidos.

## Regras de controle
- A taxa de entrega é lida do banco e aplicada no servidor; não pode ser alterada pelo consumidor, lojista, entregador ou operador de Célula.
- Somente o Administrador Central pode consultar e alterar a taxa pela API protegida.
- A confirmação manual de pagamento passa a ser exclusiva do Administrador Central até existir webhook autenticado de um provedor de pagamentos.
- A loja não pode confirmar pagamento como recebido pelo endpoint de status.
- Cancelamento após despacho/saída para entrega é recusado.
- Cancelamento antes do despacho repõe estoque controlado, sem repor duas vezes.
- O Robô Entregador continua recomendando; a atribuição final continua humana.
- O Robô de Segurança não substitui antivírus, WAF, monitoramento de infraestrutura ou análise forense. A versão desta entrega identifica sinais de abuso HTTP, não verifica arquivos infectados. Não há upload de arquivos no fluxo novo.

## Itens que ainda dependem de decisão ou ação externa
1. A taxa de entrega inicial de Tamboril ainda não foi definida. A configuração começa em R$ 0,00 até o Administrador Central definir o valor.
2. O gateway de pagamentos não foi escolhido nem conectado. A interface informa Pix com confirmação manual; não gera QR Code, cobrança automática, estorno ou conciliação.
3. A conta da responsável da Célula deve ser criada por ela em celula-tamboril.html, usando seu próprio segredo. Depois de confirmar o e-mail, o Administrador Central vincula essa conta à cidade Tamboril–PI no painel central. A conta ainda não foi criada nem promovida a celula.
4. A migração SQL deste PR ainda não deve ser aplicada diretamente em produção sem validação em ambiente de desenvolvimento e aprovação do Administrador.
5. O aplicativo consumidor e a central de IA permanecem suspensos no Render até autorização explícita para reativar serviços potencialmente cobrados.
6. A publicação na Play Store e a integração oficial do WhatsApp não fazem parte desta entrega.

## Revisão de segurança observada
- sales_robot_conversations e sales_robot_messages têm RLS ligado e nenhuma policy. Isso bloqueia acesso direto via Data API e é adequado enquanto somente o servidor com chave privilegiada as utiliza.
- Foram encontrados quatro avisos de funções SECURITY DEFINER expostas a authenticated. As funções examinadas fazem verificações de autenticação/perfil de administrador; ainda exigem revisão periódica de grants e dependências.
- A proteção contra senhas vazadas do Supabase Auth estava desabilitada no diagnóstico. Deve ser ativada nas configurações de Auth após revisão e teste de impacto.
- Os eventos de segurança guardam IP, rota, método e User-Agent, sem armazenar senha, token ou corpo completo. Tratar IP como dado pessoal, restringir acesso e definir retenção.
- A proteção em memória perde contadores quando o processo reinicia. A persistência de eventos depende da variável SUPABASE_SERVICE_ROLE_KEY configurada apenas no servidor e da aplicação da migração.

## Critério de liberação
Não divulgar como operação pública até: migração validada/aplicada, gateway ou política de pagamento manual formalmente definida, taxa confirmada, conta da Célula criada e vinculada, cadastro de ao menos uma loja e um entregador aprovados, e teste ponta a ponta com conta de consumidor real em ambiente controlado.
