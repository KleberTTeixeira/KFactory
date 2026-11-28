'use strict';

// Estado dos bloqueios ligáveis (claude-md e fora-projeto) e pedido do comando /kfactory:bloqueio.
// - Estado: .kfactory/bloqueios.json, por projeto. Sem arquivo (ou com conteúdo inválido),
//   os dois bloqueios ficam ligados.
// - Fonte da verdade: os comandos /kfactory:bloqueio digitados pelo usuário, lidos dos
//   transcripts da sessão (~/.claude/projects/<projeto>/*.jsonl, pasta já protegida contra
//   escrita). O agente não controla o que o usuário digitou, então forjar o arquivo de
//   estado — com ou sem forjar a cópia — é inútil: o guarda regrava o estado a partir do
//   histórico. O estado persiste entre sessões porque o fold cobre todos os transcripts
//   do projeto, ordenados pelo timestamp das mensagens.
// - Pedido: vale só para a mensagem do usuário que chama o comando e é registrado pelo hook
//   UserPromptSubmit (pedido.js), por sessão. Guarda o alvo e o valor pedidos.
// - Cópia de segurança (segunda camada, para quando não há transcript disponível — ex.: fora
//   do Claude Code): .kfactory/copia-bloqueios.json guarda o estado aceito com uma âncora
//   (ctime e inode exatos do arquivo de estado no momento da aceitação). Qualquer escrita
//   fora do comando quebra a âncora e a verificação redefine tudo para o padrão: os dois
//   bloqueios ligados (falha fechada).

const fs = require('fs');
const path = require('path');
const { arquivoDoPlugin } = require('./comum');

const CHAVES = ['claude-md', 'fora-projeto'];
const ALVOS = new Set(CHAVES);

function pastaDados(projeto) {
  return path.join(projeto, '.kfactory');
}

function garantirPasta(projeto) {
  const pasta = pastaDados(projeto);
  fs.mkdirSync(pasta, { recursive: true });
  const ignorar = path.join(pasta, '.gitignore');
  if (!fs.existsSync(ignorar)) fs.writeFileSync(ignorar, '*\n');
  return pasta;
}

function caminhoEstado(projeto) {
  return path.join(pastaDados(projeto), 'bloqueios.json');
}

function caminhoCopia(projeto) {
  return path.join(pastaDados(projeto), 'copia-bloqueios.json');
}

// Todo bloqueio não marcado explicitamente como false fica ligado.
function normalizarEstado(dados) {
  const estado = {};
  for (const chave of CHAVES) {
    estado[chave] = !(dados && typeof dados === 'object' && !Array.isArray(dados) && dados[chave] === false);
  }
  return estado;
}

function lerEstado(projeto) {
  try {
    return normalizarEstado(JSON.parse(fs.readFileSync(caminhoEstado(projeto), 'utf8')));
  } catch {
    return normalizarEstado(null);
  }
}

function idSessao(sessao) {
  return String(sessao || 'sem-sessao').replace(/[^A-Za-z0-9_-]/g, '_');
}

function caminhoPedido(projeto, sessao) {
  return path.join(pastaDados(projeto), `pedido-bloqueio-${idSessao(sessao)}`);
}

function pedeBloqueio(texto) {
  return /^\s*\/kfactory:bloqueio(\s|$)/i.test(String(texto));
}

// Alvo e valor pedidos no comando. Sem argumentos (ou com argumentos inválidos) é consulta:
// alvo null, que não autoriza mudança nenhuma.
function interpretarPedido(texto) {
  const partes = String(texto).trim().split(/\s+/).slice(1);
  if (partes.length !== 2) return { alvo: null, ligado: null };
  const [alvo, valor] = partes;
  if (!ALVOS.has(alvo) || !/^(on|off)$/i.test(valor)) return { alvo: null, ligado: null };
  return { alvo, ligado: valor.toLowerCase() === 'on' };
}

function registrarPedido(projeto, sessao, pedido) {
  garantirPasta(projeto);
  fs.writeFileSync(caminhoPedido(projeto, sessao), JSON.stringify(pedido));
}

function retirarPedido(projeto, sessao) {
  try {
    fs.unlinkSync(caminhoPedido(projeto, sessao));
  } catch {
    // Já não existia.
  }
}

function lerPedido(projeto, sessao) {
  try {
    const dados = JSON.parse(fs.readFileSync(caminhoPedido(projeto, sessao), 'utf8'));
    if (dados && typeof dados === 'object' && !Array.isArray(dados)
      && (dados.alvo === null || ALVOS.has(dados.alvo))
      && (dados.ligado === null || typeof dados.ligado === 'boolean')) return dados;
  } catch {
    // Sem pedido válido.
  }
  return null;
}

function lerBruto(caminho) {
  try {
    return fs.readFileSync(caminho, 'utf8');
  } catch {
    return null;
  }
}

const INVALIDO = 'invalido';

// null: arquivo ausente; INVALIDO: conteúdo que não é um estado válido; objeto: estado normalizado.
function estadoDe(bruto) {
  if (bruto === null) return null;
  try {
    const dados = JSON.parse(bruto);
    if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return INVALIDO;
    return normalizarEstado(dados);
  } catch {
    return INVALIDO;
  }
}

function iguais(a, b) {
  return CHAVES.every((chave) => a[chave] === b[chave]);
}

function gravarArquivo(caminho, texto, projeto) {
  garantirPasta(projeto);
  const temporario = `${caminho}.${process.pid}.tmp`;
  fs.writeFileSync(temporario, texto);
  fs.renameSync(temporario, caminho);
}

function statDe(caminho) {
  try {
    return fs.statSync(caminho);
  } catch {
    return null;
  }
}

// null: sem cópia válida; objeto: { estado, ctimeEstado, inoEstado }.
function copiaDe(bruto) {
  if (bruto === null) return null;
  try {
    const dados = JSON.parse(bruto);
    if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return null;
    if (!dados.estado || typeof dados.estado !== 'object' || Array.isArray(dados.estado)) return null;
    if (typeof dados.ctimeEstado !== 'number' || typeof dados.inoEstado !== 'number') return null;
    return { estado: normalizarEstado(dados.estado), ctimeEstado: dados.ctimeEstado, inoEstado: dados.inoEstado };
  } catch {
    return null;
  }
}

// A âncora liga a cópia ao arquivo de estado exato que foi aceito: reescrever qualquer um dos
// dois muda ctime/inode e a inconsistência é detectada sem depender do conteúdo.
function copiaConsistente(estado, info, copia) {
  return estado !== null && estado !== INVALIDO && info !== null && copia !== null
    && iguais(estado, copia.estado)
    && info.ctimeMs === copia.ctimeEstado
    && info.ino === copia.inoEstado;
}

function gravarCopia(projeto, estado) {
  const info = statDe(caminhoEstado(projeto));
  if (!info) return;
  gravarArquivo(caminhoCopia(projeto), JSON.stringify({ estado, ctimeEstado: info.ctimeMs, inoEstado: info.ino }), projeto);
}

// Falha fechada: sem referência confiável, apaga os dois arquivos — o padrão é bloqueio ligado.
function redefinir(projeto) {
  for (const c of [caminhoEstado(projeto), caminhoCopia(projeto)]) {
    try {
      fs.unlinkSync(c);
    } catch {
      // Já não existia.
    }
  }
  return true;
}

// Texto do comando em qualquer dos dois formatos do transcript: texto puro
// ("/kfactory:bloqueio claude-md off") ou com marcações de comando de barra
// ("<command-name>/kfactory:bloqueio</command-name>" e "<command-args>claude-md off</command-args>").
// Retorna o comando como texto puro, ou null quando não é o /kfactory:bloqueio.
function comandoDoTexto(texto) {
  const t = String(texto);
  if (pedeBloqueio(t)) return t;
  if (!/^\s*<command-(message|name|args)>/.test(t)) return null;
  const nome = t.match(/<command-name>\s*([^<]*?)\s*<\/command-name>/);
  if (!nome || !/^\/kfactory:bloqueio$/i.test(nome[1])) return null;
  const args = t.match(/<command-args>([^<]*)<\/command-args>/);
  return `/kfactory:bloqueio ${args ? args[1].trim() : ''}`.trim();
}

// Comandos /kfactory:bloqueio digitados pelo usuário, extraídos de um transcript (JSONL do
// Claude Code: uma entrada por linha; as do usuário têm type "user" e message.content em
// texto ou em blocos). Retorna lista de { ts, alvo, ligado } em ordem de timestamp.
function comandosNoTranscript(caminho) {
  let bruto;
  try {
    bruto = fs.readFileSync(caminho, 'utf8');
  } catch {
    return [];
  }
  const eventos = [];
  for (const linha of bruto.split('\n')) {
    if (!linha.includes('/kfactory:bloqueio')) continue;
    let entrada;
    try {
      entrada = JSON.parse(linha);
    } catch {
      continue;
    }
    if (!entrada || entrada.type !== 'user' || !entrada.message) continue;
    const conteudo = entrada.message.content;
    const textos = [];
    if (typeof conteudo === 'string') textos.push(conteudo);
    else if (Array.isArray(conteudo)) {
      for (const item of conteudo) {
        if (item && item.type === 'text' && typeof item.text === 'string') textos.push(item.text);
      }
    }
    for (const bruto of textos) {
      const texto = comandoDoTexto(bruto);
      if (!texto) continue;
      const pedido = interpretarPedido(texto);
      if (pedido.alvo) eventos.push({ ts: Date.parse(entrada.timestamp) || 0, alvo: pedido.alvo, ligado: pedido.ligado });
    }
  }
  return eventos;
}

// Estado verdadeiro: o fold, em ordem de tempo, de todos os comandos /kfactory:bloqueio em
// todos os transcripts do projeto (o diretório do transcript da sessão reúne as sessões do
// projeto). O agente não controla o que o usuário digitou, então essa fonte não é forjável
// pelo arquivo de estado. Retorna null se não há transcript legível (sem sessões do projeto).
function estadoDoHistorico(transcript) {
  if (!transcript) return null;
  const pasta = path.dirname(transcript);
  let arquivos;
  try {
    arquivos = fs.readdirSync(pasta).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return null;
  }
  const nome = path.basename(transcript);
  if (!arquivos.includes(nome)) {
    try {
      fs.statSync(transcript);
      arquivos.push(nome);
    } catch {
      // O transcript informado não existe; vale o que houver na pasta.
    }
  }
  if (arquivos.length === 0) return null;
  const eventos = arquivos.flatMap((f) => comandosNoTranscript(path.join(pasta, f)));
  eventos.sort((a, b) => a.ts - b.ts);
  const estado = normalizarEstado(null);
  for (const e of eventos) estado[e.alvo] = e.ligado;
  return estado;
}

// Confere o arquivo de estado. Com transcript disponível, a fonte da verdade é o histórico
// dos comandos digitados pelo usuário: qualquer divergência (arquivo adulterado, forjado ou
// apagado, com ou sem a cópia forjada junto) é corrigida regravando o estado verdadeiro —
// retorna 'restaurado'. Sem transcript, vale a camada da cópia ancorada: só aceita mudança
// com pedido do comando e exatamente no alvo e valor pedidos; qualquer outra inconsistência
// redefine o estado para o padrão (os dois bloqueios ligados) — retorna 'redefinido'.
// Retorna false quando está tudo em ordem.
function verificar(projeto, sessao, transcript) {
  if (transcript) {
    const verdadeiro = estadoDoHistorico(transcript);
    if (verdadeiro) {
      const atual = lerEstado(projeto);
      if (!iguais(atual, verdadeiro)) {
        gravarArquivo(caminhoEstado(projeto), `${JSON.stringify(verdadeiro, null, 2)}\n`, projeto);
        gravarCopia(projeto, verdadeiro);
        return 'restaurado';
      }
      // Conteúdo confere com o histórico: só ressincroniza a cópia ancorada, se preciso.
      const info = statDe(caminhoEstado(projeto));
      const copia = copiaDe(lerBruto(caminhoCopia(projeto)));
      if (!copiaConsistente(atual, info, copia)) gravarCopia(projeto, atual);
      return false;
    }
  }
  const pedido = lerPedido(projeto, sessao);
  const caminhoE = caminhoEstado(projeto);
  const brutoE = lerBruto(caminhoE);
  const estado = estadoDe(brutoE);
  const info = estado !== null ? statDe(caminhoE) : null;
  const copia = copiaDe(lerBruto(caminhoCopia(projeto)));
  const consistente = copiaConsistente(estado, info, copia);

  if (pedido && pedido.alvo) {
    // A gravação legítima do script troca inode/ctime e quebra a âncora; a base é a última
    // cópia aceita, mesmo sem âncora válida para o arquivo novo.
    const base = copia ? copia.estado : normalizarEstado(null);
    const esperado = { ...base, [pedido.alvo]: pedido.ligado };
    if (estado !== null && estado !== INVALIDO && iguais(estado, esperado)) {
      gravarCopia(projeto, estado);
      return false;
    }
    // Estado consistente (ou inexistente): o script do comando ainda não rodou nesta mensagem.
    if (consistente || (estado === null && copia === null)) return false;
    redefinir(projeto);
    return 'redefinido';
  }
  if (estado === null && copia === null) return false;
  if (consistente) return false;
  redefinir(projeto);
  return 'redefinido';
}

// Exceção do comando /kfactory:bloqueio. Só enquanto a mensagem atual do usuário é o comando,
// libera apenas rodar "bash <plugin>/scripts/BloqueioToggle.sh" sem argumentos (consulta) ou com
// exatamente o alvo e o valor que o usuário pediu, e sem nada além disso no comando.
const SCRIPT_BLOQUEIO = ['scripts', 'BloqueioToggle.sh'];

function excecaoBloqueio(entrada, ctx) {
  if (entrada.tool_name !== 'Bash') return false;
  const pedido = lerPedido(ctx.projeto, entrada.session_id);
  if (!pedido) return false;
  const segmentos = ctx.segmentos();
  if (segmentos.length !== 1) return false;
  const seg = segmentos[0];
  if (seg.redirecionamentos.length || seg.heredocs.length) return false;
  if (seg.palavras.length < 2 || seg.palavras.length > 4) return false;
  if (seg.palavras[0] !== 'bash' || !arquivoDoPlugin(seg.palavras[1], SCRIPT_BLOQUEIO)) return false;
  const args = seg.palavras.slice(2);
  if (args.length === 0) return true;
  if (args.length !== 2) return false;
  if (!/^(claude-md|fora-projeto)$/.test(args[0]) || !/^(on|off)$/.test(args[1])) return false;
  return pedido.alvo === args[0] && pedido.ligado === (args[1] === 'on');
}

module.exports = {
  CHAVES,
  caminhoEstado,
  lerEstado,
  pedeBloqueio,
  interpretarPedido,
  registrarPedido,
  retirarPedido,
  lerPedido,
  excecaoBloqueio,
  verificar,
};
