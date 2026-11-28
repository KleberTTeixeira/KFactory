'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RAIZ, executar } = require('./auxiliar');

const S = 'teste-revisao';

function pedido(prompt) {
  return executar('pedido.js', { session_id: S, hook_event_name: 'UserPromptSubmit', prompt });
}

function ferramenta(tool_name, tool_input) {
  return executar('pre-tool.js', { session_id: S, cwd: RAIZ, hook_event_name: 'PreToolUse', tool_name, tool_input });
}

test('pedido de revisão injeta só o lembrete, sem instruir a chamar a skill reviser', () => {
  const r = pedido('faça a revisão');
  assert.equal(r.status, 0);
  assert.equal(r.json.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(r.json.hookSpecificOutput.additionalContext, /CLAUDE\.md/);
  assert.doesNotMatch(r.json.hookSpecificOutput.additionalContext, /kfactory:reviser/);
});

test('pedido de revisão não bloqueia ferramentas', () => {
  pedido('revise');
  assert.equal(ferramenta('Bash', { command: 'git show HEAD' }).stdout, '');
  assert.equal(ferramenta('Read', { file_path: `${RAIZ}/README.md` }).stdout, '');
});

test('comando /kfactory:reviser é tratado como mensagem normal', () => {
  const r = pedido('/kfactory:reviser');
  assert.equal(r.status, 0);
  assert.match(r.json.hookSpecificOutput.additionalContext, /CLAUDE\.md/);
});
