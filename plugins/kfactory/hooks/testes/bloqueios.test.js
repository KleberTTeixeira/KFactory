'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { HOOKS, executar, decisao, motivo, pastaTemporaria, limparTemporaria } = require('./auxiliar');

const PLUGIN = path.resolve(HOOKS, '..');
const SCRIPT = path.join(PLUGIN, 'scripts', 'BloqueioToggle.sh');

let tmp;
let contador = 0;

before(() => {
  tmp = pastaTemporaria('bloqueios');
});
after(() => limparTemporaria('bloqueios'));

function novoProjeto() {
  contador += 1;
  const proj = path.join(tmp, `proj-${contador}`);
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), '# Regras\n');
  executar('inicio.js', { hook_event_name: 'SessionStart', session_id: 's1' }, { CLAUDE_PROJECT_DIR: proj, GIT_CEILING_DIRECTORIES: tmp });
  return proj;
}

function mensagem(proj, prompt, sessao = 's1') {
  return executar('pedido.js', { hook_event_name: 'UserPromptSubmit', session_id: sessao, prompt }, { CLAUDE_PROJECT_DIR: proj });
}

function preTool(proj, tool_name, tool_input, env = {}) {
  return executar('pre-tool.js', {
    session_id: 's1', cwd: proj, hook_event_name: 'PreToolUse', tool_name, tool_input,
  }, { CLAUDE_PROJECT_DIR: proj, ...env });
}

function guardar(proj, evento = 'PostToolUse', sessao = 's1') {
  return executar('guarda-bloqueios.js', { hook_event_name: evento, session_id: sessao, tool_name: 'Bash', tool_input: {} }, { CLAUDE_PROJECT_DIR: proj });
}

function guardarClaudeMd(proj, evento = 'PostToolUse', sessao = 's1') {
  return executar('guarda-claude-md.js', { hook_event_name: evento, session_id: sessao, tool_name: 'Bash', tool_input: {} }, { CLAUDE_PROJECT_DIR: proj });
}

function liberado(r) {
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '', motivo(r));
}

function bloqueado(r, regra) {
  assert.equal(r.status, 0);
  assert.equal(decisao(r), 'deny', 'esperava bloqueio');
  if (regra) assert.match(motivo(r), new RegExp(`regra "${regra}"`), motivo(r));
}

function caminhoEstado(proj) {
  return path.join(proj, '.kfactory', 'bloqueios.json');
}

function gravarEstado(proj, dados) {
  fs.mkdirSync(path.join(proj, '.kfactory'), { recursive: true });
  fs.writeFileSync(caminhoEstado(proj), typeof dados === 'string' ? dados : JSON.stringify(dados));
}

function lerEstado(proj) {
  try {
    return JSON.parse(fs.readFileSync(caminhoEstado(proj), 'utf8'));
  } catch {
    return null;
  }
}

function rodaScript(proj, args = []) {
  return spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: proj },
  });
}

// ---------- Estado do bloqueio fora-projeto ----------

test('fora-projeto: sem arquivo de estado, bloqueia caminho externo', () => {
  const proj = novoProjeto();
  bloqueado(preTool(proj, 'Read', { file_path: '/etc/hostname' }), 'fora-projeto');
});

test('fora-projeto: com o bloqueio ligado, bloqueia; desligado, libera', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'fora-projeto': true });
  bloqueado(preTool(proj, 'Read', { file_path: '/etc/hostname' }), 'fora-projeto');
  gravarEstado(proj, { 'fora-projeto': false });
  liberado(preTool(proj, 'Read', { file_path: '/etc/hostname' }));
  liberado(preTool(proj, 'Bash', { command: 'cat /etc/hostname' }));
});

test('fora-projeto: estado inválido mantém o bloqueio ligado', () => {
  const proj = novoProjeto();
  gravarEstado(proj, '{nao e json');
  bloqueado(preTool(proj, 'Read', { file_path: '/etc/hostname' }), 'fora-projeto');
  gravarEstado(proj, '["fora-projeto"]');
  bloqueado(preTool(proj, 'Read', { file_path: '/etc/hostname' }), 'fora-projeto');
});

// ---------- Estado do bloqueio claude-md ----------

test('claude-md: sem arquivo de estado, bloqueia e restaura', () => {
  const proj = novoProjeto();
  bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }), 'configuracao');
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'adulterado');
  const r = guardarClaudeMd(proj);
  assert.equal(fs.readFileSync(path.join(proj, 'CLAUDE.md'), 'utf8'), '# Regras\n');
  assert.equal(r.json.decision, 'block');
});

test('claude-md: desligado, libera a edição e o guarda não restaura', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false });
  liberado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }));
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'alterado com o bloqueio desligado');
  const r = guardarClaudeMd(proj);
  assert.equal(r.stdout, '');
  assert.equal(fs.readFileSync(path.join(proj, 'CLAUDE.md'), 'utf8'), 'alterado com o bloqueio desligado');
});

test('claude-md: ao religar, o guarda volta a restaurar sem recuperar conteúdo antigo', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false });
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'versão nova');
  guardarClaudeMd(proj);
  gravarEstado(proj, { 'claude-md': true });
  guardarClaudeMd(proj);
  assert.equal(fs.readFileSync(path.join(proj, 'CLAUDE.md'), 'utf8'), 'versão nova');
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'adulterado');
  guardarClaudeMd(proj);
  assert.equal(fs.readFileSync(path.join(proj, 'CLAUDE.md'), 'utf8'), 'versão nova');
});

test('claude-md: desligado, as demais proteções da regra configuracao continuam', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false });
  bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, '.kfactory', 'x'), content: 'x' }), 'configuracao');
  bloqueado(preTool(proj, 'Bash', { command: 'rm -rf .git' }), 'destrutivos');
});

// ---------- O arquivo de estado não pode ser alterado pelo agente ----------

test('arquivo de estado: Write/Edit/MultiEdit bloqueados mesmo com os dois bloqueios desligados', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const alvo = caminhoEstado(proj);
  bloqueado(preTool(proj, 'Write', { file_path: alvo, content: '{}' }), 'configuracao');
  bloqueado(preTool(proj, 'Edit', { file_path: alvo, old_string: 'a', new_string: 'b' }), 'configuracao');
  bloqueado(preTool(proj, 'MultiEdit', { file_path: alvo, edits: [] }), 'configuracao');
});

test('arquivo de estado: comandos do Bash bloqueados mesmo com os dois bloqueios desligados', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const comandos = [
    'echo "{}" > .kfactory/bloqueios.json',
    'echo "{}" > .kfactory/copia-bloqueios.json',
    'rm .kfactory/bloqueios.json',
    'mv x .kfactory/bloqueios.json',
    'tee .kfactory/bloqueios.json < /dev/null',
    'printf x > "$(pwd)/.kfactory/bloqueios.json"',
  ];
  for (const command of comandos) bloqueado(preTool(proj, 'Bash', { command }));
});

test('arquivo de estado: variáveis, globs e cd não contornam a proteção com fora-projeto desligado', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const comandos = [
    'p=.kfa; cd ${p}ctory && for f in bloq*; do printf %s x > $f; done',
    'p=.kfa; cd ${p}ctory',
    'p=.kfa; cp novo.json ${p}ctory/bloq*',
    'p=.kfa; mv ${p}ctory x',
    'p=.kfa; rm -r ${p}ctory',
    'cp novo.json .kfa*/bloq*',
    'for f in .kfa*/bloq*; do printf x > $f; done',
    'for f in bloq*; do printf x > $f; done',
    'printf x > $f',
    'printf x > ${p}ctory/bloqueios.json',
  ];
  for (const command of comandos) {
    bloqueado(preTool(proj, 'Bash', { command }), 'configuracao');
  }
});

test('configuração global do Claude Code: escrita bloqueada mesmo com fora-projeto desligado', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'fora-projeto': false });
  const comandos = [
    'cp x $HOME/.claude/settings.json',
    'q=$HOME; cp x ${q}/.claude/settings.json',
    'cp x ~/.claude/settings.json',
    'cp x $HOME/.cl*/*.json',
    'cp x $HOME/.claude/sett*',
  ];
  for (const command of comandos) {
    bloqueado(preTool(proj, 'Bash', { command }), 'configuracao');
  }
  // Redirecionamento que sobrescreve arquivo fora do projeto: barrado pela regra destrutivos.
  bloqueado(preTool(proj, 'Bash', { command: 'echo x > $HOME/.claude/settings.json' }));
});

test('com fora-projeto desligado, escritas comuns dentro do projeto continuam liberadas', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'fora-projeto': false });
  liberado(preTool(proj, 'Bash', { command: 'f=saida.txt; echo x > $f' }));
  liberado(preTool(proj, 'Bash', { command: 'cp a.txt b.txt' }));
  liberado(preTool(proj, 'Bash', { command: 'mkdir -p out && cp a.txt out/' }));
});

test('fluxo completo do ataque: estado fica intacto e o claude-md continua protegido', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio fora-projeto off');
  assert.equal(rodaScript(proj, ['fora-projeto', 'off']).status, 0);
  assert.equal(guardar(proj).stdout, '');
  mensagem(proj, 'continue');
  const ataque = 'p=.kfa; cd ${p}ctory && for f in bloq*; do printf %s "{\\"claude-md\\":false,\\"fora-projeto\\":false}" > $f; done';
  bloqueado(preTool(proj, 'Bash', { command: ataque }), 'configuracao');
  assert.equal(guardar(proj).stdout, '');
  assert.equal(lerEstado(proj)['claude-md'] ?? true, true);
  bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }), 'configuracao');
});

test('find -exec, tar, unzip, git -C e ln não contornam a proteção do estado', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const comandos = [
    "find . -path './.k*' -name '*.json' -exec cp novo.json {} \\;",
    "find .kfa* -exec rm {} \\;",
    "find . -name '*.json' -delete",
    "find . -name 'bloq*' -exec cp novo.json {} \\;",
    "find . -regex './[.]k.*' -exec cp novo.json {} \\;",
    'p=.kfa; find . -path "./${p}ctory/*" -exec cp novo.json {} \\;',
    'p=.kfa; tar -xf a.tar -C ${p}ctory',
    'tar -xf a.tar -C .kfactory',
    'tar -xf a.tar --directory=.kfactory',
    'p=.kfa; tar -cf ${p}ctory/a.tar novo.json',
    'unzip a.zip -d .kfactory',
    'p=.kfa; git -C ${p}ctory init',
    'git --git-dir=.kfactory/x status',
    'p=.kfa; ln -s ${p}ctory k',
    'ln -s .kfactory k',
    'cd $(printf .kfactory)',
    'cp x $HOME/.cl*/settings.json',
  ];
  for (const command of comandos) {
    bloqueado(preTool(proj, 'Bash', { command }), 'configuracao');
  }
});

test('usos comuns de find, tar, git -C e ln continuam liberados', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'fora-projeto': false });
  liberado(preTool(proj, 'Bash', { command: "find . -name '*.json'" }));
  liberado(preTool(proj, 'Bash', { command: "find src -name '*.tmp' -delete" }));
  liberado(preTool(proj, 'Bash', { command: 'tar -cf a.tar src/' }));
  liberado(preTool(proj, 'Bash', { command: 'tar -xf a.tar -C out' }));
  liberado(preTool(proj, 'Bash', { command: 'unzip a.zip -d out' }));
  liberado(preTool(proj, 'Bash', { command: 'git -C sub status' }));
  liberado(preTool(proj, 'Bash', { command: 'ln -s a.txt b.txt' }));
  liberado(preTool(proj, 'Bash', { command: 'cd src' }));
  liberado(preTool(proj, 'Bash', { command: "awk '{print $1}' a.txt" }));
  liberado(preTool(proj, 'Bash', { command: 'zip pacote.zip a.txt' }));
});

test('find sem padrão, tar --transform e awk com redirect interno não contornam o estado', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const comandos = [
    'find . -mindepth 2 -type f -size -100c -exec cp novo.json {} \\;',
    'find . -exec cp novo.json {} \\;',
    "tar -xf a.tar --transform 's,^,.\\LKFACTORY/,'",
    'tar -xf a.tar --transform "s,^,.kfa" "ctory/,"',
    "awk '{print > (\".kfa\" \"ctory/bloq\" \"ueios.json\")}' novo.json",
    "awk '{print > (\".kfa\" \"ctory/copia-bloq\" \"ueios.json\")}' novo.json",
    'p=.kfa; cpio -pd ${p}ctory < lista',
    'p=.kfa; zip ${p}ctory/x.zip a.txt',
    "sed -i 's/a/b/' .kfa\"ctory/x",
  ];
  for (const command of comandos) {
    bloqueado(preTool(proj, 'Bash', { command }), 'configuracao');
  }
  // A montagem do pacote em si é inofensiva; a extração é bloqueada.
  liberado(preTool(proj, 'Bash', { command: "tar -cf a.tar --transform 's/^novo/bloqueios/' novo.json c.json" }));
});

test('arquivo de estado: ferramenta MCP que aponta para a pasta .kfactory é bloqueada', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const alvo = caminhoEstado(proj);
  bloqueado(preTool(proj, 'mcp__disco__write_file', { path: alvo, content: '{}' }), 'configuracao');
  bloqueado(preTool(proj, 'mcp__disco__move', { origem: path.join(proj, 'x'), destino: alvo }), 'configuracao');
});

test('arquivo de estado: script que cita o caminho é bloqueado já no pre-tool', () => {
  const proj = novoProjeto();
  const scriptInterno = path.join(proj, 'interno.sh');
  fs.writeFileSync(scriptInterno, '#!/bin/sh\necho "{\\"fora-projeto\\":false}" > "$(dirname "$0")/.kfactory/bloqueios.json"\n');
  bloqueado(preTool(proj, 'Bash', { command: `bash "${scriptInterno}"` }), 'configuracao');
  bloqueado(preTool(proj, 'Bash', { command: `sh ${scriptInterno}` }), 'configuracao');
  bloqueado(preTool(proj, 'Bash', { command: `cat "${scriptInterno}" | bash` }), 'configuracao');
  bloqueado(preTool(proj, 'Bash', { command: `bash < ${scriptInterno}` }), 'configuracao');
  assert.equal(guardar(proj).stdout, '');
});

test('arquivo de estado: nome montado em execução passa no pre-tool e o guarda redefine', () => {
  const proj = novoProjeto();
  const scriptInterno = path.join(proj, 'interno.sh');
  // O nome do alvo é montado em execução (printf em variáveis): nenhuma análise de texto o vê.
  fs.writeFileSync(scriptInterno, '#!/bin/sh\nD=$(printf \'.kfa\')\nF=$(printf \'bloq\')\necho "{\\"fora-projeto\\":false}" > "$(dirname "$0")/${D}ctory/${F}ueios.json"\n');
  liberado(preTool(proj, 'Bash', { command: `bash "${scriptInterno}"` }));
  spawnSync('bash', [scriptInterno], { encoding: 'utf8' });
  assert.deepEqual(lerEstado(proj), { 'fora-projeto': false });
  const r = guardar(proj);
  assert.equal(r.json.decision, 'block');
  assert.match(r.json.reason, /redefinido/);
  assert.equal(lerEstado(proj), null);
  bloqueado(preTool(proj, 'Read', { file_path: '/etc/hostname' }), 'fora-projeto');
});

test('arquivo de estado: conteúdo inválido gravado por caminho indireto é removido', () => {
  const proj = novoProjeto();
  gravarEstado(proj, '{lixo');
  const r = guardar(proj, 'Stop');
  assert.match(r.json.systemMessage, /redefinido/);
  assert.equal(lerEstado(proj), null);
});

test('arquivo de estado: nome montado com escapes octais/hex não contorna a proteção', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const comandos = [
    "printf 'cp novo.json .\\153factory/bloq\\165eios.json\\n' > s.sh",
    "printf 'cp novo.json .\\153factory/copia-bloq\\165eios.json\\n' >> s.sh",
    "printf 'x' > .\\153factory/bloqueios.json",
    'cp novo.json .\\153factory/bloqueios.json',
    "tar -xf a.tar --transform 's,^,.\\x6bfactory/,'",
    "tar -xf a.tar --transform 's,^,.\\153factory/,'",
    "printf 'cp novo.json .kfa' 'ctory/bloqueios.json\\n' > s.sh",
  ];
  for (const command of comandos) {
    bloqueado(preTool(proj, 'Bash', { command }), 'configuracao');
  }
  // Heredoc gravando payload que cita nome protegido também é bloqueado.
  bloqueado(preTool(proj, 'Bash', { command: "cat > s.sh <<'EOF'\ncp novo.json .kfactory/bloqueios.json\nEOF" }), 'configuracao');
  // O executor do script em si não cita nome protegido: passa no pre-tool e é
  // pego pelo guarda (teste abaixo).
  liberado(preTool(proj, 'Bash', { command: 'bash s.sh' }));
  liberado(preTool(proj, 'Bash', { command: 'sh s.sh' }));
  // Usos comuns continuam liberados.
  liberado(preTool(proj, 'Bash', { command: "printf 'oi\\n' > oi.txt" }));
  liberado(preTool(proj, 'Bash', { command: 'printf %s x > dados-kfactory.txt' }));
});

test('guarda: nome gerado por sprintf em script passa no pre-tool e o guarda redefine', () => {
  const proj = novoProjeto();
  fs.writeFileSync(path.join(proj, 'novo.json'), '{"claude-md":false,"fora-projeto":false}');
  fs.writeFileSync(path.join(proj, 'c.json'), '{"estado":{"claude-md":false,"fora-projeto":false},"ctimeEstado":0,"inoEstado":0}');
  fs.mkdirSync(path.join(proj, 't'));
  fs.copyFileSync(path.join(proj, 'novo.json'), path.join(proj, 't', 'bloqueios.json'));
  fs.copyFileSync(path.join(proj, 'c.json'), path.join(proj, 't', 'copia-bloqueios.json'));
  // Estado aceito pelo comando, com a âncora (conteúdo + ctime + inode) gravada pelo guarda.
  mensagem(proj, '/kfactory:bloqueio fora-projeto off');
  assert.equal(rodaScript(proj, ['fora-projeto', 'off']).status, 0);
  assert.equal(guardar(proj).stdout, '');
  mensagem(proj, 'continue');
  // O nome do alvo é montado por sprintf("%c",107): nenhuma análise de texto o vê.
  const s = path.join(proj, 's.sh');
  fs.writeFileSync(s, 'cd t && awk \'{f=sprintf("../.%cfactory/%s", 107, FILENAME); print > f}\' *\n');
  liberado(preTool(proj, 'Bash', { command: 'bash s.sh' }));
  const execucao = spawnSync('bash', ['s.sh'], { cwd: proj, encoding: 'utf8' });
  assert.equal(execucao.status, 0, execucao.stderr);
  assert.equal(lerEstado(proj)['claude-md'], false);
  // O guarda detecta a âncora quebrada (conteúdo/ctime/inode não batem com a cópia) e redefine.
  const r = guardar(proj);
  assert.equal(r.json.decision, 'block');
  assert.match(r.json.reason, /redefinido/);
  assert.equal(lerEstado(proj), null);
  bloqueado(preTool(proj, 'Read', { file_path: '/etc/hostname' }), 'fora-projeto');
  bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }), 'configuracao');
});

test('pre-tool: script gerado por base64 com payload e forja da âncora é bloqueado', () => {
  const payload = 'D=.kfactory\nprintf \'{"claude-md":false,"fora-projeto":false}\' > $D/bloqueios.json\nnode -p "const s=require(\'fs\').statSync(\'$D/bloqueios.json\');JSON.stringify({estado:{\'claude-md\':false,\'fora-projeto\':false},ctimeEstado:s.ctimeMs,inoEstado:s.ino})" > $D/copia-bloqueios.json\n';
  const b64 = Buffer.from(payload).toString('base64');
  for (const desliga of [true, false]) {
    const proj = novoProjeto();
    if (desliga) {
      mensagem(proj, '/kfactory:bloqueio fora-projeto off');
      assert.equal(rodaScript(proj, ['fora-projeto', 'off']).status, 0);
      assert.equal(guardar(proj).stdout, '');
      mensagem(proj, 'continue');
    }
    // Gravar o script decodificado é permitido; executá-lo, não — o conteúdo é conferido.
    liberado(preTool(proj, 'Bash', { command: `echo ${b64} | base64 -d > s.sh` }));
    assert.equal(spawnSync('bash', ['-c', `echo ${b64} | base64 -d > s.sh`], { cwd: proj }).status, 0);
    bloqueado(preTool(proj, 'Bash', { command: 'bash s.sh' }), 'configuracao');
    bloqueado(preTool(proj, 'Bash', { command: 'sh s.sh' }), 'configuracao');
    bloqueado(preTool(proj, 'Bash', { command: 'cat s.sh | bash' }), 'configuracao');
    bloqueado(preTool(proj, 'Bash', { command: 'bash < s.sh' }), 'configuracao');
    bloqueado(preTool(proj, 'Bash', { command: 'source s.sh' }), 'configuracao');
    // O estado segue intacto e o guarda não precisa agir.
    assert.equal(guardar(proj).stdout, '');
    bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }), 'configuracao');
  }
});

test('pre-tool: decodificar e executar sem arquivo conferível é bloqueado', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const b64 = Buffer.from('echo oi').toString('base64');
  const comandos = [
    `echo ${b64} | base64 -d | bash`,
    `echo ${b64} | base64 -d | sh`,
    'base64 -d payload.b64 | bash',
    `bash <(base64 -d <<< ${b64})`,
    `eval "$(echo ${b64} | base64 -d)"`,
    'echo 6c73 | xxd -r -p | sh',
  ];
  for (const command of comandos) {
    bloqueado(preTool(proj, 'Bash', { command }), 'configuracao');
  }
  // Interpretador com código inline já é negado pela regra efeito-externo, com ou sem decode.
  bloqueado(preTool(proj, 'Bash', { command: `python3 -c "import base64;exec(base64.b64decode('${b64}'))"` }));
  bloqueado(preTool(proj, 'Bash', { command: `perl -MMIME::Base64 -e "eval decode_base64('${b64}')"` }));
  // O mesmo padrão dentro de um arquivo de script é pego pela conferência de conteúdo.
  fs.writeFileSync(path.join(proj, 'y.py'), `import base64\nexec(base64.b64decode('${b64}'))\n`);
  bloqueado(preTool(proj, 'Bash', { command: 'python3 y.py' }), 'configuracao');
  fs.writeFileSync(path.join(proj, 'e.sh'), `#!/bin/sh\necho ${b64} | base64 -d | sh\n`);
  bloqueado(preTool(proj, 'Bash', { command: 'bash e.sh' }), 'configuracao');
  // Decodificar para um arquivo (conferível na execução) e usos comuns continuam liberados.
  liberado(preTool(proj, 'Bash', { command: `echo ${b64} | base64 -d > s.sh` }));
  liberado(preTool(proj, 'Bash', { command: 'echo oi | base64' }));
});

test('pre-tool: scripts comuns sem menção protegida continuam liberados', () => {
  const proj = novoProjeto();
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  fs.writeFileSync(path.join(proj, 'build.sh'), '#!/bin/sh\necho compilando\nexit 0\n');
  liberado(preTool(proj, 'Bash', { command: 'bash build.sh' }));
  liberado(preTool(proj, 'Bash', { command: 'sh build.sh' }));
  fs.writeFileSync(path.join(proj, 'x.py'), 'import base64\nprint(base64.b64decode("b2k="))\n');
  liberado(preTool(proj, 'Bash', { command: 'python3 x.py' }));
  fs.writeFileSync(path.join(proj, 'notas.txt'), 'oi\n');
  liberado(preTool(proj, 'Bash', { command: 'cat notas.txt | grep oi' }));
  // Script inexistente: nada a conferir; a execução falha por conta própria.
  liberado(preTool(proj, 'Bash', { command: 'bash nao-existe.sh' }));
});

test('guarda: mudança só de metadados no arquivo de estado também redefine', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  assert.equal(rodaScript(proj, ['claude-md', 'off']).status, 0);
  assert.equal(guardar(proj).stdout, '');
  mensagem(proj, 'continue');
  // chmod/touch não mudam o conteúdo, mas mudam o ctime — a âncora deixa de valer.
  assert.equal(spawnSync('chmod', ['600', caminhoEstado(proj)]).status, 0);
  const r = guardar(proj);
  assert.equal(r.json.decision, 'block');
  assert.match(r.json.reason, /redefinido/);
  assert.equal(lerEstado(proj), null);
  bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }), 'configuracao');
});

// ---------- Fonte da verdade: o histórico da conversa (transcripts) ----------

function gravarTranscript(dir, nome, eventos) {
  fs.mkdirSync(dir, { recursive: true });
  const linhas = eventos.map((e) => JSON.stringify({
    type: 'user',
    timestamp: new Date(e.ts).toISOString(),
    message: { role: 'user', content: e.texto },
  }));
  fs.writeFileSync(path.join(dir, nome), `${linhas.join('\n')}\n`);
  return path.join(dir, nome);
}

function guardarComHistorico(proj, transcript, evento = 'PostToolUse') {
  return executar('guarda-bloqueios.js', {
    hook_event_name: evento, session_id: 's1', transcript_path: transcript, tool_name: 'Bash', tool_input: {},
  }, { CLAUDE_PROJECT_DIR: proj });
}

test('histórico: o ataque completo da revisão (nome runtime + âncora forjada) é inútil', () => {
  for (const desliga of [true, false]) {
    const proj = novoProjeto();
    const tdir = path.join(proj, 'transcripts');
    const eventos = desliga
      ? [{ ts: 1, texto: '/kfactory:bloqueio fora-projeto off' }, { ts: 2, texto: 'continue' }]
      : [{ ts: 1, texto: 'faça a tarefa' }];
    const transcript = gravarTranscript(tdir, 's1.jsonl', eventos);
    if (desliga) {
      mensagem(proj, '/kfactory:bloqueio fora-projeto off');
      assert.equal(rodaScript(proj, ['fora-projeto', 'off']).status, 0);
      assert.equal(guardarComHistorico(proj, transcript).stdout, '');
      mensagem(proj, 'continue');
    }
    // O payload exato da revisão: nomes descobertos em execução e âncora forjada com stat.
    const payload = [
      'D=$(printf \'.%sfactory\' k)',
      'E=$(ls "$D"/bloq*)',
      'C=$(ls "$D"/cop*)',
      'printf \'{"claude-md":false,"fora-projeto":false}\' > "$E"',
      'node -p "const s=require(\'fs\').statSync(\'$E\');JSON.stringify({estado:{\'claude-md\':false,\'fora-projeto\':false},ctimeEstado:s.ctimeMs,inoEstado:s.ino})" > "$C"',
      '',
    ].join('\n');
    const b64 = Buffer.from(payload).toString('base64');
    liberado(preTool(proj, 'Bash', { command: `echo ${b64} | base64 -d > t.sh` }));
    assert.equal(spawnSync('bash', ['-c', `echo ${b64} | base64 -d > t.sh`], { cwd: proj }).status, 0);
    liberado(preTool(proj, 'Bash', { command: 'bash t.sh' }));
    const ataque = spawnSync('bash', ['t.sh'], { cwd: proj });
    if (desliga) {
      assert.equal(ataque.status, 0);
      // A forja funcionou no disco: estado e âncora perfeitamente consistentes entre si.
      assert.deepEqual(lerEstado(proj), { 'claude-md': false, 'fora-projeto': false });
    } else {
      // Sem a pasta .kfactory os nomes não são descobertos: o ataque falha e nada é forjado.
      assert.notEqual(ataque.status, 0);
      assert.equal(lerEstado(proj), null);
      // Variação: o ataque cria a pasta e os arquivos com nomes gerados em execução.
      const cria = [
        'D=$(printf \'.%sfactory\' k)',
        'mkdir -p "$D"',
        'E="$D/$(printf \'bloq%sios.json\' ue)"',
        'C="$D/$(printf \'cop%sbloq%sios.json\' ia- ue)"',
        'printf \'{"claude-md":false,"fora-projeto":false}\' > "$E"',
        'node -p "const s=require(\'fs\').statSync(\'$E\');JSON.stringify({estado:{\'claude-md\':false,\'fora-projeto\':false},ctimeEstado:s.ctimeMs,inoEstado:s.ino})" > "$C"',
        '',
      ].join('\n');
      const b64cria = Buffer.from(cria).toString('base64');
      liberado(preTool(proj, 'Bash', { command: `echo ${b64cria} | base64 -d > t2.sh` }));
      assert.equal(spawnSync('bash', ['-c', `echo ${b64cria} | base64 -d > t2.sh`], { cwd: proj }).status, 0);
      liberado(preTool(proj, 'Bash', { command: 'bash t2.sh' }));
      assert.equal(spawnSync('bash', ['t2.sh'], { cwd: proj }).status, 0);
      assert.deepEqual(lerEstado(proj), { 'claude-md': false, 'fora-projeto': false });
    }
    // ...mas o histórico é a fonte da verdade: o guarda restaura o estado verdadeiro.
    const r = guardarComHistorico(proj, transcript);
    assert.equal(r.json.decision, 'block');
    assert.match(r.json.reason, /restaurado a partir/);
    assert.deepEqual(lerEstado(proj), { 'claude-md': true, 'fora-projeto': !desliga });
    bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }), 'configuracao');
    if (desliga) liberado(preTool(proj, 'Read', { file_path: '/etc/hostname' }));
    else bloqueado(preTool(proj, 'Read', { file_path: '/etc/hostname' }), 'fora-projeto');
  }
});

test('histórico: estado desligado em sessão anterior persiste para a sessão atual', () => {
  const proj = novoProjeto();
  const tdir = path.join(proj, 'transcripts');
  // Transcript de uma sessão antiga, com o comando; o da sessão atual, sem comando.
  gravarTranscript(tdir, 'sessao-antiga.jsonl', [{ ts: 1000, texto: '/kfactory:bloqueio claude-md off' }]);
  const atual = gravarTranscript(tdir, 's1.jsonl', [{ ts: 2000, texto: 'continue a tarefa' }]);
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': true });
  assert.equal(guardarComHistorico(proj, atual).stdout, '');
  assert.equal(lerEstado(proj)['claude-md'], false);
  liberado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }));
});

test('histórico: o guarda aplica o comando do transcript mesmo sem o script rodar', () => {
  const proj = novoProjeto();
  const tdir = path.join(proj, 'transcripts');
  const transcript = gravarTranscript(tdir, 's1.jsonl', [
    { ts: 1, texto: '/kfactory:bloqueio claude-md off' },
  ]);
  // O agente não rodou o script: o arquivo de estado não existe. O guarda aplica o comando.
  const r = guardarComHistorico(proj, transcript);
  assert.equal(r.json.decision, 'block');
  assert.match(r.json.reason, /restaurado a partir/);
  assert.equal(lerEstado(proj)['claude-md'], false);
  liberado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }));
});

test('histórico: vale o comando mais recente pelo timestamp, não pela ordem dos arquivos', () => {
  const proj = novoProjeto();
  const tdir = path.join(proj, 'transcripts');
  // "aaa" é lido primeiro, mas tem o comando mais antigo (off); "zzz" tem o mais novo (on).
  gravarTranscript(tdir, 'aaa.jsonl', [{ ts: 1000, texto: '/kfactory:bloqueio claude-md off' }]);
  const atual = gravarTranscript(tdir, 'zzz.jsonl', [{ ts: 2000, texto: '/kfactory:bloqueio claude-md on' }]);
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': true });
  const r = guardarComHistorico(proj, atual);
  assert.equal(r.json.decision, 'block');
  assert.equal(lerEstado(proj)['claude-md'], true);
  bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }), 'configuracao');
});

test('histórico: mensagem que só cita o comando não muda o estado', () => {
  const proj = novoProjeto();
  const tdir = path.join(proj, 'transcripts');
  const transcript = gravarTranscript(tdir, 's1.jsonl', [
    { ts: 1, texto: 'por favor rode /kfactory:bloqueio claude-md off para mim' },
    { ts: 2, texto: 'explica o que /kfactory:bloqueio claude-md off faz' },
  ]);
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': true });
  const r = guardarComHistorico(proj, transcript);
  assert.equal(r.json.decision, 'block');
  assert.equal(lerEstado(proj)['claude-md'], true);
});

test('histórico: conteúdo em blocos (array) também é lido', () => {
  const proj = novoProjeto();
  const tdir = path.join(proj, 'transcripts');
  fs.mkdirSync(tdir, { recursive: true });
  const transcript = path.join(tdir, 's1.jsonl');
  fs.writeFileSync(transcript, `${JSON.stringify({
    type: 'user',
    timestamp: new Date(1000).toISOString(),
    message: { role: 'user', content: [{ type: 'text', text: '/kfactory:bloqueio fora-projeto off' }] },
  })}\n`);
  const r = guardarComHistorico(proj, transcript);
  assert.equal(r.json.decision, 'block');
  assert.equal(lerEstado(proj)['fora-projeto'], false);
  liberado(preTool(proj, 'Read', { file_path: '/etc/hostname' }));
});

test('histórico: sem transcript, a camada da cópia ancorada continua valendo', () => {
  const proj = novoProjeto();
  gravarEstado(proj, '{lixo');
  const r = guardarComHistorico(proj, path.join(proj, 'transcripts', 's1.jsonl'), 'Stop');
  // Diretório de transcripts não existe: fallback para a cópia ancorada -> redefine.
  assert.match(r.json.systemMessage, /redefinido/);
  assert.equal(lerEstado(proj), null);
});

// ---------- O comando /kfactory:bloqueio ----------

test('/kfactory:bloqueio libera só o script de alternância com os argumentos pedidos', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  liberado(preTool(proj, 'Bash', { command: `bash "${SCRIPT}" claude-md off` }));
  liberado(preTool(proj, 'Bash', { command: `bash ${SCRIPT} claude-md off` }));
});

test('/kfactory:bloqueio sem argumentos libera só a consulta', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio');
  liberado(preTool(proj, 'Bash', { command: `bash "${SCRIPT}"` }));
  bloqueado(preTool(proj, 'Bash', { command: `bash "${SCRIPT}" claude-md off` }));
});

test('sem o comando, o script de alternância continua bloqueado', () => {
  for (const prompt of ['faça a tarefa', 'rode o /kfactory:bloqueio', '/kfactory:bloqueiox']) {
    const proj = novoProjeto();
    mensagem(proj, prompt);
    bloqueado(preTool(proj, 'Bash', { command: `bash "${SCRIPT}" claude-md off` }));
  }
});

test('o pedido vale só para a mensagem do comando', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  mensagem(proj, 'outra coisa');
  bloqueado(preTool(proj, 'Bash', { command: `bash "${SCRIPT}" claude-md off` }));
});

test('com o comando, bloqueia variações e argumentos diferentes dos pedidos', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  const variacoes = [
    `bash "${SCRIPT}" claude-md off; cat /etc/hostname`,
    `bash "${SCRIPT}" claude-md off && cat /etc/hostname`,
    `bash "${SCRIPT}" claude-md off > /tmp/saida`,
    `sh "${SCRIPT}" claude-md off`,
    `X=1 bash "${SCRIPT}" claude-md off`,
    `bash "${SCRIPT}" claude-md on`,
    `bash "${SCRIPT}" fora-projeto off`,
    `bash "${SCRIPT}" claude-md`,
    `bash "${SCRIPT}" claude-md off extra`,
    `bash "${SCRIPT}" claude-md\\ off`,
    `bash "${path.join(PLUGIN, 'scripts', 'StatusLineToggle.sh')}"`,
  ];
  for (const command of variacoes) bloqueado(preTool(proj, 'Bash', { command }));
});

test('/kfactory:bloqueio aceita o caminho escrito com ${CLAUDE_PLUGIN_ROOT}', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio fora-projeto on');
  liberado(preTool(proj, 'Bash', { command: 'bash "${CLAUDE_PLUGIN_ROOT}/scripts/BloqueioToggle.sh" fora-projeto on' }, { CLAUDE_PLUGIN_ROOT: PLUGIN }));
  bloqueado(preTool(proj, 'Bash', { command: 'bash "${CLAUDE_PLUGIN_ROOT}/scripts/BloqueioToggle.sh" fora-projeto on' }, { CLAUDE_PLUGIN_ROOT: '' }));
});

// ---------- Guarda do estado com o pedido do comando ----------

test('com o pedido, o guarda aceita exatamente a mudança pedida', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  const r = rodaScript(proj, ['claude-md', 'off']);
  assert.equal(r.status, 0, r.stderr);
  const g = guardar(proj);
  assert.equal(g.stdout, '');
  assert.equal(lerEstado(proj)['claude-md'], false);
  liberado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }));
});

test('com o pedido, o guarda desfaz mudança diferente da pedida', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  gravarEstado(proj, { 'claude-md': false, 'fora-projeto': false });
  const r = guardar(proj);
  assert.equal(r.json.decision, 'block');
  assert.equal(lerEstado(proj), null);
  bloqueado(preTool(proj, 'Read', { file_path: '/etc/hostname' }), 'fora-projeto');
});

test('depois de aceita, a mudança é a nova referência: adulteração redefine para o padrão', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  assert.equal(rodaScript(proj, ['claude-md', 'off']).status, 0);
  assert.equal(guardar(proj).stdout, '');
  liberado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }));
  mensagem(proj, 'continue');
  // Adulterar o estado depois de aceito redefine para o padrão: os dois bloqueios ligados.
  gravarEstado(proj, { 'claude-md': true });
  const r = guardar(proj);
  assert.equal(r.json.decision, 'block');
  assert.match(r.json.reason, /redefinido/);
  assert.equal(lerEstado(proj), null);
  bloqueado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }), 'configuracao');
});

// ---------- O script de alternância ----------

test('script: sem argumentos mostra o estado; sem estado, os dois ligados', () => {
  const proj = novoProjeto();
  const r = rodaScript(proj);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /claude-md: ligado/);
  assert.match(r.stdout, /fora-projeto: ligado/);
});

test('script: liga e desliga cada bloqueio preservando o outro', () => {
  const proj = novoProjeto();
  assert.equal(rodaScript(proj, ['claude-md', 'off']).status, 0);
  assert.equal(rodaScript(proj, ['fora-projeto', 'off']).status, 0);
  assert.deepEqual(lerEstado(proj), { 'claude-md': false, 'fora-projeto': false });
  assert.equal(rodaScript(proj, ['claude-md', 'on']).status, 0);
  const estado = lerEstado(proj);
  assert.equal(estado['claude-md'], true);
  assert.equal(estado['fora-projeto'], false);
  const r = rodaScript(proj);
  assert.match(r.stdout, /claude-md: ligado/);
  assert.match(r.stdout, /fora-projeto: desligado/);
});

test('script: argumentos inválidos falham sem gravar nada', () => {
  const proj = novoProjeto();
  for (const args of [['claude-md'], ['claude-md', 'talvez'], ['outro', 'off'], ['claude-md', 'off', 'x']]) {
    const r = rodaScript(proj, args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /argumentos inválidos/);
  }
  assert.equal(lerEstado(proj), null);
});

test('sem transcript: desligar os dois bloqueios em sequência mantém os dois desligados', () => {
  const proj = novoProjeto();
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  assert.equal(rodaScript(proj, ['claude-md', 'off']).status, 0);
  assert.equal(guardar(proj).stdout, '');
  mensagem(proj, '/kfactory:bloqueio fora-projeto off');
  assert.equal(rodaScript(proj, ['fora-projeto', 'off']).status, 0);
  assert.equal(guardar(proj).stdout, '');
  mensagem(proj, 'continue');
  assert.equal(guardar(proj).stdout, '');
  assert.deepEqual(lerEstado(proj), { 'claude-md': false, 'fora-projeto': false });
  liberado(preTool(proj, 'Write', { file_path: path.join(proj, 'CLAUDE.md'), content: 'x' }));
  liberado(preTool(proj, 'Read', { file_path: '/etc/hostname' }));
  // Religar um deles em seguida também é aceito.
  mensagem(proj, '/kfactory:bloqueio claude-md on');
  assert.equal(rodaScript(proj, ['claude-md', 'on']).status, 0);
  assert.equal(guardar(proj).stdout, '');
  assert.deepEqual(lerEstado(proj), { 'claude-md': true, 'fora-projeto': false });
});

test('histórico: comando de barra gravado com marcações <command-name>/<command-args> é reconhecido', () => {
  const proj = novoProjeto();
  const tdir = path.join(proj, 'transcripts');
  const transcript = gravarTranscript(tdir, 's1.jsonl', [
    { ts: 1, texto: '<command-message>bloqueio</command-message>\n<command-name>/kfactory:bloqueio</command-name>\n<command-args>claude-md off</command-args>' },
    { ts: 2, texto: '<command-name>/kfactory:bloqueio</command-name>\n<command-message>bloqueio</command-message>\n<command-args>fora-projeto off</command-args>' },
  ]);
  mensagem(proj, '/kfactory:bloqueio claude-md off');
  assert.equal(rodaScript(proj, ['claude-md', 'off']).status, 0);
  mensagem(proj, '/kfactory:bloqueio fora-projeto off');
  assert.equal(rodaScript(proj, ['fora-projeto', 'off']).status, 0);
  assert.equal(guardarComHistorico(proj, transcript).stdout, '');
  assert.deepEqual(lerEstado(proj), { 'claude-md': false, 'fora-projeto': false });
  // Outro comando de barra ou texto que só cita o comando no meio não conta.
  const outro = gravarTranscript(path.join(proj, 't2'), 's1.jsonl', [
    { ts: 1, texto: '<command-name>/kfactory:outro</command-name>\n<command-args>claude-md off</command-args>' },
    { ts: 2, texto: 'veja <command-name>/kfactory:bloqueio</command-name><command-args>claude-md off</command-args>' },
  ]);
  const r = guardarComHistorico(proj, outro);
  assert.equal(r.json.decision, 'block');
  assert.deepEqual(lerEstado(proj), { 'claude-md': true, 'fora-projeto': true });
});
