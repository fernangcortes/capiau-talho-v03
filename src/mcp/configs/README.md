# Configurações MCP do CapIAu-Talho por Cliente

Este diretório reúne os templates de integração MCP para clientes externos usando a ponte [`src/mcp/stdio_bridge.py`](../stdio_bridge.py) (e as variantes diretas via **Streamable HTTP** quando o cliente suportar).

## Por que usar `src/mcp/stdio_bridge.py`

- **Compartilhamento único do Qdrant embutido:** o CapIAu-Talho mantém a instância do banco vetorial embutido no processo do servidor (`src/api/server.py`). A ponte conecta o cliente `stdio` ao servidor em execução em `http://127.0.0.1:8000/mcp` sem abrir um segundo processo com lock em disco.
- **Autenticação local automática:** resolve o token em `--token` → `CAPIAU_LOCAL_TOKEN` → `.local_token` (ao lado de `CAPIAU_DB_PATH` ou em `data/.local_token`) → `GET /api/auth/local-token`, seguindo `src/api/security.py`, e faz **1 retry automático** em caso de HTTP `401`.
- **Zero dependências externas:** usa apenas a biblioteca padrão do Python com boot instantâneo e UTF-8 forçado em `stdin`/`stdout`/`stderr`.

## Geração rápida com caminhos resolvidos

Para imprimir qualquer template já com o caminho absoluto do seu Python e deste repositório preenchidos:

```powershell
python -m src.mcp.stdio_bridge --print-config claude
python -m src.mcp.stdio_bridge --print-config antigravity
python -m src.mcp.stdio_bridge --print-config hermes
python -m src.mcp.stdio_bridge --print-config cursor
python -m src.mcp.stdio_bridge --print-config gemini
python -m src.mcp.stdio_bridge --print-config dsh
python -m src.mcp.stdio_bridge --print-config all
```

Para validar conectividade com `/api/health` e resolução do token antes de abrir o cliente:

```powershell
python -m src.mcp.stdio_bridge --healthcheck
```

## Matriz de Clientes e Arquivos

| Cliente | Template | Destino típico | Transporte padrão | Alternativa Streamable HTTP |
| :--- | :--- | :--- | :--- | :--- |
| Claude Code | `src/mcp/configs/claude_code.mcp.json` | `.mcp.json` ou `~/.claude.json` | `stdio` via ponte | `"type": "http"` + `"url"` |
| Antigravity | `src/mcp/configs/antigravity.mcp.json` | `~/.gemini/antigravity/mcp_config.json` | `stdio` via ponte | `"serverUrl"` + `"headers"` |
| Hermes Agent | `src/mcp/configs/hermes_agent.yaml` | `~/.hermes/config.yaml` | `stdio` via ponte | `url` + `headers` |
| Cursor | `src/mcp/configs/cursor.mcp.json` | `.cursor/mcp.json` ou `~/.cursor/mcp.json` | `stdio` via ponte | `"url"` + `"headers"` |
| Gemini CLI | `src/mcp/configs/gemini_cli.settings.json` | `.gemini/settings.json` ou `~/.gemini/settings.json` | `stdio` via ponte | `"httpUrl"` + `"headers"` |
| DeepSeek Harness (`dsh`) | `src/mcp/configs/dsh.cordis.patch.yml` | `~/.dsh/cordis.yml` | `stdio` via ponte | `transport: http` + `url` |

---

## Opções da CLI e Variáveis de Ambiente

```text
--url           URL Streamable HTTP (padrão: CAPIAU_MCP_URL ou http://127.0.0.1:8000/mcp)
--token         Token local explícito (fallback: CAPIAU_LOCAL_TOKEN -> .local_token -> /api/auth/local-token)
--profile       Perfil MCP: full ou lite (padrão: CAPIAU_MCP_PROFILE ou full)
--project-id    ID do projeto enviado em X-Capiau-Project-Id (padrão: CAPIAU_PROJECT_ID)
--timeline-id   ID da timeline enviado em X-Capiau-Timeline-Id
--timeout       Timeout HTTP em segundos (padrão: 120.0)
--healthcheck   Testa GET /api/health + token local e imprime JSON (exit 0/1)
--print-config  claude | antigravity | hermes | cursor | gemini | dsh | all
```

---

## Exemplos por Cliente (Stdio e Streamable HTTP Direto)

> **Nota sobre HTTP direto:** ao usar Streamable HTTP diretamente sem a ponte, copie o valor atual de `data/.local_token` (ou defina `CAPIAU_LOCAL_TOKEN` no ambiente do servidor) para o cabeçalho `Authorization: Bearer <TOKEN>` (ou `X-Capiau-Token`). Quando o servidor reinicia sem token fixo, a ponte `stdio` evita precisar atualizar a configuração do cliente manualmente.

### 1. Claude Code

Template: `src/mcp/configs/claude_code.mcp.json`

Alternativa Streamable HTTP direta no `.mcp.json`:

```json
{
  "mcpServers": {
    "capiau-talho": {
      "type": "http",
      "url": "http://127.0.0.1:8000/mcp?profile=full",
      "headers": {
        "Authorization": "Bearer SEU_TOKEN_LOCAL"
      }
    }
  }
}
```

### 2. Antigravity

Template: `src/mcp/configs/antigravity.mcp.json`

Alternativa Streamable HTTP direta em `mcp_config.json`:

```json
{
  "mcpServers": {
    "capiau-talho": {
      "serverUrl": "http://127.0.0.1:8000/mcp?profile=full",
      "headers": {
        "Authorization": "Bearer SEU_TOKEN_LOCAL"
      }
    }
  }
}
```

### 3. Hermes Agent

Template: `src/mcp/configs/hermes_agent.yaml`

Alternativa Streamable HTTP direta em `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  capiau-talho:
    url: "http://127.0.0.1:8000/mcp?profile=full"
    headers:
      Authorization: "Bearer SEU_TOKEN_LOCAL"
```

### 4. Cursor

Template: `src/mcp/configs/cursor.mcp.json`

Alternativa Streamable HTTP direta em `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "capiau-talho": {
      "url": "http://127.0.0.1:8000/mcp?profile=full",
      "headers": {
        "Authorization": "Bearer SEU_TOKEN_LOCAL"
      }
    }
  }
}
```

### 5. Gemini CLI

Template: `src/mcp/configs/gemini_cli.settings.json`

Alternativa Streamable HTTP direta em `settings.json`:

```json
{
  "mcpServers": {
    "capiau-talho": {
      "httpUrl": "http://127.0.0.1:8000/mcp?profile=full",
      "headers": {
        "Authorization": "Bearer SEU_TOKEN_LOCAL"
      },
      "timeout": 120000
    }
  }
}
```

### 6. DeepSeek Harness (`dsh`)

Template: `src/mcp/configs/dsh.cordis.patch.yml` (trecho para mesclar na seção `mcp_servers` do `cordis.yml`).

Alternativa Streamable HTTP direta:

```yaml
mcp_servers:
  capiau-talho:
    enabled: true
    transport: http
    url: "http://127.0.0.1:8000/mcp?profile=full"
    headers:
      Authorization: "Bearer SEU_TOKEN_LOCAL"
```
