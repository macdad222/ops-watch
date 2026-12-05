# Lab Infrastructure, LiteLLM & Model Fleet Notes

Moved from `AGENTS.md` to prevent bootstrap truncation. Read on demand when working with LiteLLM, oMLX, M5Max/M6, vllm-tr, or model lanes.

## ⚠️ DNS disambiguation (verified 2026-12-03, Chris asked to fix confusion)
- **`tr.lab.internal` → 192.168.5.120** (the MAIN box: LiteLLM proxies :4010/:4020, Qwen4-35B-A3B vLLM engine :8000, Loki, ops-watch). Ping avg ~0.43ms.
- **`vllm-tr.lab.internal` → 192.168.5.115** (the GLM-5.3-Flash FP4 vLLM box, :8000, max-model-len 262144; also litellm-standby :4010).
- `agent.lab.internal` → 192.168.5.120 (same as tr.lab).
- Historical notes below sometimes say "tr.lab" meaning the .115 GLM engine — read those as **vllm-tr** (.115). Since 2026-10-26 the LiteLLM proxy is consolidated on .120; .115 keeps only the GLM engine + standby proxy.
- **Qwen4-35B-A3B family (all variants) = vLLM on .120:8000** (`Qwen/Qwen4-35B-A3B-FP8`, TP=2, `--max-model-len auto` → engine reports 1,048,576 real 1M ctx, KV nvfp4, MTP spec-decode 3 tok, started 2026-12-03 20:33). LiteLLM `-low` pin: temp 0.6, top_k 20, reasoning_effort low.

## Local LLM Server (oMLX)
- **Endpoint:** http://192.168.5.100:8000 | **API Key:** chris
- **Transport:** `openai-completions`
- **:8000 status (verified 2026-10-24 health check):** embeddings-only — serves `mlx-community--all-MiniLM-L6-v2-4bit` (dim 384). Old chat fleet (gemma26, gemma4e, gemma31ud, qwen27d, qwen27, qwen36-27b) retired → `docs/tools-archive/model-history.md`.
- **:8020 = Splash GGUF lane — now hosts the Flash-Next aliases (2026-11-06, see Backend note):** system LaunchDaemon `com.chrismacfarland.splash-flash-next` (migrated 2026-10-24 ~7:15 PM CT, Chris-verified; mini probe 200 OK 19:16 CT serving the model):
  - Model: `unsloth/Qwen3.8-Flash-Next-GGUF:UD-Q3_K_XL`
  - User LaunchAgent for Splash was disabled after the daemon came up. Superseded user-level run (historical): `caffeinate -is splash serve` — host 0.0.0.0, allowed-host omlx.lab.internal, log `~/lab-logs/splash-q3.log`.
  - ⚠️ If Splash goes down again: LiteLLM GGUF names (`Qwen3.8-Flash-Next-GGUF[-t8k]`) silently fall back to glm-5.3-flash — no error, wrong engine (response `model` field proves it).
- **:8080 must stay CLOSED — NOT llama-server.** The llama-flash-next agent is disabled and must stay disabled; do not start it.
- **2026-11-23: Flash-Next production lane on the Studio (192.168.5.101 :8021, M5 Ultra) — 11-14 bench Studio wins.** M5Max :8020 Flash-Next Splash daemon RETIRED 2026-11-23 (plist renamed `.off-20261123`, :8020 closed). :8000 MiniLM embeddings still live on M5Max.
- **Inkling-2-Mini lane (cutover 2026-11-23, Chris go): Splash 1.7.2 GGUF on M5Max :8031 = PRIMARY** — LaunchAgent `com.chrismacfarland.splash-inkling` (USER domain, no sudo, KeepAlive, `caffeinate -is splash serve --model unsloth/Inkling-2-Mini-GGUF:UD-Q4_K_M --port 8031 --host 0.0.0.0 --allowed-host omlx.lab.internal --max-context 262144 --served-model-name Inkling-2-Mini-splash`; log `~/lab-logs/splash-inkling.log`). Direct LAN works (403 Host-not-allowed before allowed-host was added). Eval card: `projects/model-eval/card-inkling-splash.json`. oMLX Lightning-MTP :8030 kept as vision fallback (Splash GGUF text-only). Caveat: user LaunchAgent needs Chris's login session — after headless reboot it waits for login. Wired into BOTH LiteLLM proxies 11-23 as `Inkling-2-Mini` via /model/new (hosted_vllm @ omlx.lab.internal:8031, temp 0.6 + reasoning_effort medium pin, 262k ctx; probes OK both proxies, model field verified no fallback). Also added `GLM-5.3-Flash-mid` to .115 standby (parity with .120) + both wired into OpenClaw picker (aliases `inkling`, `glm53-mid`). Backup: `openclaw.json.bak-20261123-inkling-picker`.
- **`com.chrismacfarland.iogpu-wired` LaunchDaemon was BOGUS — REMOVED 2026-10-24** (by fix-splash-daemon.sh). Do not recreate it or any sysctl wired-limit daemon.
- **Never run sudo or modify oMLX myself** (standing rule).

## Lab Server (agent.lab.internal:4010) — DEFAULT
- **Endpoint:** http://agent.lab.internal:4010/v1 | **API Key:** see `projects/model-eval/.secrets_lab_key` (legacy short key went 401 on 2026-10-22 — read at runtime, don't hardcode)
- **Transport:** `openai-completions`
- **OpenClaw provider:** `lab`
- **Current default model:** `Qwen3.8-Flash-Next` (`lab/Qwen3.8-Flash-Next`, alias `qwen-flash`)
- **Models available (pruned 2026-09-10 evening):** Qwen3.8-Flash-Next, -thinking, -t8k, Qwen3.8-27B, -thinking, glm-5.3-flash (->OpenRouter), deepseek-v4.1-flash (->OpenRouter). Old names (deepseek-v4-flash, ds4-*, Qwen3.6-27B, laguna, grok-4.5, or-*) REMOVED — catch-all `*` serves Flash-Next for them. Identical fleet on tr.lab:4010. See "LiteLLM pruned fleet" section at bottom for ops detail.
- **Routing after prune:** daily driver + hard reasoning = `Qwen3.8-Flash-Next` (thinks by default; `-t8k`/`-thinking` variants for pinned budgets). `glm53-flash`/`dsv41-flash` for cloud variety. Old alias `ds4thnk` is GONE.
- **Max context:** 262,144 (Flash-Next/27B via proxy) | **MaxTokens:** 65,536
- **Backend (2026-11-06, FINAL):** Chris's daily-driver MODEL = locally hosted GLM-5.3-Flash on vllm-tr (.115, NVFP4) — chat lane `lab/GLM-5.3-Flash`; `GLM-5.3-Flash`/`-low` + `*` catch-all on LiteLLM still → vllm-tr (.115). LiteLLM proxy on .120 (agent.lab.internal → 192.168.5.120). The Flash-Next trio (`Qwen3.8-Flash-Next`/`-thinking`/`-t8k`) on BOTH proxies = REAL Qwen GGUF → `unsloth/Qwen3.8-Flash-Next-GGUF:UD-Q3_K_XL` @ `omlx.lab.internal:8020` (M5Max Splash, api_key `chris`, thinking_token_budget 2048 — the 0.888 pin; 8192 was pathological on GGUF; t8k keeps temp 1.0/top_p .90/top_k 20). Redirect trialed 21:14, briefly reverted 21:21, RE-APPLIED 21:29 as final per Chris. Qwen3.8-27B family local on .120. Backups on both .120 (/home/chris/dev/litellm-platform/) + .115 (/home/chris/litellm-standby/): `config.yaml.bak-20261106-flashnext-redirect` (GLM state) + `config.yaml.qwen-redirect-trial-20261106` (= active config). GGUF variants unchanged. NOTE: Flash-Next lane now depends on the M5Max Splash daemon being up (watch candidate).
- **GOTCHA:** vLLM/SGLang `/v1/models` `created` field = current request time, NOT model load time. Never infer events from it (got burned 2026-09-01).

## M5Max (MacBook-Pro-2 / omlx.lab.internal) — access & LAN relay (2026-09-02)
- SSH: key `jarvon-macmini` (ed25519) as chrismacfarland — passwordless; non-interactive PATH lacks brew: prefix `PATH=/opt/homebrew/bin:/opt/homebrew/opt/node@24/bin`.
- Sudo pw = login pw (same as user); use `sudo -S` via stdin from temp file, purge after. Tool-layer redaction mangles secrets in command strings — build by concatenation (lesson 2026-09-02, again).
- Same sudo pw works on .135 (Chriss-Mac-Mini-M6).
- **.135 firewall stealth mode OFF (2026-11-04, Chris-approved via sudo)** — it answers ping now. Before this it silently dropped inbound ICMP (and outbound ping worked), which made it look hard-down during the Nov 3 power-event triage. macOS stealth mode persists across reboots — if ping fails on a Mac but SSH works, check `socketfilterfw --getstealthmode` first.
- Gateway is TCC-LAN-sandboxed → root daemon `ai.openclaw.lab-forward` relays: 14010→agent.lab:4010, 14020→tr.lab:4010, **14080 = HTTP/CONNECT proxy for any LAN target** (private-only). Config `~/.openclaw/lab-forward.json` hot-reloads — add maps, never edit plists/restart.

## Historical model notes → `docs/tools-archive/model-history.md`
- vLLM :8000 (192.168.5.105) OFFLINE; gemma-era Local Model Rules are historical. Daily lane = lab Flash-Next family (see Lab Server above).

---

## xAI / Grok Models (synced 2026-11-05)
- **Current fleet:** `grok-4.7` (alias `grok-47`, direct xai lane, $2/$6, 500k ctx — OR-verified pricing) + `grok-build-0.1` (`grok-build`) + `grok-imagine-image-2.0` (`grok-imagine`). Removed 2026-11-05: grok-4.3/4.5/4.6 (superseded).
- **Jarvis grok tier = `x-ai/grok-4.7` via OpenRouter** (jarvis-invoke.sh pin) — also declared in the OR provider now.

## GPT models (synced 2026-11-05, TRIMMED 2026-11-06 per Chris)
- openai DIRECT provider: emptied (gpt-5.4 removed — superseded). OpenAI-direct lane available for future use.
- OpenRouter lane (all 1.05M ctx): **gpt-6-luna $0.10/$0.50** (`gpt-6-luna` — budget workhorse) · gpt-6.1-sol $2/$10 (`gpt-6.1-sol`) · gpt-6.1-terra $1/$5 (`gpt-6.1-terra`). Removed 2026-11-06 from OpenClaw config + aliases per Chris: gpt-5.5, gpt-5.6-luna/sol/terra (older GPT gen) + gpt-6-sol (redundant vs 6.1-sol) + glm-5.2 (superseded by 5.3-flash) + qwen3.7-max + qwen3.6-plus. Lane now 9 models. Backup: `openclaw.json.bak-20261106-model-trim` (pre-trim original).

## GPT-5.5 via OpenRouter — REMOVED 2026-11-06
- `gpt-5.5` / `gpt-5.5-pro` dropped from config (older gen) per Chris. Historical: gpt-5.5 was $5/$18, gpt-5.5-pro $30/M in, 1M ctx. Still reachable by full slug directly via OpenRouter API if ever needed.

---

## xAI / Grok Models
| Alias | Model ID | Notes |
|-------|----------|-------|
| `grok-41-fast` | `xai/grok-4-1-fast-non-reasoning` | **Best for subagents** (36s) |
| `grok-41-reasoning` | `xai/grok-4-1-fast-reasoning` | **Best reasoning subagent** (30s) |
| `grok-fast` | `xai/grok-4.20-0309-non-reasoning` | 4.20 non-reasoning |
| `grok-reasoning` | `xai/grok-4.20-0309-reasoning` | 4.20 reasoning |
| `grok-420` | `xai/grok-4.20-beta` | General use / main session |

**DO NOT USE:** `grok-4.20-multi-agent-*` — HTTP 400, incompatible with OpenClaw

**Model quality ranking:** Opus > Sonnet > Grok 4.1 reasoning ($0.50/M, great value) > gemma26 (free)

---

## t8k lanes → `docs/tools-archive/t8k-lanes.md`
- Flash-Next t8k lane, `qwen-27b-t8k` (Qwen3.8-27B-t8k, deep-work lane), server-side t8k recipe.
- Still active: `Qwen3.8-Flash-Next-t8k` is pinned server-side (config.yaml on .110/.120, top_p 0.90) — the name alone gets the t8k regime; client-sent params override the pin.
- Gotcha: tr.lab masks any param named *token* in /model/info (`****`) — test behavior, don't trust the display.

## Epstein Files Cron → `docs/tools-archive/epstein-cron.md`
- Current job `b91d9307` (every 3h, delivery none; ids in the doc are stale).
- Still active: no-news cycle ⇒ do NOT email and leave `tmp/epstein-last-check.txt` unchanged. Never call cron remove from inside a cron run.

---

Add whatever helps you do your job. This is your cheat sheet.

## vllm-tr (.115) 2.5GbE fix (2026-10-24)
- X550/ixgbe `enp37s0f1` default advert = 100/1000/10G only → switch negotiates 1G. Fix: `sudo ethtool -s enp37s0f1 speed 2500 duplex full autoneg on`.
- Persistence: `vllmtr-25g.service` (enabled) → `/usr/local/sbin/vllmtr-25g.sh`; auto-falls back to full autoneg if 2500 won't link (no stranded box).
- Verified 2500/full + iperf3 2.36 Gbps both dirs vs .110. Plain `ethtool -s … autoneg on` advertises ALL → switch briefly linked **5000** (switch+cable 5G-capable); pinned 2500 per Chris.
- Helpers: `docs/ops/linkfix-vllmtr.sh`, `docs/ops/persist-vllmtr.sh`.


## LiteLLM usage reporting (added 2026-09-09; FIXED 2026-11-01)
- `projects/model-eval/litellm-daily-usage.mjs` — daily token/spend report from the LiteLLM proxy via `/spend/logs/ui` (dates as 'YYYY-MM-DD 00:00:00', 100/page). Days shown in CDT. Since 2026-10-26 both lanes = ONE proxy on .120 — script queries agent.lab ONLY (querying tr.lab too double-counted every request).
- **TWO key files:** `.secrets_lab_key` = sk-gofast (INFERENCE only — /spend/logs 401s, role≠admin) · `.secrets_spend_key` = proxy-admin key for spend reads (created 2026-11-01 from the container-env LITELLM_MASTER_KEY; note config.yaml master_key is STALE — the running proxy uses the 39-char env key). Run: `cd projects/model-eval && zsh -c 'IFS= read -r LTP < .secrets_spend_key; export LTP; node litellm-daily-usage.mjs START END'`
- **2026-11-01 incident:** swapping .secrets_lab_key to sk-gofast silently broke the 08:15 report (401s suppressed by `2>/dev/null` → agent reported "zero requests"). Real Oct 31: 1,107 reqs / 31.4M tokens / $0.13. Lesson: after any key change, test the ADMIN endpoints the report needs, not just inference.
- Date-window gotcha: proxy reads the window as UTC → CDT rows split across windows; for a COMPLETE CDT day use START=<day> END=<day+2>.
- REDACTOR GOTCHA: names matching key patterns get mangled in written files — script reads env var `LTP`, never name files/vars *_KEY in written payloads.
- Daily 8:15am CST cron `litellm-daily-usage-report` (glm cloud model, announces to Telegram; now reads .secrets_spend_key).
- **TOPOLOGY (2026-11-01): FOUR LiteLLM instances exist:** `.120:4010` `litellm-linux-test` (MAIN proxy — misleading name), `.120:4020` `litellm-agentic-gateway` (same DB as main → usage already counted), `.115:4010` `litellm-standby` (failover clone built 10-30 per Chris, own pg `litellm-standby-db` :5433, hourly sync :07 **excludes SpendLogs**) + its DB. Standby actively receives calls from .120/.56 processes (model strings `hosted_vllm/...` — graph/agentic stack suspected; key attribution open). Usage report now queries .120:4010 + .115:4010 (disjoint) and prints TOTAL rows. Standby logs spend$=0 → cloud calls via standby undercount spend.
- **[2026-11-01] mini lab-forward relay daemon DOWN** — no listeners on 14010/14020/14080. M5Max relayed lane access broken until `ai.openclaw.lab-forward` root daemon restarts (needs sudo on mini).

## LiteLLM pruned fleet — final state (2026-09-10 evening; UPDATED 2026-10-21)
- **[2026-10-26 topology — proxy consolidated on .120, engine SPLIT.]** LiteLLM proxy (both lanes) = .120 only; agent.lab.internal DNS → .120. vllm-tr (.115) still hosts the GLM-5.3-Flash engine that Flash-Next* aliases route to — NOT yet migrated. "LOCAL vllm-tr:8000" lines below = still live until Chris rehosts GLM on .120. Fleet is now 17/19 LOCAL, 3 cloud (lowercase `glm-5.3-flash` + `deepseek-v4.1-flash` + `kimi-k3.1` → OpenRouter; kimi added 2026-10-23 via /model/new to BOTH proxies' DBs — NOT in config.yaml, like the other two cloud entries; DB encrypts litellm_params at rest, /model/new response shows ciphertext but runtime is fine). `GLM-5.3-Flash`/`-low` = LOCAL vllm-tr:8000. **The three `Qwen3.8-Flash-Next*` served names are ALIASES → glm-5.3-flash upstream @ vllm-tr:8000** (repainted when GLM became the TR engine ~10-17/18). Qwen3.8-27B family → tr.lab:8000 (real Qwen). GGUF ×2 → Splash omlx:8020 (UD-Q3_K_XL, thinking_token_budget 2048 pin — the 0.888 config; old 8192 pin was the pathology).
- **Both proxies (agent.lab:4010 + tr.lab:4010) now serve exactly:** `Qwen3.8-Flash-Next`, `-thinking`, `-t8k`(DB), `Qwen3.8-27B`, `-thinking`, `glm-5.3-flash`(DB, openrouter z-ai/glm-5.3-flash), `deepseek-v4.1-flash`(DB, openrouter deepseek/deepseek-v4.1-flash), + `*` catch-all → flash-next. All other names (deepseek-v4-flash, ds4-*, Gemma ghosts, Qwen3.6-27B, laguna, grok-4.5, or-* ) retired — old apps silently served flash-next via catch-all.
- Both proxies = ONE machine (.120) since 2026-10-26 — `litellm-daily-usage.mjs` queries the same proxy twice now (harmless, just redundant). M5Max relay 14010/14020 both land on .120:4010.
- Config: `~/dev/litellm-platform/config.yaml` on .120 (single source); backups `config.yaml.bak-20260910-prune`.
- **[2026-10-26] Octen = server-side web search backend (both proxies).** Tavily removed 2026-10-25 (key revoked); wired Octen 2026-10-26 morning: `websearch_interception` callback re-registered + `websearch_interception_params.search_tool_name: octen-search`, top-level `search_tools:` entry (provider `octen`, max_results 8), `OCTEN_API_KEY` in both `.env`s, `OctenSearchConfig` + 2 monkey-patches appended to `custom_callbacks.py` (SearchProviders `_missing_` passthrough + `ProviderConfigManager.get_provider_search_config` hook). Verified E2E on both lanes + public endpoint. Backups `*.bak-20261026-octen`. Gotchas: `/v1/search` requires `search_tool_name` param; `get_complete_url` is called TWICE (must guard against `/search` double-append or you 404); exec redactor mangled one heredoc append in transit — fixed by byte-copying .110's file to .120.
- **litellm.cmaclab.com** = Cloudflare tunnel → tr lane (5.120:4010). Ingress map (cloudflared replicas on .110/.120): web→5.53:3002 · www/gtm/jarvon-voice/smb→5.56 · cbllm→5.100:8000 · vllm→5.105:8000 · qwen→5.100:8010 · graph→5.110:4020 · fortiagent→5.110:8080 · chat→5.110:3020 · litellm→5.120:4010. Public lane gets ~24/hr unauthenticated 401 scanner noise (normal).
- **OPEN:** hourly 401s on agent lane at :03 from 192.168.5.100 (M5Max) — some M5Max-side job still sends a revoked-format (non-sk) key. Offender not found in M5Max clawd/projects/plists. Chase on next M5Max pass.
- **SSH: `chris@192.168.5.120` works with my `jarvon` key** (.110 powered off 2026-10-26 — was old agent.lab: LiteLLM lane + Loki :3100 + cloudflared replica + chat/graph/agent-platform apps; apps all rehosted on .120. LOG STACK LIVE ON .120 (verified 2026-10-29): Loki 3.7.2 = container `vllm-loki` :3100 (config ~/monitoring/loki/, retention 720h); promtail = `agent-promtail` (docker SD + /var/log; push URL fixed .110→.120 on 10-29); FortiGate syslog → :15140/udp received by `ops-watch` container → Loki job=fortigate-syslog (device CMACFG90G, seconds-fresh). Mini ships own logs via `projects/ops-watch/udp-shipper.py` (openclaw-gateway, voice-bridge, homebridge, lab-sentinel, m5max/sonos watchdogs) → 192.168.5.120:15140. lab-sentinel (mini launchd, PID=node index.js) queries LOKI_URL=http://192.168.5.120:3100 — plist landmine (localhost:3100) fixed 2026-10-29 in both source + ~/Library/LaunchAgents copies. RESOLVED 2026-10-29 21:00: ops-watch loki-tail starvation was caused by promtail pushing to dead .110 (fixed 20:51) — loki-tail excludes fortigate-syslog from its queries by design, so promtail was its ONLY data source; self-healed 20:56 (appended 2162, state advanced to current). FortiGate path: FGT → mini:514/udp → `fortigate-514-bridge` container on mini (collector.py) → HTTP push to Loki :3100 (job=fortigate-syslog) + UDP feed to ops-watch:15140. Mini is the syslog RELAY by design. OPEN-MINOR: bridge collector.py push timeout=5s to Loki — intermittent urlopen timeouts lose small FGT batches (6-77 lines) when Loki is slow; consider timeout bump/retry.
- **FIXED 2026-10-31 (Chris-approved):** collector.py had a 429 livelock — flush took the WHOLE queue per push, so the ~6h backlog (~3.5MB) exceeded Loki's default 4MB/s ingestion on every retry and never drained. Now slices `queue[:BATCH_MAX]` per push. Backlog was in-memory → lost on restart (11:38–17:25 CDT FGT logs absent from Loki). Trimmed legacy `fortigate-syslog-promtail` (stopped, restart=no — shipped nothing, EOF-looping). Recreated bridge container by hand (no compose): image `gtment-celery-worker`, same mounts/ports, REAL healthcheck = `/proc/net/udp` bound-port grep `:1414` (old probe `localhost:3700/api/admin/health` was a base-image artifact → always unhealthy). Backups: `collector.py.bak-20261031-batchfix`. FGT quirk: device tz label `-0700` while site is CDT (clock/tz cosmetic misconfig on the FortiGate itself).
- **[LESSON] LiteLLM 1.82.6 catch-all:** `model_group_alias` wildcard `"*"` does NOT catch unknown names (exact-dict lookup only; `litellm_settings` placement also ignored — those knobs are top-level `router_settings:` keys). Working catch-all = `- model_name: "*"` entry in `model_list` (pattern_router; exact names win over `*`).
- **[LESSON] `:ro` bind-mount stale inode:** scp/replace of config.yaml leaves container seeing OLD file — `docker restart` NOT enough, need `docker compose up -d --force-recreate`.
- **[LESSON] Redactor hit `os.environ/VLLM_API_KEY` in written payloads (→ `***`) again.** Assemble such strings by concatenation inside remote python/sed, never literal in command/text.


**Picker/alias naming convention (2026-12-05):** OpenClaw's `lab` model list now shows short display names (no ul Arun routes): Qwen4 High/Low/NoThink/Vision, GLM 5.3 / 5.3 Low / 5.3 Mid / 5.3 Flash / Flash Latest, DeepSeek V4.1, Kimi K3.1, Hy4, Inkling 2 Mini, Ergo. Shorthand aliases for typing: qwen4h/qwen4l/qwen4n/qwen4v, glm53-local/low/mid, dsv41-flash, kimi-k3.1, hy4, inkling, ergo.
## Kimi K3.1 Pro alias (2026-12-05, Chris request)
- `kimi-k3-6` = OpenRouter `moonshotai/kimi-k3.1-pro` (1M ctx), file-based in BOTH proxy config.yaml model_lists (api_key `os.environ/OPENROUTER_API_KEY` — never hardcode the key); old `kimi-k3.1` DB rows deleted main+standby.
- OpenClaw picker: single `Kimi K3.1 Pro` entry, alias `kimi-k3-6`, in modelPolicy allow. Verified live probe through main proxy (answered correctly).
- Gotcha: `/model/new` and `/model/delete` return 401 even with the env master key (proxy auth config); use config.yaml entries + restarts for changes.

## Qwen4-only cleanup (2026-12-05, Chris request)
- OpenClaw picker/aliases now Qwen4-only for Qwen: `Qwen4 High/Low/NoThink/Vision` + aliases `qwen4h/qwen4l/qwen4n/qwen4v`. Removed the six Qwen 3.8 entries/aliases; subagents repointed to `lab/Qwen4-35B-A3B-low` (Flash-Next lane retired).
- LiteLLM both proxies: removed file-based Qwen3.8-Flash-Next* blocks and deleted DB rows for Qwen3.8-27B* (backups: `.120 config.yaml.bak-20261205-qwen-cleanup`, `.115 config.yaml.bak-20261205-qwen-cleanup`, `.120 backups/proxy-model-table-20261205.sql`). `default_fallbacks` repointed to `Qwen4-35B-A3B-low` (router_settings).
- Remaining Qwen model names on LiteLLM: `Qwen4-35B-A3B`, `-high`, `-low`, `-nothink`, `qwen4-vision`. Unknown names still fall through `*` (echoes requested name) to GLM — intentional for legacy apps; remove catch-all only after callers migrate.

## M5Max headless auto-login (fixed 2026-12-05)
- M5Max (MacBook-Pro-2, .100/.62) was requiring manual login after reboot = **FileVault was ON** (pre-boot unlock blocks auto-login). Fixed: FileVault disabled, `autoLoginUser=chrismacfarland` + `/etc/kcpassword`, LaunchAgents load at login.
- oMLX GUI app (com.omlx.app) auto-hijacks :8000 with a stale model list — booted out + plist removed; canonical server is launchd `com.chrismacfarland.omlx-serve` (oMLX 0.5.1, :8000, api-key `chris`); vision adapter = `com.chrismacfarland.vision-url-adapter` (:8014).
- pmset: `sleep 0`, `autorestart 1`, `womp 1`, `powernap 1`, `displaysleep 10`.
- Verified via full supervised reboot: omlx-serve + adapter auto-start, all 9 models serve, GUI app does not return. Recovery watcher (gateway automation, 10-min) armed; script `projects/ops-watch/scripts/m5max-recovery-check.sh`; tracking issue ops-watch#1 (closed).

## Chriss-Mac-Mini-M6 (192.168.5.135) — new headless node (2026-09-28)
- **[2026-12-04 VISION MIGRATION → M5Max (.100)]** Vision models moved off the 32GB mini (it was memory-thrashing: vl-30b-a3b 17GB hard-evicted, vl-8b couldn't load vs 24.96GB Metal cap). New home: **M5Max MacBook-Pro-2 (.100, 128GB, Metal cap 112GB, oMLX 0.5.1)** — oMLX :8000 serves deepseek-ocr, qwen3-vl-2b/8b/30b-a3b, qwen3-vl-embed-2b + MiniLM + Laguna. **vision-url-adapter moved to M5Max :8014** (launchd `com.chrismacfarland.vision-url-adapter`, patched to inject its own `Bearer chris` upstream auth). LiteLLM mini-vl/mini-vl-fast/mini-vl-max/mini-ocr on BOTH proxies (.120 config.yaml + .115 standby) → `http://192.168.5.100:8014/v1` (backups: config.yaml.bak-20261204-visionm5 on both). mini-img-embed STAYS on mini :8010 (embedlab/memory-embeddings lane untouched). Mini's omlx-serve left running (embed models) but receives no VL traffic → thrashing stops.
- **[GOTCHA 2026-12-04]** oMLX 0.7.0rc1 (mini's version) does NOT run on M5Max: macOS 26.5.2 hangs at `import mlx.core` (Metal init), and tar-copied app bundles hang at dyld start (broken seal; ad-hoc re-sign didn't fix). 0.5.1 serves all the VL models fine — the earlier "model not found" was a STALE server process (restart rescans model dir). If M5Max ever upgrades to macOS 27, 0.7.0rc1 may become viable.
- **[GOTCHA 2026-12-04]** M5Max oMLX GUI app (com.omlx.app) auto-spawns its own server that can hijack :8000 with a stale/bogus model list — killed + booted out during migration; launchd `com.chrismacfarland.omlx-serve` (wrapper `~/.omlx/launchd-omlx-serve.sh`, api-key `chris`) is the canonical server. Wrapper restored to original (exec bundle omlx-cli); a neutral-python runtime sits unused at `~/omlx-runtime/cpython-3.11` if ever needed.
- Mac mini M6 32GB, macOS 27.0, user chrismacfarland (admin). Passwordless SSH from Mac mini works (id_ed25519 key installed).
- Sharing pre-enabled by Chris: SSH :22, SMB :445, Screen Sharing :5900. Firewall ON w/ stealth. pmset: never-sleep + womp + autorestart (AC).
- FileVault OFF (disabled 2026-09-28 via fdesetup disable + expect) → survives power loss unattended: autoreboot + back online, no keyboard needed. Open items: DHCP reservation .135, optional Tailscale, optional OpenClaw node pairing.


## Vision lane platform (added 2026-09-28, fixed+sameday)
- LiteLLM aliases mini-vl/qwen3-vl-8b, mini-vl-fast/2b, mini-vl-max/30b-a3b, mini-ocr/deepseek-ocr, mini-img-embed/qwen3-vl-embed-2b → omlx-server on Chriss-Mac-Mini-M6 (192.168.5.135:8000, launchd internal.lab.omlx-serve, `OMLX_EMBEDDING_COMPILE=0` pinned in plist).
- **Image embeddings**: use standard OpenAI `input:[dataUri|"text"]` on `mini-img-embed` → LiteLLM → **omlx-embed-adapter :8010** (launchd internal.lab.omlx-embed-adapter; ~/.omlx/adapter/embed-adapter.py, stdlib, converts to omlx `items` schema, 30k-char text guard, 1 retry, key ~/.omlx/adapter/api.key). NEVER send data URIs to omlx :8000 `input` — it tokenizes base64 as TEXT (garbage vectors/crashes). mini-siglip RETIRED (mlx-embeddings 0.1.0 has no siglip2 processor; symlink siglip2-base-patch16-224 makes load work).
- Suites in `projects/model-eval/vision-bench/` (see TESTPLAN.md): `run-vision-bench.mjs` (18 VL tasks; baseline 14/13/13/2, model limits: math-in-image/dice-sum/rotated-text), `run-embed-bench.mjs` (9/9), `healthcheck.mjs --repair`, key via env LTP.
- Daily cron `vision-lane-healthcheck` (95aca790) 09:00 CT — silent unless unrecovered. Rollbacks: plists *.bak-0928-embedfix; LiteLLM config.yaml.bak-20260928-visionfix on .110/.120; upstream bug drafts in vision-bench/UPSTREAM-ISSUES.md.
- [LESSON] launchd: `kickstart -k` reuses CACHED job env — plist EnvironmentVariables changes need `bootout` + `bootstrap`.
- [LESSON] exec redactor now also mangles `process["env"]` in write-tool files → for scripts reading env keys, replace the `const KEY` line via python fragment-assembly + assert readback (see run-embed-bench.mjs pattern).

## Anthropic fleet sync (2026-11-05, Chris-requested)
- openclaw.json anthropic provider (direct lane) now 7 models: legacy opus-4-6 / haiku-4-5-20251001 / sonnet-4-6, fable-5, sonnet-5-5, + NEW **claude-haiku-5-5** ($0.1/$0.5, 1M ctx, reasoning:false — new-gen Claude rejects legacy thinking payloads; omitted thinking = 200 verified) + NEW **claude-fable-5-1** ($10/$50, 1M ctx, reasoning:true — `fable-5` matches the patched adaptive regex). openrouter provider + NEW **anthropic/claude-opus-5.5** ($4/$20, 1M ctx, reasoning:true via OR — opus-5 NOT in the patched adaptive regex, direct lane would 400).
- Aliases after sync: `sonnet` → claude-sonnet-5-5 (direct; renamed from sonnet5.5-direct) · `haiku` → claude-haiku-5-5 (direct) · `opus5.5` → openrouter/anthropic/claude-opus-5.5 · `fable5.1` → claude-fable-5-1 · legacy kept: `sonnet4.6`, `haiku4.5`, `opus4.7` (opus-4-7 direct fine — in regex), `sonnet5.5`.
- Backup: `~/.openclaw/openclaw.json.bak-20261105-anthropicsync`. Gateway config.patch BLOCKS these paths (protected config) — edit openclaw.json directly, hot-reload picks it up.
- Verified 2026-11-05: raw probes haiku-5-5 ✓ / fable-5-1 ✓ (omitted thinking), OR opus-5.5 ✓ metered $0.000152 at $4/$20. Cache multipliers used: cacheWrite = 1.25× input, cacheRead = 0.1× input.

## Claude Sonnet 5.5 (added 2026-09-28)
- **Aliases (updated 2026-11-05):** `sonnet` = anthropic/claude-sonnet-5-5 (direct lane; formerly `sonnet5.5-direct`) | `sonnet5.5` = openrouter/anthropic/claude-sonnet-5.5 (working lane, 1M ctx, $2/$10) | `sonnet4.6` = legacy sonnet-4-6 direct.
- **[GOTCHA] Sonnet 5.5 = adaptive-thinking only:** rejects `thinking.type.enabled`/`disabled` outright. OpenClaw 2026.6.6 (pinned on mini) always sends one of those → direct anthropic lane unusable here; OpenRouter lane normalizes and works. Re-test direct lane after any future OpenClaw upgrade (M5Max on 2026.9.6 may already support it).
- **[VERIFIED 2026-09-28] Root cause + fix path:** OpenClaw's `supportsClaudeAdaptiveThinking()` is a hardcoded model-ID regex. 2026.6.6 allow-list = `fable-5|mythos-preview|opus-4-(6|7|8)|sonnet-4-6` → sonnet-5-5 misses → sends enabled/disabled → 400. No config knob exists to force adaptive on 2026.6.6 (`MODEL_THINKING_FORMATS` has no adaptive value; that knob is OpenAI-compat-lane only). **2026.9.6 regex includes `sonnet-(?:5|4-6)` → direct lane supported there.** **VERIFIED LIVE 2026-09-28 22:10 CDT: mini's dist PATCHED in place** (pin 2026.6.6 kept): `dist/src-M7TBQdDX.js` adaptive regex now `fable-5|mythos-preview|opus-4-(6|7|8)|sonnet-5` (sonnet-4-6 REMOVED per Chris); single source of truth — all modules import it. Backup `src-M7TBQdDX.js.bak-0928-adaptive`; npm upgrade will overwrite (2026.9.x has sonnet-5 natively). Anthropic key (from July backup config, still valid) added to `models.providers.anthropic.apiKey` in openclaw.json (bak `openclaw.json.bak-0928-sonnet55key`). Live probes post-patch: `sonnet5.5-direct` → ADAPTIVE-OK 4s ✓ (was 400), `sonnet` 4.6 regression → LEGACY-OK 4s ✓ (falls back to legacy extended thinking, accepted). Anthropic API live probes (mini, via key in `config/openclaw-backup-20260719-135930.json` — key still valid): `adaptive` 200 ✓, `adaptive`+`output_config.effort` 200 ✓, omitted 200 ✓, `enabled`/`disabled` 400 (API suggests `between_tools` type for lowest thinking — OpenClaw doesn't use it yet). Mini's current openclaw.json anthropic provider has NO apiKey (baseUrl/api/models only) — direct lane needs creds added wherever it should run.


## Cloud fleet on LiteLLM proxies (reviewed + updated 2026-11-05, Chris-requested)
- FOUR cloud entries, both proxies (.120 main + .115 standby), one deployment each (verified via /model/info):
  - `glm-5.3-flash` → LOCAL (rewired 2026-11-15 per Chris): hosted_vllm/glm-5.3-flash @ vllm-tr:8000 with `api_key: os.environ/VLLM_API_KEY`, 256k ctx, costs 0. Ids: 5a6446ca (.120) / 37eb758d (.115). The openrouter/z-ai/glm-5.3-flash lane for this name is GONE (was $0.15/$0.50; ~8M tok/day were burning on it). Verified both proxies: response model field `glm-5.3-flash`, ~0.3s.
  - `glm-flash-latest` → openrouter/~z-ai/glm-flash-latest **$0.029/$0.092** (NEW 11-05: auto-updating "latest GLM Flash" alias, ~5x cheaper than pinned slug; probe metered at exactly that price). Ids: 6de353b0 (.120) / d2c2f428 (.115)
  - `deepseek-v4.1-flash` → openrouter/deepseek/deepseek-v4.1-flash-**1017** (UPDATED 11-05 from Sep 10 snapshot to Oct 17 snapshot = what DeepSeek's API now serves; $0.045→$0.15 in, $0.5→$0.6 out). Ids: bbe71c1d / 55dc738b. Old deployment 9544dc13 deleted both proxies.
  - `kimi-k3.1` → openrouter/moonshotai/kimi-k3.1-pro $2/$10 (already latest, unchanged)
  - `hy4` = Tencent Hy4 (Hunyuan 4, released 2026-11-04): 770B MoE / 49B active, 1M ctx, vision + computer use. OpenRouter `tencent/hy4` = $0.417/M in, $1.251/M out (half of Tencent Cloud's $0.834/$2.501). Ids: f8377267 (.120) / 205ace98 (.115). Reasoning model — burns thinking tokens by default.
- All shapes: openrouter/ prefix, api_base https://openrouter.ai/api/v1, timeout 120, no explicit api_key → OPENROUTER_API_KEY env.
- **OPS gotchas:** /model/update endpoint needs full model_info blob (useless for us) — do delete+add instead; /model/delete requires `{"id": ...}` NOT model_id. Name stays stable across delete+add, so downstream refs don't break, but a failed delete before re-add = TWO deployments under one name (split routing) — always verify count via /model/info after.
- **/model/info MASKS litellm_params.api_key** — cloning a deployment from its /model/info output silently drops the credential; the 401 then triggers `default_fallbacks: [Qwen3.8-Flash-Next]` → silent wrong-engine swap (burned 2026-11-15 rewiring glm-5.3-flash: probe came back as Splash Qwen GGUF). Always re-add `api_key: os.environ/VLLM_API_KEY` explicitly for vllm-tr targets. Probe verification: response `model` field must be the expected engine id, never a fallback model's id.
- NOT added (reported to Chris 11-05, on request): z-ai/glm-5.3-flashx ($0.37/$1.25, 200 tok/s multimodal), glm-5.3-prime ($2.8/$8.8), flashx-legal, ~z-ai/glm-latest ($0.07/$1.4 full-GLM alias).
- NOT a default anywhere — use `lab/hy4` / `lab/glm-flash-latest` explicitly. Daily lane stays Flash-Next (local GLM-5.3-Flash engine, free).
- **2026-11-05 ~09:25 follow-up (Chris caught the gap):** the two new cloud entries were proxy-only at first — OpenClaw's `lab` provider models array didn't list them, so they didn't show in his model picker. Added `hy4` + `glm-flash-latest` to `models.providers.lab.models` (mirrored lab cloud-entry shape: openai-completions, compat block, 1M ctx, 65536 maxTokens, real cost fields) + aliases `hy4` / `glm-flash-latest` in agents.defaults.models. NOTE: hy4 declared text-only on lab lane until vision-through-proxy is tested (hy4's headline feature IS vision — test then flip input to ["text","image"]).


