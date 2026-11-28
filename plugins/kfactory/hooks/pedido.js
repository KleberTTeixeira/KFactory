'use strict';

// UserPromptSubmit: injeta o lembrete das regras do CLAUDE.md e trata o consentimento
// para alterar o CLAUDE.md e os pedidos de statusline e de bloqueio.

const { lerEntradaPadrao } = require('./lib/comum');
const claudeMd = require('./lib/claude-md');
const statusline = require('./lib/statusline');
const bloqueios = require('./lib/bloqueios');

// Lembrete injetado em toda mensagem do usuário.
const LEMBRETE = 'Siga sempre as regras obrigatórias do CLAUDE.md do projeto.';

// Pedido do /kfactory:statusline: libera só o script de alternância, só enquanto o agente responde a esta mensagem.
function pedidoStatusline(sessao, prompt) {
  const projeto = process.env.CLAUDE_PROJECT_DIR;
  if (!projeto) return;
  try {
    if (statusline.pedeStatusline(prompt)) statusline.registrarPedido(projeto, sessao);
    else statusline.retirarPedido(projeto, sessao);
  } catch {
    // Sem pedido registrado, o script continua bloqueado.
  }
}

// Pedido do /kfactory:bloqueio: guarda o alvo e o valor pedidos e libera só o script de
// alternância com esses mesmos argumentos, só enquanto o agente responde a esta mensagem.
function pedidoBloqueio(sessao, prompt) {
  const projeto = process.env.CLAUDE_PROJECT_DIR;
  if (!projeto) return;
  try {
    if (bloqueios.pedeBloqueio(prompt)) bloqueios.registrarPedido(projeto, sessao, bloqueios.interpretarPedido(prompt));
    else bloqueios.retirarPedido(projeto, sessao);
  } catch {
    // Sem pedido registrado, o script continua bloqueado.
  }
}

// Consentimento para alterar CLAUDE.md: vale só enquanto o agente responde a esta mensagem.
// Alterações feitas entre o fim da resposta anterior e esta mensagem são do usuário: viram a nova cópia.
function consentimento(sessao, prompt) {
  const projeto = process.env.CLAUDE_PROJECT_DIR;
  if (!projeto) return;
  try {
    claudeMd.atualizarCopia(projeto);
    if (claudeMd.contemFrase(prompt)) claudeMd.registrarConsentimento(projeto, sessao);
    else claudeMd.retirarConsentimento(projeto, sessao);
  } catch {
    // Sem consentimento registrado, a alteração continua bloqueada.
  }
}

function principal() {
  let entrada;
  try {
    entrada = JSON.parse(lerEntradaPadrao());
  } catch {
    return;
  }
  if (!entrada || typeof entrada !== 'object') return;
  const sessao = entrada.session_id;
  const prompt = typeof entrada.prompt === 'string' ? entrada.prompt : '';
  // Retorno de agente (subagente) não é mensagem do usuário.
  if (/^\s*<agent-message\b/.test(prompt)) return;
  consentimento(sessao, prompt);
  pedidoStatusline(sessao, prompt);
  pedidoBloqueio(sessao, prompt);
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: LEMBRETE,
    },
  }));
}

try {
  principal();
} catch {
  // Falha aqui não deve impedir o envio da mensagem.
}
process.exitCode = 0;
