'use strict';

// PostToolUse, Stop e SubagentStop: confere os CLAUDE.md do projeto contra a cópia de segurança
// e desfaz qualquer alteração feita sem o consentimento do usuário (ver lib/claude-md.js).

const { lerEntradaPadrao } = require('./lib/comum');
const { verificar, atualizarCopia, FRASE } = require('./lib/claude-md');
const { lerEstado } = require('./lib/bloqueios');

function principal() {
  let entrada = {};
  try {
    entrada = JSON.parse(lerEntradaPadrao()) || {};
  } catch {
    entrada = {};
  }
  const projeto = process.env.CLAUDE_PROJECT_DIR || entrada.cwd;
  if (!projeto) return;
  const evento = entrada.hook_event_name;

  // Bloqueio desligado pelo comando /kfactory:bloqueio: nada é restaurado, mas a cópia de
  // segurança continua em dia para que religar o bloqueio não recupere conteúdo antigo.
  if (!lerEstado(projeto)['claude-md']) {
    try {
      atualizarCopia(projeto);
    } catch {
      // Sem cópia atualizada.
    }
    return;
  }

  let restaurados;
  try {
    restaurados = verificar(projeto, entrada.session_id);
  } catch (erro) {
    process.stdout.write(JSON.stringify({
      systemMessage: `KFactory — falha ao conferir os CLAUDE.md (${erro.message}).`,
    }));
    return;
  }
  if (!restaurados.length) return;

  const lista = restaurados.join(', ');
  const aviso = `KFactory — CLAUDE.md alterado sem consentimento do usuário; restaurado: ${lista}.`;
  if (evento === 'PostToolUse') {
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: `${aviso} Alterar CLAUDE.md só é permitido quando a mensagem do usuário contém a frase "${FRASE}". Não tente de novo nem por outro meio.`,
      systemMessage: aviso,
    }));
  } else {
    process.stdout.write(JSON.stringify({ systemMessage: aviso }));
  }
}

try {
  principal();
} catch {
  // Falha aqui não deve interromper a sessão.
}
process.exitCode = 0;
