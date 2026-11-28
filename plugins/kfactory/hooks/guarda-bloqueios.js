'use strict';

// PostToolUse, Stop e SubagentStop: confere o estado dos bloqueios (.kfactory/bloqueios.json)
// contra a fonte da verdade — os comandos /kfactory:bloqueio digitados pelo usuário, lidos
// dos transcripts do projeto — e restaura o estado verdadeiro quando há divergência. Sem
// transcript disponível, vale a cópia de segurança ancorada (ver lib/bloqueios.js).

const { lerEntradaPadrao } = require('./lib/comum');
const { verificar } = require('./lib/bloqueios');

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

  let resultado;
  try {
    resultado = verificar(projeto, entrada.session_id, entrada.transcript_path);
  } catch (erro) {
    process.stdout.write(JSON.stringify({
      systemMessage: `KFactory — falha ao conferir o estado dos bloqueios (${erro.message}).`,
    }));
    return;
  }
  if (!resultado) return;

  const aviso = resultado === 'restaurado'
    ? 'KFactory — o estado dos bloqueios (.kfactory/bloqueios.json) estava divergente do histórico da conversa e foi restaurado a partir dos comandos /kfactory:bloqueio digitados pelo usuário.'
    : 'KFactory — o estado dos bloqueios (.kfactory/bloqueios.json) foi alterado fora do comando /kfactory:bloqueio e foi redefinido para o padrão (os dois bloqueios ligados).';
  if (evento === 'PostToolUse') {
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: `${aviso} O estado só pode ser mudado pelo comando /kfactory:bloqueio digitado pelo usuário. Não tente de novo nem por outro meio.`,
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
