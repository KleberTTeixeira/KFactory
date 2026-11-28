#!/usr/bin/env bash
set -euo pipefail

PROJETO="$(cd "${CLAUDE_PROJECT_DIR:-$PWD}" 2>/dev/null && pwd)" || { echo "Erro: pasta do projeto não encontrada." >&2; exit 1; }
PASTA="$PROJETO/.kfactory"
ESTADO="$PASTA/bloqueios.json"
USO="Uso: /kfactory:bloqueio [claude-md|fora-projeto on|off]"

command -v jq >/dev/null 2>&1 || { echo "Erro: jq não está instalado." >&2; exit 1; }

# Sem arquivo de estado ou sem a chave, o bloqueio está ligado.
valor() {
  local v
  v=$(jq -r --arg c "$1" 'if .[$c] == false then "false" else "true" end' "$ESTADO" 2>/dev/null) || v=true
  [ -n "$v" ] || v=true
  echo "$v"
}

texto() {
  if [ "$1" = true ]; then echo "ligado"; else echo "desligado"; fi
}

if [ $# -eq 0 ]; then
  for c in claude-md fora-projeto; do
    echo "$c: $(texto "$(valor "$c")")"
  done
  exit 0
fi

if [ $# -ne 2 ] || { [ "$1" != "claude-md" ] && [ "$1" != "fora-projeto" ]; } || { [ "$2" != "on" ] && [ "$2" != "off" ]; }; then
  echo "Erro: argumentos inválidos. $USO" >&2
  exit 1
fi

NOVO=true
[ "$2" = off ] && NOVO=false

mkdir -p "$PASTA"
[ -f "$PASTA/.gitignore" ] || printf '*\n' > "$PASTA/.gitignore"

tmp=$(mktemp)
if ! jq --arg c "$1" --argjson v "$NOVO" '.[$c] = $v' "$ESTADO" > "$tmp" 2>/dev/null; then
  jq -n --arg c "$1" --argjson v "$NOVO" '{($c): $v}' > "$tmp"
fi
mv "$tmp" "$ESTADO"
echo "Bloqueio $1: $(texto "$NOVO")."
