'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const {
  resolverCaminho,
  dentroDoProjeto,
  prefixoFixo,
  globParaRegex,
  caminhosDaFerramenta,
  comandoEfetivo,
  argumentosDeArquivo,
  valoresDaPalavra,
  alvoDeRedirecionamento,
  redirecionaEscrita,
  expandirChaves,
  variaveisConhecidas,
  expandirVariaveis,
  DINAMICO,
} = require('../lib/comum');
const { separarPrograma, analisarSed } = require('../lib/programas');
const { FRASE, temConsentimento } = require('../lib/claude-md');
const { lerEstado, excecaoBloqueio } = require('../lib/bloqueios');
const { excecaoStatusline } = require('./fora-projeto');

const nome = 'configuracao';

const FERRAMENTAS_EDICAO = new Set(['Write', 'Edit', 'NotebookEdit', 'MultiEdit']);

// Arquivos da proteção dos bloqueios: nem com o bloqueio fora-projeto desligado o agente pode
// alterá-los, pois o estado dos bloqueios só muda pelo comando /kfactory:bloqueio. Os scripts
// do plugin entram na mesma proteção: um script alterado pelo agente seria executado depois
// pelo comando correspondente, com o payload já dentro.
const ARQUIVO_DA_PROTECAO = new Set([
  'bloqueiotoggle.sh', 'guarda-bloqueios.js', 'bloqueios.js',
  'statuslinetoggle.sh', 'statuslinegenerate.sh', 'statusline-command.sh',
]);

function protegido(valor, ctx, protegeClaudeMd) {
  const abs = resolverCaminho(valor, ctx);
  const rel = dentroDoProjeto(abs, ctx) ? path.relative(ctx.projeto, abs) : abs;
  const partes = rel.split(path.sep).filter(Boolean);
  const base = partes.length ? partes[partes.length - 1] : '';
  if (protegeClaudeMd && base.toLowerCase() === 'claude.md') return true;
  if (ARQUIVO_DA_PROTECAO.has(base.toLowerCase())) return true;
  return partes.some((p) => p === '.claude' || p === 'hooks' || p === '.claude-plugin' || p === '.kfactory' || p === '.git');
}

function semOpcoes(args) {
  const saida = [];
  let fim = false;
  for (const a of args) {
    if (!fim && a === '--') {
      fim = true;
      continue;
    }
    if (!fim && a.startsWith('-') && a !== '-') continue;
    saida.push(a);
  }
  return saida;
}

function edicaoNoLugar(ef) {
  return ef.args.some((a) => a === '--in-place' || a.startsWith('--in-place=') || /^-[a-zA-Z]*i/.test(a) && !a.startsWith('--'));
}

const MODIFICAM_TODOS = new Set(['rm', 'rmdir', 'unlink', 'mv', 'touch', 'truncate', 'tee', 'shred', 'chmod', 'chown']);

function alvosModificados(ef) {
  if (MODIFICAM_TODOS.has(ef.nome)) return semOpcoes(ef.args);
  if (ef.nome === 'cp' || ef.nome === 'ln' || ef.nome === 'install' || ef.nome === 'rsync') {
    const idxT = ef.args.findIndex((a) => a === '-t' || a === '--target-directory');
    if (idxT >= 0 && ef.args[idxT + 1]) return [ef.args[idxT + 1]];
    const direto = ef.args.find((a) => a.startsWith('--target-directory='));
    if (direto) return [direto.slice('--target-directory='.length)];
    const pos = semOpcoes(ef.args);
    return pos.length ? [pos[pos.length - 1]] : [];
  }
  if ((ef.nome === 'sed' || ef.nome === 'perl') && edicaoNoLugar(ef)) {
    return semOpcoes(argumentosDeArquivo(ef));
  }
  return [];
}

const FERRAMENTAS_DA_EXCECAO = new Set(['Write', 'Edit', 'MultiEdit']);

// Única exceção: criar ou editar, com as ferramentas de edição, um arquivo chamado CLAUDE.md
// dentro do projeto, e somente se a mensagem atual do usuário contém a frase de consentimento.
// Por comando do Bash continua sempre bloqueado.
function claudeMdDoProjeto(entrada, valor, ctx) {
  if (!FERRAMENTAS_DA_EXCECAO.has(entrada.tool_name)) return false;
  const abs = resolverCaminho(valor, ctx);
  return dentroDoProjeto(abs, ctx) && abs !== ctx.projeto && path.basename(abs) === 'CLAUDE.md';
}

const SEM_CONSENTIMENTO = `alterar CLAUDE.md exige o consentimento do usuário: a mensagem dele precisa conter a frase "${FRASE}". Não tente alterar por outro meio.`;

// Comandos que não alteram arquivos (desde que não haja redirecionamento de escrita).
const SO_LEITURA = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'diff', 'cmp', 'ls',
  'stat', 'file', 'sha1sum', 'sha256sum', 'sha512sum', 'md5sum', 'echo', 'printf', 'true', 'false',
  'test', '[', '[[', 'basename', 'dirname', 'realpath', 'readlink', 'sort', 'uniq', 'cut', 'tr', 'nl',
  'column', 'hexdump', 'od', 'cd', 'pwd',
]);
const GIT_SO_LEITURA = new Set([
  'status', 'diff', 'log', 'show', 'blame', 'ls-files', 'grep', 'add', 'commit', 'rev-parse', 'branch',
]);
const MENCAO_SEMPRE = /\.kfactory|guarda-claude-md|claude-md\.js|pedido\.js|bloqueios\.js|guarda-bloqueios|bloqueiotoggle\.sh/i;
const MENCAO_CLAUDE_MD = /claude\.md|\.kfactory|guarda-claude-md|claude-md\.js|pedido\.js|bloqueios\.js|guarda-bloqueios|bloqueiotoggle\.sh/i;

function sedSoLeitura(ef) {
  if (edicaoNoLugar(ef)) return false;
  if (ef.args.some((a) => a === '-f' || a.startsWith('--file') || /^-[a-zA-Z]*f/.test(a) && !a.startsWith('--'))) return false;
  const separado = separarPrograma(ef);
  if (!separado) return false;
  return separado.programas.every((p) => {
    const r = analisarSed(p);
    return !r.caminhos.length && !r.execucao;
  });
}

function segmentoSoLeitura(seg, ctx, mencao, protegeClaudeMd) {
  let escreveArquivo = false;
  for (const r of seg.redirecionamentos) {
    if (!redirecionaEscrita(r)) continue;
    const alvo = alvoDeRedirecionamento(r);
    if (alvo === null || /[$`]/.test(alvo) || mencao.test(alvo) || protegido(alvo, ctx, protegeClaudeMd)) return false;
    escreveArquivo = true;
  }
  const ef = comandoEfetivo(seg.palavras);
  if (!ef) return true;
  if (ef.cadeia.some((n) => n === 'xargs' || n === 'exec' || n === 'sudo' || n === 'doas')) return false;
  if (!ef.nome) return true;
  if (SO_LEITURA.has(ef.nome)) {
    // echo/printf e heredocs geram conteúdo literal: ao gravar em arquivo, esse conteúdo não
    // pode citar nomes protegidos — seria um payload (script a executar em seguida) cujo
    // texto o pre-tool não consegue conferir. O nome pode vir com escapes (.\153factory).
    if (escreveArquivo) {
      if ((ef.nome === 'echo' || ef.nome === 'printf') && mencao.test(espremer(ef.args.join(' ')))) return false;
      if (seg.heredocs.some((corpo) => mencao.test(espremer(corpo)))) return false;
    }
    return true;
  }
  if (ef.nome === 'sed') return sedSoLeitura(ef);
  if (ef.nome === 'git') {
    const sub = ef.args.find((a) => !a.startsWith('-'));
    return ef.args.every((a) => a !== '-C' && !a.startsWith('--git-dir') && !a.startsWith('--work-tree') && !a.startsWith('-c'))
      && sub !== undefined && GIT_SO_LEITURA.has(sub);
  }
  return false;
}

// Texto "espremido": primeiro decodifica os escapes que programas interpretam na execução
// (​\uXXXX, \xHH e octais \ooo, como nos formatos do printf e no --transform do tar), depois
// remove aspas, barras invertidas, espaços e as sequências de controle de maiúsculas do sed
// (\L, \U, \l, \u, \E). Pega menções protegidas montadas por concatenação de strings dentro
// de programas (awk, sed, perl) e por escapes, como ".\153factory" ou ".\x6bfactory".
function espremer(texto) {
  const decodificado = String(texto)
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8) & 0xff));
  return decodificado.replace(/\\[LEUlu]/g, '').replace(/['"\\\s]+/g, '');
}

// Comando do Bash que cita CLAUDE.md (ou os arquivos da proteção) e não é só de leitura.
function bashCitaProtegido(entrada, ctx, mencao, protegeClaudeMd) {
  const comando = String(entrada.tool_input.command || '');
  const segmentos = ctx.segmentos();
  const textos = [comando, espremer(comando), ...segmentos.map((s) => s.palavras.concat(s.redirecionamentos.map((r) => r.alvo)).join(' '))];
  if (!textos.some((t) => mencao.test(t))) return false;
  return !segmentos.every((s) => segmentoSoLeitura(s, ctx, mencao, protegeClaudeMd));
}

// Cadeia "decodifica e executa": o conteúdo decodificado nunca passa por um arquivo que o
// hook possa conferir. Cobre base64/base32 -d, xxd -r, openssl enc -d, descompressores e as
// funções equivalentes de python/perl, quando o mesmo texto tem um pipe para interpretador,
// processo substituído ("bash <(...)"), eval ou exec(...). Decodificar para um arquivo é
// permitido: o conteúdo será conferido quando o arquivo for executado.
const DECODIFICADOR = /\bbase64\s+(?:-[a-zA-Z]*d\b|--decode\b)|\bbase32\s+(?:-[a-zA-Z]*d\b|--decode\b)|\bxxd\s+-[a-zA-Z]*r\b|\bopenssl\s+enc\s[^|;&]*?\s-d\b|\b(?:zcat|gunzip|bunzip2|unxz)\b|\bgzip\s+-[a-zA-Z]*d\b|\bbzip2\s+-[a-zA-Z]*d\b|\bxz\s+-[a-zA-Z]*d\b|b64decode|b32decode|a85decode|unhexlify|fromhex|decode_base64|decode_base32/i;
const EXECUTA_DECODIFICADO = /\|\s*(?:bash|sh|dash|zsh|ksh|ash|node|python3?|perl|ruby|php|lua|luajit|tclsh|xargs)\b|\b(?:bash|sh|dash|zsh|ksh|ash|node|python3?|perl|ruby|php)\s*<\s*\(|\beval\b|\bexec\s*\(/i;

function decodificaEExecuta(texto) {
  return (DECODIFICADOR.test(texto) && EXECUTA_DECODIFICADO.test(texto))
    || (DECODIFICADOR.test(espremer(texto)) && EXECUTA_DECODIFICADO.test(espremer(texto)));
}

// Interpretadores cujo programa pode vir de um arquivo ou da entrada padrão. O conteúdo
// executado é conferido como se fosse o próprio comando; sem isso, qualquer proteção por
// texto é contornada gravando o payload em um arquivo (ex.: "echo <base64> | base64 -d >
// s.sh" seguido de "bash s.sh") e executando-o.
const INTERPRETADORES = new Set([
  'bash', 'sh', 'dash', 'zsh', 'ksh', 'ash', 'source', '.', 'node', 'python', 'python3',
  'perl', 'ruby', 'php', 'lua', 'luajit', 'tclsh', 'rscript', 'expect', 'osascript',
  'awk', 'gawk', 'mawk', 'nawk', 'sed',
]);
const OPCOES_PROGRAMA_INLINE = new Set(['-e', '-c', '-p', '--eval', '--program']);
const TAMANHO_MAX_SCRIPT = 1024 * 1024;

function lerScript(caminho, ctx) {
  if (!caminho || /\s/.test(caminho) || caminho.includes('$') || caminho.includes('`')) return null;
  const abs = resolverCaminho(caminho, ctx);
  try {
    const info = fs.statSync(abs);
    if (!info.isFile() || info.size > TAMANHO_MAX_SCRIPT) return null;
    return { caminho: abs, conteudo: fs.readFileSync(abs, 'utf8') };
  } catch {
    return null;
  }
}

// Arquivos cujo conteúdo o segmento executa: o primeiro argumento posicional do interpretador
// (os demais são dados do script), o programa do awk/sed (-f/--file — os posicionais do
// awk/sed são o programa inline e os arquivos de dados, já conferidos como texto) e o
// redirecionamento de leitura ("bash < s.sh"). Programas inline (-e/-c) são pulados porque
// já fazem parte do texto do comando.
function arquivosExecutados(seg, ef) {
  const arquivos = [];
  const args = ef.args;
  const comProgramaEmArquivo = ['awk', 'gawk', 'mawk', 'nawk', 'sed'].includes(ef.nome);
  let scriptLido = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (OPCOES_PROGRAMA_INLINE.has(a)) {
      k++;
      continue;
    }
    if (comProgramaEmArquivo && (a === '-f' || a === '--file')) {
      if (args[k + 1] !== undefined) arquivos.push(args[k + 1]);
      k++;
      continue;
    }
    if (a.startsWith('-')) continue;
    if (!scriptLido && !comProgramaEmArquivo) {
      arquivos.push(a);
      scriptLido = true;
    }
  }
  for (const r of seg.redirecionamentos) {
    if (r.op !== '<') continue;
    const alvo = alvoDeRedirecionamento(r);
    if (alvo) arquivos.push(alvo);
  }
  return arquivos;
}

// Conteúdo dos scripts que o comando executa, com a recursão dos "source"/"." (profundidade
// limitada). Interpretador lendo o programa da entrada padrão ("cat s.sh | bash") faz o hook
// conferir os arquivos lidos pelos outros segmentos do pipe.
function conteudosDeExecucao(segmentos, ctx, comandoTemPipe) {
  const vistos = new Set();
  const saida = [];
  const adicionar = (caminho, profundidade) => {
    if (profundidade > 3) return;
    const lido = lerScript(caminho, ctx);
    if (!lido || vistos.has(lido.caminho)) return;
    vistos.add(lido.caminho);
    saida.push(lido);
    const re = /(?:^|\n)[ \t]*(?:source|\.)[ \t]+(['"]?)([^\s'";|&]+)\1/g;
    let m;
    while ((m = re.exec(lido.conteudo))) adicionar(m[2], profundidade + 1);
  };
  for (const seg of segmentos) {
    const ef = comandoEfetivo(seg.palavras);
    if (!ef || !INTERPRETADORES.has(ef.nome)) continue;
    const arquivos = arquivosExecutados(seg, ef);
    if (arquivos.length === 0 && comandoTemPipe) {
      for (const outro of segmentos) {
        if (outro === seg) continue;
        const efOutro = comandoEfetivo(outro.palavras);
        if (efOutro) for (const a of argumentosDeArquivo(efOutro)) adicionar(a, 0);
        for (const r of outro.redirecionamentos) {
          if (r.op !== '<') continue;
          const alvo = alvoDeRedirecionamento(r);
          if (alvo) adicionar(alvo, 0);
        }
      }
      continue;
    }
    for (const a of arquivos) adicionar(a, 0);
  }
  return saida;
}

// Um padrão glob é perigoso se pode casar um caminho protegido. A conferência usa candidatos
// representativos (os nomes protegidos sozinhos, sob um diretório qualquer, sob cada diretório
// protegido e sob a pasta pessoal) e também testa cada prefixo de segmentos do padrão contra os
// diretórios protegidos — assim "cp x $HOME/.cl*/settings.json" e "cp -r x .kfa*" não escapam.
const PROTEGIDOS_DIR = ['.kfactory', '.git', '.claude', 'hooks', '.claude-plugin'];
const PROTEGIDOS_ARQ = ['bloqueios.json', 'copia-bloqueios.json', 'claude-md.json', 'bloqueiotoggle.sh', 'guarda-bloqueios.js', 'bloqueios.js', 'settings.json', 'settings.local.json'];

function candidatosProtegidos(protegeClaudeMd) {
  const home = process.env.HOME || os.homedir();
  const arqs = protegeClaudeMd ? [...PROTEGIDOS_ARQ, 'claude.md'] : PROTEGIDOS_ARQ;
  const dirs = [];
  for (const d of PROTEGIDOS_DIR) dirs.push(d, `a/${d}`, path.join(home, d));
  const paths = [];
  for (const b of dirs) {
    paths.push(`${b}/x`, `${b}/x.json`);
    for (const f of arqs) paths.push(`${b}/${f}`);
  }
  for (const f of arqs) paths.push(f, `a/${f}`, path.join(home, f));
  return { dirs, paths };
}

const TEM_LITERAL = /[^*?[\\\]]/;

function padraoProtegido(padrao, protegeClaudeMd) {
  let regex;
  try {
    regex = globParaRegex(padrao);
  } catch {
    return true;
  }
  const { dirs, paths } = candidatosProtegidos(protegeClaudeMd);
  if (paths.some((c) => regex.test(c))) return true;
  if (!TEM_LITERAL.test(padrao)) return false;
  const segs = padrao.split('/');
  if (!segs.includes('..') && dirs.some((d) => regex.test(d))) return true;
  for (let i = 1; i < segs.length; i++) {
    const pre = segs.slice(0, i).join('/');
    if (!TEM_LITERAL.test(pre) || pre.split('/').includes('..')) continue;
    let re;
    try {
      re = globParaRegex(pre);
    } catch {
      return true;
    }
    if (dirs.some((d) => re.test(d))) return true;
  }
  return false;
}

// Um alvo de escrita é perigoso se, depois de expandir as variáveis conhecidas e as chaves,
// ele é um caminho protegido, um padrão glob que pode casar um caminho protegido, ou um valor
// dinâmico (só conhecido na execução). A verificação não depende da grafia literal do caminho,
// então truques como "p=.kfa; cd ${p}ctory" ou "cp x $HOME/.claude/settings.json" não escapam —
// mesmo com o bloqueio fora-projeto desligado.
function alvoProtegido(valor, ctx, conhecidas, protegeClaudeMd) {
  for (const v of valoresDaPalavra(valor)) {
    if (!v) continue;
    if (v.includes(DINAMICO) || v.includes('`')) return { dinamico: true, v: v.split(DINAMICO).join('$(') };
    if (/\s/.test(v)) continue;
    const expandidas = expandirVariaveis(v, conhecidas);
    if (expandidas === null) return { dinamico: true, v: v.split(DINAMICO).join('$(') };
    for (const e of expandidas) {
      for (const g of expandirChaves(e)) {
        if (/[*?[{]/.test(g)) {
          if (padraoProtegido(g, protegeClaudeMd) || protegido(prefixoFixo(g), ctx, protegeClaudeMd)) return { v, alvo: g };
          continue;
        }
        if (protegido(g, ctx, protegeClaudeMd)) return { v, alvo: g };
      }
    }
  }
  return null;
}

// Padrões do find: -path/-wholename casam o caminho todo; -name/-iname casam o nome; -regex é
// expressão regular sobre o caminho. Perigoso se pode casar um caminho protegido.
function padraoFindProtegido(tipo, padrao, protegeClaudeMd) {
  const { dirs, paths } = candidatosProtegidos(protegeClaudeMd);
  const caminhos = [...dirs, ...paths, ...dirs.map((p) => `./${p}`), ...paths.map((p) => `./${p}`)];
  if (tipo === 'regex') {
    let re;
    try {
      re = new RegExp(padrao, 'i');
    } catch {
      return true;
    }
    return caminhos.some((c) => re.test(c));
  }
  let re;
  try {
    re = globParaRegex(padrao);
  } catch {
    return true;
  }
  if (tipo === 'nome') return caminhos.some((c) => re.test(path.basename(c)));
  return caminhos.some((c) => re.test(c));
}

const FIND_EXECUTA = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete']);

// A raiz do find alcança um diretório protegido se ela própria é protegida (já conferido por
// alvoProtegido) ou se contém um diretório protegido existente — caso do "find ." na raiz do
// projeto, que alcança .kfactory mesmo sem nenhum padrão (-mindepth, -size etc.).
function raizAlcancaProtegido(valor, ctx, conhecidas) {
  const expandidas = expandirVariaveis(valor, conhecidas);
  if (expandidas === null) return null;
  for (const e of expandidas) {
    for (const g of expandirChaves(e)) {
      if (/[*?[{]/.test(g)) continue;
      const abs = resolverCaminho(g, ctx);
      if (!dentroDoProjeto(abs, ctx)) continue;
      for (const d of PROTEGIDOS_DIR) {
        try {
          if (fs.statSync(path.join(abs, d)).isDirectory()) return path.join(g, d);
        } catch {
          // Diretório não existe nesta raiz.
        }
      }
    }
  }
  return null;
}

// find que executa comandos (-exec e afins) ou apaga (-delete): as raízes e os padrões não podem
// alcançar caminhos protegidos, porque o alvo real da ação ("{}") só existe na execução.
function findPerigoso(ef, ctx, conhecidas, protegeClaudeMd) {
  if (!ef.args.some((a) => FIND_EXECUTA.has(a))) return null;
  const alvos = [];
  let i = 0;
  while (i < ef.args.length && !ef.args[i].startsWith('-')) {
    alvos.push({ valor: ef.args[i], tipo: 'raiz' });
    i++;
  }
  if (alvos.length === 0) alvos.push({ valor: '.', tipo: 'raiz' });
  for (let k = 0; k < ef.args.length; k++) {
    const a = ef.args[k];
    if (['-path', '-wholename'].includes(a) && ef.args[k + 1] !== undefined) alvos.push({ valor: ef.args[k + 1], tipo: 'caminho' });
    else if (['-name', '-iname'].includes(a) && ef.args[k + 1] !== undefined) alvos.push({ valor: ef.args[k + 1], tipo: 'nome' });
    else if (['-regex', '-iregex'].includes(a) && ef.args[k + 1] !== undefined) alvos.push({ valor: ef.args[k + 1], tipo: 'regex' });
  }
  for (const { valor, tipo } of alvos) {
    const achado = alvoProtegido(valor, ctx, conhecidas, protegeClaudeMd);
    if (achado) return achado;
    if (tipo === 'raiz') {
      const alcance = raizAlcancaProtegido(valor, ctx, conhecidas);
      if (alcance) return { v: valor, alvo: alcance };
      continue;
    }
    const expandidas = expandirVariaveis(valor, conhecidas);
    if (expandidas === null) return { dinamico: true, v: valor.split(DINAMICO).join('$(') };
    for (const e of expandidas) {
      if (padraoFindProtegido(tipo === 'regex' ? 'regex' : tipo === 'nome' ? 'nome' : 'caminho', e, protegeClaudeMd)) {
        return { v: valor, alvo: e };
      }
    }
  }
  return null;
}

// Opções de comando cujo valor é um diretório ou arquivo de destino da escrita.
function opcoesDeDestino(ef) {
  const destinos = [];
  const args = ef.args;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    const proximo = () => {
      if (args[k + 1] !== undefined) destinos.push(args[k + 1]);
      k++;
    };
    if (ef.nome === 'git') {
      if (a === '-C' || a === '--git-dir' || a === '--work-tree') proximo();
      else if (a.startsWith('-C') && a.length > 2) destinos.push(a.slice(2));
      else if (a.startsWith('--git-dir=')) destinos.push(a.slice('--git-dir='.length));
      else if (a.startsWith('--work-tree=')) destinos.push(a.slice('--work-tree='.length));
    } else if (ef.nome === 'tar') {
      if (a === '-C' || a === '--directory' || a === '-f' || a === '--file') proximo();
      else if (a.startsWith('--directory=')) destinos.push(a.slice('--directory='.length));
      else if (a.startsWith('--file=')) destinos.push(a.slice('--file='.length));
      else if (/^-[a-zA-Z]*f$/.test(a)) proximo();
    } else if (ef.nome === 'unzip') {
      if (a === '-d') proximo();
      else if (a.startsWith('-d') && a.length > 2) destinos.push(a.slice(2));
    } else if (ef.nome === 'cpio') {
      // No modo -p (pass-through), o destino é o último argumento posicional.
      if (k === args.length - 1 && args.some((x) => /^-[a-zA-Z]*p/.test(x)) && !a.startsWith('-')) destinos.push(a);
    } else if (ef.nome === 'zip') {
      // O primeiro argumento posicional é o arquivo de destino.
      if (!a.startsWith('-') && !destinos.length && args.slice(0, k).every((x) => x.startsWith('-'))) destinos.push(a);
    }
  }
  return destinos;
}

function negacaoAlvo(quem, achado) {
  if (achado.dinamico) return negar(`${quem} tem alvo "${achado.v}", valor só conhecido na execução, que pode apontar para configuração protegida.`);
  return negar(`${quem} alteraria configuração protegida ("${achado.alvo}").`);
}

function avaliar(entrada, ctx) {
  // Únicas exceções desta regra: os comandos /kfactory:bloqueio e /kfactory:statusline rodando
  // o script de alternância exatamente como o usuário pediu (o comando cita o nome do script,
  // que é protegido, e o conteúdo do script toca os arquivos da proteção por definição).
  if (excecaoBloqueio(entrada, ctx)) return null;
  if (excecaoStatusline(entrada, ctx)) return null;

  const protegeClaudeMd = lerEstado(ctx.projeto)['claude-md'];
  const mencao = protegeClaudeMd ? MENCAO_CLAUDE_MD : MENCAO_SEMPRE;

  // A pasta .kfactory guarda o estado dos bloqueios e as cópias de segurança, e a pasta .claude
  // (no projeto ou na pasta pessoal) guarda a configuração do Claude Code: nenhuma ferramenta
  // além das de leitura e do Bash (verificado abaixo) pode apontar para elas.
  if (!['Bash', 'Read', 'Glob', 'Grep'].includes(entrada.tool_name)) {
    for (const c of caminhosDaFerramenta(entrada)) {
      if (c.tipo !== 'arquivo') continue;
      const abs = resolverCaminho(c.valor, ctx);
      const rel = dentroDoProjeto(abs, ctx) ? path.relative(ctx.projeto, abs) : abs;
      const partes = rel.split(path.sep);
      if (partes.includes('.kfactory') || partes.includes('.claude')) {
        return negar(`alteração de configuração protegida ("${c.valor}") não é permitida.`);
      }
    }
  }

  if (FERRAMENTAS_EDICAO.has(entrada.tool_name)) {
    for (const c of caminhosDaFerramenta(entrada)) {
      if (c.tipo !== 'arquivo' || !protegido(c.valor, ctx, protegeClaudeMd)) continue;
      if (protegeClaudeMd && claudeMdDoProjeto(entrada, c.valor, ctx)) {
        if (!temConsentimento(ctx.projeto, entrada.session_id)) return negar(SEM_CONSENTIMENTO);
        continue;
      }
      return negar(`alteração de configuração protegida ("${c.valor}") não é permitida.`);
    }
  }
  if (entrada.tool_name !== 'Bash') return null;
  const comando = String(entrada.tool_input.command || '');
  if (decodificaEExecuta(comando)) {
    return negar(`o comando decodifica conteúdo (base64, xxd, openssl, compactado) e o executa sem passar por um arquivo conferível; isso nunca é permitido.`);
  }
  if (bashCitaProtegido(entrada, ctx, mencao, protegeClaudeMd)) {
    return negar(`o comando cita CLAUDE.md ou os arquivos da proteção e não é só de leitura; por comando do Bash essa alteração nunca é permitida.`);
  }
  // O conteúdo dos scripts executados é conferido como se fosse o próprio comando: gravar o
  // payload em um arquivo e executá-lo não pode contornar a proteção.
  const segmentos = ctx.segmentos();
  for (const { caminho, conteudo } of conteudosDeExecucao(segmentos, ctx, comando.includes('|'))) {
    if (mencao.test(conteudo) || mencao.test(espremer(conteudo))) {
      return negar(`o script "${caminho}" cita CLAUDE.md ou os arquivos da proteção; por script executado essa alteração nunca é permitida.`);
    }
    if (decodificaEExecuta(conteudo)) {
      return negar(`o script "${caminho}" decodifica e executa conteúdo que o hook não consegue conferir; isso nunca é permitido.`);
    }
  }
  const conhecidas = variaveisConhecidas(ctx);
  for (const seg of segmentos) {
    const ef = comandoEfetivo(seg.palavras);
    if (ef) {
      if (ef.nome === 'cd' || ef.nome === 'pushd') {
        const destinos = ef.args.filter((a) => !a.startsWith('-'));
        if (destinos.length) {
          const achado = alvoProtegido(destinos[0], ctx, conhecidas, protegeClaudeMd);
          if (achado) return negacaoAlvo(`o comando "${ef.nome} ${destinos[0]}"`, achado);
        }
      }
      if (ef.nome === 'find') {
        const achado = findPerigoso(ef, ctx, conhecidas, protegeClaudeMd);
        if (achado) return negacaoAlvo('o comando "find"', achado);
      }
      if (ef.nome === 'ln') {
        // Além do destino, a origem do link não pode ser um caminho protegido.
        for (const arg of semOpcoes(ef.args)) {
          const achado = alvoProtegido(arg, ctx, conhecidas, protegeClaudeMd);
          if (achado) return negacaoAlvo('o comando "ln"', achado);
        }
      }
      for (const destino of opcoesDeDestino(ef)) {
        const achado = alvoProtegido(destino, ctx, conhecidas, protegeClaudeMd);
        if (achado) return negacaoAlvo(`o comando "${ef.nome}"`, achado);
      }
      for (const alvo of alvosModificados(ef)) {
        const achado = alvoProtegido(alvo, ctx, conhecidas, protegeClaudeMd);
        if (achado) return negacaoAlvo(`o comando "${ef.nome}"`, achado);
      }
    }
    for (const r of seg.redirecionamentos) {
      if (!redirecionaEscrita(r)) continue;
      const alvo = alvoDeRedirecionamento(r);
      if (alvo === null) continue;
      const achado = alvoProtegido(alvo, ctx, conhecidas, protegeClaudeMd);
      if (achado) return negacaoAlvo(`o redirecionamento "${r.op} ${alvo}"`, achado);
    }
  }
  return null;
}

function negar(motivo) {
  return { decisao: 'deny', motivo };
}

module.exports = { nome, avaliar };
