---
name: bloqueio
description: Liga ou desliga, só no projeto atual, os bloqueios do kfactory (edição do CLAUDE.md e leitura/gravação fora do projeto); sem argumentos, mostra o estado dos dois. Só pode ser chamada pelo usuário com /kfactory:bloqueio.
disable-model-invocation: true
---

# Ligar, desligar ou consultar os bloqueios

1. Execute com a ferramenta Bash exatamente um destes comandos, sem acrescentar nada:

   - Para consultar o estado dos dois bloqueios:

     ```
     bash "${CLAUDE_PLUGIN_ROOT}/scripts/BloqueioToggle.sh"
     ```

   - Para mudar um bloqueio, com o alvo (`claude-md` ou `fora-projeto`) e o valor (`on` ou `off`) exatamente como o usuário digitou:

     ```
     bash "${CLAUDE_PLUGIN_ROOT}/scripts/BloqueioToggle.sh" <alvo> <on|off>
     ```

   O script grava o estado em `.kfactory/bloqueios.json`, na pasta do projeto. Sem arquivo de estado, os dois bloqueios ficam ligados.

2. Informe ao usuário a saída do script. Se falhar, informe o erro exatamente como saiu.
