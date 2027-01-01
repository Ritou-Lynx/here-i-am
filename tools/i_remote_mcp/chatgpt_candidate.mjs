#!/usr/bin/env node
// Source-only candidate builder. Never loads runtime configuration or manages services.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASELINE_COMMIT = '3ce7aacc75615faf31aab7d4d902598070ffa898';
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE_PREFIX = 'tools/i_core/test_fixtures/release_schema6/mcp_reader/legacy/';
export const SOURCE_INVENTORY = Object.freeze([
 ['i_remote_mcp/server.mjs','37f04a68147bd7a004fb97e7809c4a8171b081b9','adfc88126c6d7ee047fd7fed7eda6b3b536c9e1fe0baffafbedc290b6c5554d6',22374],
 ['i_remote_mcp/oauth.mjs','2597ddfe8a724812763595e2d4b43aadd65a5488','53dda48003b8b0b7da27c7a10895f31863398e1c42fe5e5ed017608f129755b5',19860],
 ['i_remote_mcp/diagnostics.mjs','0f78d2bbd75a250aec8ad6b53d6d8cbff90bd31d','b60230926d0fa8cbcf2cbfefa5667656190507d828fc953605837d8f04e5b4f7',5030],
 ['i_remote_mcp/mcp.mjs','6b1e0927ff81b9ae513259a6df0fb101e183586b','4bdd55dd3bd41e4ff0e16cdce08b2c58dce007d6fe6eaee51cc2110cdfc7d09b',20159],
 ['i_remote_mcp/writeback.mjs','3d4236b4b294f77b193e6c9030b96934e9e390f1','f2aac48db1cf61a44a0c9b5b28087b90894f03396cd52830a4428532944bc52a',29165],
 ['i_memory/i_memory_read.mjs','4181efc33dae883b56d1ec88ca3aad05a3a44cfa','cee185180b825a141b645a12ab1f1812a61b9eb7462c347465b7ac4449af4e28',21378],
].map(([path,blob,sha256,bytes])=>Object.freeze({path,blob,sha256,bytes})));
const MAIN_BLOBS = {diagnostics:'ab599709c3e8efe8594637c97c8cb6783adb05be',server:'c598b7329f95517ba9bf30777882d8a1913eb7c0',oauth:'f95e05ced4a5cdc119062c4a1dc7f90cfb85fc40',mcp:'aa60d5ab40da538d8f77a4f19eec0bdf9fac094a',writeback:'3d4236b4b294f77b193e6c9030b96934e9e390f1'};
// Literal reviewed compatibility hunks. No patch is inferred from the caller's working tree.
const PATCHES = {
  "server": [
    [
      "import { OAuthServer, revokeAll, setPassphrase } from './oauth.mjs';\n",
      "import { OAuthServer, chatgptEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\n"
    ],
    [
      "const DEFAULT_ALLOWED_ORIGINS = ['https://claude.ai', 'https://claude.com'];\n",
      "const DEFAULT_ALLOWED_ORIGINS = ['https://claude.ai', 'https://claude.com'];\nconst CHATGPT_ORIGIN = 'https://chatgpt.com';\nconst CHATGPT_CORS_HEADERS = ['accept', 'authorization', 'content-type', 'mcp-session-id', 'mcp-protocol-version'];\n"
    ],
    [
      "  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,\n",
      "  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,\n  chatgptEnabled = chatgptEnabledFromEnv(),\n"
    ],
    [
      "  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled });\n",
      "  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled });\n"
    ],
    [
      "  const origins = new Set([...allowedOrigins, oauth.issuer]);\n",
      "  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n"
    ],
    [
      "    if (origin && !origins.has(origin)) return sendJson(res, 403, { error: 'forbidden_origin' });\n",
      "    if (origin && !origins.has(origin)) return sendJson(res, 403, { error: 'forbidden_origin' });\n    // Only the explicitly enabled exact ChatGPT origin gets browser CORS.\n    // OPTIONS discloses no data; every actual MCP request still needs OAuth.\n    if (chatgptEnabled && origin === CHATGPT_ORIGIN) {\n      res.setHeader('Access-Control-Allow-Origin', CHATGPT_ORIGIN);\n      res.setHeader('Vary', 'Origin');\n      res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');\n      if (req.method === 'OPTIONS') {\n        const method = req.headers['access-control-request-method'];\n        const headers = String(req.headers['access-control-request-headers'] ?? '')\n          .split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);\n        if (!['POST', 'DELETE'].includes(method) || headers.some((value) => !CHATGPT_CORS_HEADERS.includes(value))) {\n          return sendJson(res, 403, { error: 'forbidden_preflight' });\n        }\n        res.setHeader('Access-Control-Allow-Methods', 'POST, DELETE');\n        res.setHeader('Access-Control-Allow-Headers', CHATGPT_CORS_HEADERS.join(', '));\n        return sendEmpty(res, 204);\n      }\n    }\n"
    ],
    [
      "  const publicUrl = args['public-url'] ?? process.env.I_REMOTE_MCP_PUBLIC_URL ?? `http://${host}:${port}`;\n",
      "  const publicUrl = args['public-url'] ?? process.env.I_REMOTE_MCP_PUBLIC_URL ?? `http://${host}:${port}`;\n  const chatgptEnabled = chatgptEnabledFromEnv();\n"
    ],
    [
      "    publicUrl,\n",
      "    publicUrl,\n    chatgptEnabled,\n"
    ]
  ],
  "oauth": [
    [
      "// 单用户最小 OAuth 2.1 授权服务器（claude.ai 自定义 connector 用）。\n",
      "// 单用户最小 OAuth 2.1 授权服务器（Claude 默认，ChatGPT 显式启用）。\n"
    ],
    [
      "export const WRITE_SCOPE = 'i.write';\n",
      "export const WRITE_SCOPE = 'i.write';\nexport const CHATGPT_CALLBACK_URI = 'https://chatgpt.com/connector_platform_oauth_redirect';\n"
    ],
    [
      "// 以后接 ChatGPT 等其他客户端时，用 I_REMOTE_MCP_EXTRA_REDIRECT_URIS（逗号分隔、精确匹配的 https 地址）追加。\n",
      "// ChatGPT 使用独立开关和稳定精确回调；其他客户端仍可显式追加精确 HTTPS 地址。\n"
    ],
    [
      "export function isAllowedRedirectUri(value, extra = extraRedirectUris()) {\n",
      "export function chatgptEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_CHATGPT_ENABLED;\n  if (value === undefined || value === '0') return false;\n  if (value === '1') return true;\n  throw new Error('invalid_chatgpt_mode');\n}\n\nexport function isAllowedRedirectUri(value, extra = extraRedirectUris(), chatgptEnabled = chatgptEnabledFromEnv()) {\n"
    ],
    [
      "  if (CLAUDE_AI_CALLBACKS.includes(value)) return true;\n",
      "  if (CLAUDE_AI_CALLBACKS.includes(value)) return true;\n  if (chatgptEnabled === true && value === CHATGPT_CALLBACK_URI) return true;\n"
    ],
    [
      "  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false }) {\n",
      "  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    this.chatgptEnabled = chatgptEnabled;\n"
    ],
    [
      "      issuer: this.issuer,\n",
      "      issuer: this.issuer,\n      authorization_response_iss_parameter_supported: true,\n"
    ],
    [
      "    if (!redirectUris.every((uri) => isAllowedRedirectUri(uri))) {\n",
      "    if (!redirectUris.every((uri) => isAllowedRedirectUri(uri, extraRedirectUris(), this.chatgptEnabled))) {\n"
    ],
    [
      "    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) {\n",
      "    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, extraRedirectUris(), this.chatgptEnabled)) {\n"
    ]
  ]
};
PATCHES.mcp = [['在 claude.ai 的 connector 设置里','在当前客户端的连接器设置里']];

// Contract B identity changes are literal, reviewed separately for the mainline
// and frozen legacy runtime. Mainline W3 code never enters the candidate.
const FRONTEND_PATCHES = {
  "mainline": {
    "server": [
      [
        "  createCoreFrontendClient,\n  createWriteback,\n  issuePhoneToken,\n  loadFrontendCredential,\n",
        "  createCoreFrontendClient,\n  createWriteback,\n  frontendDefinition,\n  issuePhoneToken,\n  loadFrontendCredential,\n"
      ],
      [
        "  diagnostic = () => {},\n  writeback = null,\n  coreRemember = null,\n  domainTools = null,\n",
        "  diagnostic = () => {},\n  writeback = null,\n  chatgptWriteback = null,\n  coreRemember = null,\n  domainTools = null,\n"
      ],
      [
        "  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[]).map(tool=>({...tool,requiredScope:tool.name==='capture_add'?'i.write':'i.read'}))];\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n",
        "  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[]).map(tool=>({...tool,requiredScope:tool.name==='capture_add'?'i.write':'i.read'}))];\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.\n  const chatgptDomainTools = (domainTools?.tools ?? []).filter(tool => ['week_get', 'day_get'].includes(tool.name));\n  const chatgptHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: chatgptWriteback,\n    frontend: 'chatgpt_web' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };\n  if (writeEnabled && !chatgptWriteback) {\n    chatgptHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:chatgpt_web'); };\n  }\n  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n"
      ],
      [
        "      let dataSourceFailed = false;\n      const response = await handleRpcMessage(message, {\n        handlers,\n        tools,\n        scopes: auth.scopes,\n        session,\n",
        "      let dataSourceFailed = false;\n      const response = await handleRpcMessage(message, {\n        handlers: auth.frontend === 'chatgpt_web' ? chatgptHandlers : handlers,\n        tools: auth.frontend === 'chatgpt_web' ? chatgptTools : tools,\n        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' } : {},\n        scopes: auth.scopes,\n        session,\n"
      ],
      [
        "  const coreUrl = String(args['core-url'] ?? process.env.I_CORE_URL ?? DEFAULTS.coreUrl).replace(/\\/+$/, '');\n  if (command === 'pair-core') {\n    // i_core 需临时以 I_CORE_PAIRING_CODE 启动（打开配对窗口）；这里输入同一个一次性配对码。\n    const code = (await readSecret('i_core 一次性配对码：')).trim();\n    if (!code) throw new Error('配对码为空');\n    const paired = await pairFrontendDevice({ coreUrl, pairingCode: code, stateDir });\n    process.stderr.write(`已配对 ${paired.device_id}；令牌保存在 ${stateDir}/core-frontend.json（勿提交）。\\n`);\n    return;\n  }\n",
        "  const coreUrl = String(args['core-url'] ?? process.env.I_CORE_URL ?? DEFAULTS.coreUrl).replace(/\\/+$/, '');\n  if (command === 'pair-core') {\n    const definition = frontendDefinition(args.frontend);\n    // i_core 需临时以 I_CORE_PAIRING_CODE 启动（打开配对窗口）；这里输入同一个一次性配对码。\n    const code = (await readSecret('i_core 一次性配对码：')).trim();\n    if (!code) throw new Error('配对码为空');\n    const paired = await pairFrontendDevice({ coreUrl, pairingCode: code, stateDir, frontend: definition.name });\n    process.stderr.write(`已配对 ${paired.device_id}；令牌保存在 ${stateDir}/${definition.credentialFile}（勿提交）。\\n`);\n    return;\n  }\n"
      ],
      [
        "    process.stderr.write('写回未启用（未配对 i_core 或 I_REMOTE_MCP_WRITEBACK=0），只开放只读工具。\\n');\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n",
        "    process.stderr.write('写回未启用（未配对 i_core 或 I_REMOTE_MCP_WRITEBACK=0），只开放只读工具。\\n');\n  }\n  let chatgptWriteback = null;\n  if (chatgptEnabled && process.env.I_REMOTE_MCP_WRITEBACK !== '0') {\n    const credential = loadFrontendCredential(stateDir, 'chatgpt_web');\n    if (credential) chatgptWriteback = createWriteback({\n      ledger: openLedger(resolve(stateDir, 'writeback.sqlite')),\n      frontend: 'chatgpt_web',\n      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'chatgpt_web' }),\n    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n"
      ],
      [
        "    diagnostic,\n    writeback,\n    ...loadWebDomainOptions(args['domain-config']),\n  });\n",
        "    diagnostic,\n    writeback,\n    chatgptWriteback,\n    ...loadWebDomainOptions(args['domain-config']),\n  });\n"
      ],
      [
        "    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n",
        "    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n"
      ]
    ],
    "oauth": [
      [
        "  'https://claude.com/api/mcp/auth_callback',\n]);\n\nconst STATE_SCHEMA_VERSION = 1;\n",
        "  'https://claude.com/api/mcp/auth_callback',\n]);\n\nfunction frontendForRedirectUri(redirectUri) {\n  return redirectUri === CHATGPT_CALLBACK_URI ? 'chatgpt_web' : 'claude_web';\n}\n\nfunction frontendForRegisteredClient(client) {\n  return Array.isArray(client?.redirect_uris)\n    && client.redirect_uris.length === 1\n    && client.redirect_uris[0] === CHATGPT_CALLBACK_URI\n    ? 'chatgpt_web'\n    : 'claude_web';\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n"
      ],
      [
        "      client_id: params.client_id,\n      redirect_uri: params.redirect_uri,\n      code_challenge: params.code_challenge,\n      resource: this.resource,\n",
        "      client_id: params.client_id,\n      redirect_uri: params.redirect_uri,\n      frontend: frontendForRedirectUri(params.redirect_uri),\n      code_challenge: params.code_challenge,\n      resource: this.resource,\n"
      ],
      [
        "    record.used = true;\n    record.family_id = familyId;\n    const tokens = this.#issueTokens(client.client_id, familyId, record.scope ?? SCOPE);\n    this.store.save();\n    return { status: 200, body: tokens };\n",
        "    record.used = true;\n    record.family_id = familyId;\n    const tokens = this.#issueTokens(client.client_id, familyId, record.scope ?? SCOPE, record.frontend ?? frontendForRedirectUri(record.redirect_uri));\n    this.store.save();\n    return { status: 200, body: tokens };\n"
      ],
      [
        "    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n    const tokens = this.#issueTokens(client.client_id, record.family_id, this.#limitScope(record.scope ?? SCOPE));\n    this.store.save();\n    return { status: 200, body: tokens };\n",
        "    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n    const tokens = this.#issueTokens(client.client_id, record.family_id, this.#limitScope(record.scope ?? SCOPE), record.frontend ?? frontendForRegisteredClient(client));\n    this.store.save();\n    return { status: 200, body: tokens };\n"
      ],
      [
        "  }\n\n  #issueTokens(clientId, familyId, scope) {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n",
        "  }\n\n  #issueTokens(clientId, familyId, scope, frontend = 'claude_web') {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n"
      ],
      [
        "      resource: this.resource,\n      scope,\n      expires_at: now + this.options.accessTokenTtlMs,\n    };\n",
        "      resource: this.resource,\n      scope,\n      frontend,\n      expires_at: now + this.options.accessTokenTtlMs,\n    };\n"
      ],
      [
        "      family_id: familyId,\n      scope,\n      expires_at: now + this.options.refreshTokenTtlMs,\n      rotated: false,\n",
        "      family_id: familyId,\n      scope,\n      frontend,\n      expires_at: now + this.options.refreshTokenTtlMs,\n      rotated: false,\n"
      ],
      [
        "    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return { ok: true, familyId: record.family_id, clientId: record.client_id, scopes };\n  }\n}\n",
        "    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n      ok: true,\n      familyId: record.family_id,\n      clientId: record.client_id,\n      frontend: record.frontend ?? frontendForRegisteredClient(this.store.state.clients[record.client_id]),\n      scopes,\n    };\n  }\n}\n"
      ]
    ],
    "mcp": [
      [
        "]);\n\nexport function listTools({ writeEnabled = false, coreRemember = false } = {}) {\n  return writeEnabled ? [...TOOLS, ...WRITE_TOOLS.map(tool=>coreRemember&&tool.name==='i_remember'?CORE_REMEMBER_TOOL:tool)] : [...TOOLS,...(coreRemember?[CORE_REMEMBER_TOOL]:[])];\n}\n\n",
        "]);\n\nexport function listTools({ writeEnabled = false, coreRemember = false, frontend = 'claude_web' } = {}) {\n  const writes = WRITE_TOOLS.filter(tool => frontend === 'claude_web' || tool.name === 'i_chat_turn')\n    .map(tool => tool.name === 'i_chat_turn'\n      ? { ...tool, description: tool.description.replace('claude_web', frontend) }\n      : coreRemember ? CORE_REMEMBER_TOOL : tool);\n  return writeEnabled ? [...TOOLS, ...writes] : [...TOOLS, ...(coreRemember && frontend === 'claude_web' ? [CORE_REMEMBER_TOOL] : [])];\n}\n\n"
      ],
      [
        "// ---------- 工具实现 ----------\n\nexport function createToolHandlers({ getReadModel, identityLoader = loadIdentity, now = () => Date.now(), timeZone, writeback = null, coreRemember = null }) {\n  const notes = coreRemember ?? writeback;\n  async function readNotes(method,...args) {\n    if(!coreRemember)return {items:await notes[method](...args)};\n",
        "// ---------- 工具实现 ----------\n\nexport function createToolHandlers({ getReadModel, identityLoader = loadIdentity, now = () => Date.now(), timeZone, writeback = null, coreRemember = null, frontend = 'claude_web' }) {\n  const notes = frontend === 'claude_web' ? coreRemember ?? writeback : null;\n  async function readNotes(method,...args) {\n    if(!coreRemember)return {items:await notes[method](...args)};\n"
      ],
      [
        "\n  handlers.i_chat_turn = async (args) => {\n    const phase = args.phase ?? 'start';\n    if (phase !== 'start' && phase !== 'end') throw new ToolInputError('phase 只能是 start 或 end');\n",
        "\n  handlers.i_chat_turn = async (args) => {\n    if (Object.keys(args).some(key => ['frontend', 'source', 'device_id', 'origin_device_id', 'sync_id'].includes(key))) {\n      throw new ToolInputError('invalid_chat_turn_arguments');\n    }\n    const phase = args.phase ?? 'start';\n    if (phase !== 'start' && phase !== 'end') throw new ToolInputError('phase 只能是 start 或 end');\n"
      ],
      [
        "      now: currentTime(now(), timeZone),\n      recent_messages: recent.map(projectMessage),\n      ...await recentNotes(),\n    };\n  };\n",
        "      now: currentTime(now(), timeZone),\n      recent_messages: recent.map(projectMessage),\n      ...(notes ? await recentNotes() : {}),\n    };\n  };\n"
      ],
      [
        "// 处理一条 JSON-RPC 消息；通知/响应返回 null。\nexport async function handleRpcMessage(message, {\n  handlers, session, logError = () => {}, tools = TOOLS, scopes = [READ_SCOPE], instructions = null,\n}) {\n  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {\n",
        "// 处理一条 JSON-RPC 消息；通知/响应返回 null。\nexport async function handleRpcMessage(message, {\n  handlers, session, logError = () => {}, tools = TOOLS, scopes = [READ_SCOPE], instructions = null, unavailableTools = {},\n}) {\n  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {\n"
      ],
      [
        "          version: SERVER_VERSION,\n        },\n        instructions: instructions ?? (tools.length > TOOLS.length ? SERVER_INSTRUCTIONS_WRITE : SERVER_INSTRUCTIONS),\n      });\n    }\n",
        "          version: SERVER_VERSION,\n        },\n        instructions: instructions ?? (tools.some(tool => tool.name === 'i_remember') ? SERVER_INSTRUCTIONS_WRITE\n          : tools.some(tool => tool.name === 'i_chat_turn') ? SERVER_INSTRUCTIONS_WRITE.replace('用户明确说“帮我记一下”时用 i_remember。', '')\n          : SERVER_INSTRUCTIONS),\n      });\n    }\n"
      ],
      [
        "      const tool = tools.find((t) => t.name === name);\n      const handler = tool && Object.hasOwn(handlers, name) ? handlers[name] : null;\n      if (!handler) return rpcError(id, -32602, `Unknown tool: ${String(name).slice(0, 64)}`);\n      if (typeof args !== 'object' || args === null || Array.isArray(args)) return rpcError(id, -32602, 'arguments must be an object');\n      if (tool.requiredScope && !scopes.includes(tool.requiredScope)) {\n",
        "      const tool = tools.find((t) => t.name === name);\n      const handler = tool && Object.hasOwn(handlers, name) ? handlers[name] : null;\n      if (!handler) return Object.hasOwn(unavailableTools, name)\n        ? rpcResult(id, toolError(unavailableTools[name]))\n        : rpcError(id, -32602, `Unknown tool: ${String(name).slice(0, 64)}`);\n      if (typeof args !== 'object' || args === null || Array.isArray(args)) return rpcError(id, -32602, 'arguments must be an object');\n      if (tool.requiredScope && !scopes.includes(tool.requiredScope)) {\n"
      ]
    ],
    "writeback": [
      [
        "import { DatabaseSync } from 'node:sqlite';\n\nexport const FRONTEND_NAME = 'claude_web';\nexport const FRONTEND_DEVICE_ID = `frontend:${FRONTEND_NAME}`;\nexport const FRONTEND_PLATFORM = 'external-frontend';\n",
        "import { DatabaseSync } from 'node:sqlite';\n\nexport const FRONTENDS = Object.freeze({\n  claude_web: Object.freeze({ name: 'claude_web', deviceId: 'frontend:claude_web', displayName: 'claude.ai 网页端', credentialFile: 'core-frontend.json' }),\n  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n\nexport function frontendDefinition(frontend = FRONTEND_NAME) {\n  if (!Object.hasOwn(FRONTENDS, frontend)) throw new WritebackInputError('invalid_frontend');\n  return FRONTENDS[frontend];\n}\nexport const FRONTEND_DEVICE_ID = `frontend:${FRONTEND_NAME}`;\nexport const FRONTEND_PLATFORM = 'external-frontend';\n"
      ],
      [
        "    CREATE INDEX IF NOT EXISTS notes_active_idx ON notes(status, updated_at_ms);\n  `);\n  const columns = new Set(db.prepare('PRAGMA table_info(turns)').all().map((c) => c.name));\n  if (!columns.has('sketch')) db.exec('ALTER TABLE turns ADD COLUMN sketch TEXT');\n",
        "    CREATE INDEX IF NOT EXISTS notes_active_idx ON notes(status, updated_at_ms);\n  `);\n  db.exec(\"CREATE TABLE IF NOT EXISTS thread_frontends (thread_id TEXT PRIMARY KEY, frontend TEXT NOT NULL)\");\n  const columns = new Set(db.prepare('PRAGMA table_info(turns)').all().map((c) => c.name));\n  if (!columns.has('sketch')) db.exec('ALTER TABLE turns ADD COLUMN sketch TEXT');\n"
      ],
      [
        "}\n\nexport function loadFrontendCredential(stateDir) {\n  const path = join(stateDir, 'core-frontend.json');\n  if (!existsSync(path)) return null;\n  const parsed = JSON.parse(readFileSync(path, 'utf8'));\n  if (parsed?.device_id !== FRONTEND_DEVICE_ID || typeof parsed.device_token !== 'string') {\n    throw new Error('core-frontend.json is invalid');\n  }\n  return parsed;\n",
        "}\n\nexport function loadFrontendCredential(stateDir, frontend = FRONTEND_NAME) {\n  const definition = frontendDefinition(frontend);\n  const path = join(stateDir, definition.credentialFile);\n  if (!existsSync(path)) return null;\n  const parsed = JSON.parse(readFileSync(path, 'utf8'));\n  if (parsed?.device_id !== definition.deviceId || typeof parsed.device_token !== 'string' || !parsed.device_token) {\n    throw new Error(definition.credentialFile + ' is invalid');\n  }\n  return parsed;\n"
      ],
      [
        "}\n\nexport async function pairFrontendDevice({ coreUrl, pairingCode, stateDir, fetchImpl = fetch }) {\n  const res = await fetchImpl(`${coreUrl}/v1/core/devices/pair`, {\n    method: 'POST',\n    headers: { 'content-type': 'application/json' },\n    body: JSON.stringify({\n      device_id: FRONTEND_DEVICE_ID,\n      display_name: 'claude.ai 网页端',\n      platform: FRONTEND_PLATFORM,\n      client_version: '0.1',\n",
        "}\n\nexport async function pairFrontendDevice({ coreUrl, pairingCode, stateDir, frontend = FRONTEND_NAME, fetchImpl = fetch }) {\n  const definition = frontendDefinition(frontend);\n  const res = await fetchImpl(`${coreUrl}/v1/core/devices/pair`, {\n    method: 'POST',\n    headers: { 'content-type': 'application/json' },\n    body: JSON.stringify({\n      device_id: definition.deviceId,\n      display_name: definition.displayName,\n      platform: FRONTEND_PLATFORM,\n      client_version: '0.1',\n"
      ],
      [
        "    throw new Error(`pairing failed: ${body?.error?.code ?? res.status}`);\n  }\n  saveJsonPrivate(join(stateDir, 'core-frontend.json'), {\n    device_id: FRONTEND_DEVICE_ID,\n    device_token: body.device_token,\n    core_node_id: body.core_node_id ?? null,\n    paired_at: new Date().toISOString(),\n  });\n  return { device_id: FRONTEND_DEVICE_ID, core_node_id: body.core_node_id ?? null };\n}\n\nexport function createCoreFrontendClient({ coreUrl, deviceToken, fetchImpl = fetch, timeoutMs = 10_000 }) {\n  return {\n    async submit(messages) {\n",
        "    throw new Error(`pairing failed: ${body?.error?.code ?? res.status}`);\n  }\n  saveJsonPrivate(join(stateDir, definition.credentialFile), {\n    device_id: definition.deviceId,\n    device_token: body.device_token,\n    core_node_id: body.core_node_id ?? null,\n    paired_at: new Date().toISOString(),\n  });\n  return { device_id: definition.deviceId, core_node_id: body.core_node_id ?? null };\n}\n\nexport function createCoreFrontendClient({ coreUrl, deviceToken, frontend = FRONTEND_NAME, fetchImpl = fetch, timeoutMs = 10_000 }) {\n  const definition = frontendDefinition(frontend);\n  return {\n    async submit(messages) {\n"
      ],
      [
        "            authorization: `Bearer ${deviceToken}`,\n          },\n          body: JSON.stringify({ device_id: FRONTEND_DEVICE_ID, messages }),\n          signal: AbortSignal.timeout(timeoutMs),\n        });\n",
        "            authorization: `Bearer ${deviceToken}`,\n          },\n          body: JSON.stringify({ device_id: definition.deviceId, messages }),\n          signal: AbortSignal.timeout(timeoutMs),\n        });\n"
      ],
      [
        "  ledger,\n  coreClient,\n  now = () => Date.now(),\n  rateLimiter = new RateLimiter(DEFAULT_RATE_LIMITS, now),\n}) {\n  const db = ledger;\n\n  function validateTurns(args) {\n",
        "  ledger,\n  coreClient,\n  frontend = FRONTEND_NAME,\n  now = () => Date.now(),\n  rateLimiter = new RateLimiter(DEFAULT_RATE_LIMITS, now),\n}) {\n  const db = ledger;\n  const definition = frontendDefinition(frontend);\n\n  function validateTurns(args) {\n"
      ],
      [
        "    const t = now();\n    return transaction(db, () => {\n      const thread = db.prepare('SELECT thread_id FROM threads WHERE thread_id = ?').get(threadId);\n      if (thread) db.prepare('UPDATE threads SET last_seen_ms = ? WHERE thread_id = ?').run(t, threadId);\n      else db.prepare('INSERT INTO threads(thread_id, created_at_ms, last_seen_ms) VALUES (?, ?, ?)').run(threadId, t, t);\n      const existingRows = db.prepare(`\n        SELECT role, turn_key, sketch, created_at_ms FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT ?\n",
        "    const t = now();\n    return transaction(db, () => {\n      const thread = db.prepare(\"SELECT thread_id, COALESCE(thread_frontends.frontend, 'claude_web') AS frontend FROM threads LEFT JOIN thread_frontends USING (thread_id) WHERE thread_id = ?\").get(threadId);\n      if (thread && thread.frontend !== frontend) throw new WritebackInputError('thread_frontend_mismatch');\n      if (thread) db.prepare('UPDATE threads SET last_seen_ms = ? WHERE thread_id = ?').run(t, threadId);\n      else {\n        db.prepare('INSERT INTO threads(thread_id, created_at_ms, last_seen_ms) VALUES (?, ?, ?)').run(threadId, t, t);\n        db.prepare('INSERT INTO thread_frontends(thread_id, frontend) VALUES (?, ?)').run(threadId, frontend);\n      }\n      const existingRows = db.prepare(`\n        SELECT role, turn_key, sketch, created_at_ms FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT ?\n"
      ],
      [
        "      if (!thread || existing.length === 0) {\n        // 新线程（Claude 丢了 thread_id 或新对话）：用最近 24 小时的全局轮次识别重传。\n        for (const row of db.prepare('SELECT turn_key FROM turns WHERE created_at_ms >= ?').all(t - LIMITS.globalDedupWindowMs)) {\n          known.add(row.turn_key);\n        }\n",
        "      if (!thread || existing.length === 0) {\n        // 新线程（Claude 丢了 thread_id 或新对话）：用最近 24 小时的全局轮次识别重传。\n        for (const row of db.prepare(\"SELECT turn_key FROM turns LEFT JOIN thread_frontends USING (thread_id) WHERE COALESCE(frontend, 'claude_web') = ? AND turns.created_at_ms >= ?\").all(frontend, t - LIMITS.globalDedupWindowMs)) {\n          known.add(row.turn_key);\n        }\n"
      ],
      [
        "          created = threadLast + Math.max(1, Math.floor((current - threadLast) * (index + 1) / (backfillCount + 1)));\n        } else created = current - (backfillCount - index);\n        insert.run(threadId, seq, turn.role, keys[start + index], `${FRONTEND_NAME}:${threadId}:${seq}`,\n          nextOriginSequence(db, t), characterId, created, turn.content, sketches[start + index], isCurrent ? 0 : 1);\n      });\n",
        "          created = threadLast + Math.max(1, Math.floor((current - threadLast) * (index + 1) / (backfillCount + 1)));\n        } else created = current - (backfillCount - index);\n        insert.run(threadId, seq, turn.role, keys[start + index], `${frontend}:${threadId}:${seq}`,\n          nextOriginSequence(db, t), characterId, created, turn.content, sketches[start + index], isCurrent ? 0 : 1);\n      });\n"
      ],
      [
        "    return {\n      sync_id: row.sync_id,\n      origin_device_id: FRONTEND_DEVICE_ID,\n      origin_sequence: Number(row.origin_sequence),\n      character_id: row.character_id,\n",
        "    return {\n      sync_id: row.sync_id,\n      origin_device_id: definition.deviceId,\n      origin_sequence: Number(row.origin_sequence),\n      character_id: row.character_id,\n"
      ],
      [
        "  async function flush() {\n    const rows = db.prepare(`\n      SELECT * FROM turns WHERE status = 'pending' ORDER BY origin_sequence LIMIT ?\n    `).all(LIMITS.maxPendingFlush);\n    let rejected = 0;\n    for (let i = 0; i < rows.length; i += LIMITS.coreBatch) {\n",
        "  async function flush() {\n    const rows = db.prepare(`\n      SELECT turns.* FROM turns LEFT JOIN thread_frontends USING (thread_id) WHERE status = 'pending' AND COALESCE(frontend, 'claude_web') = ? ORDER BY origin_sequence LIMIT ?\n    `).all(frontend, LIMITS.maxPendingFlush);\n    let rejected = 0;\n    for (let i = 0; i < rows.length; i += LIMITS.coreBatch) {\n"
      ],
      [
        "\n  return {\n    async chatTurn(args, { characterId }) {\n      const threadId = args.thread_id === undefined || args.thread_id === null || args.thread_id === ''\n        ? newId('t') : args.thread_id;\n",
        "\n  return {\n    frontend,\n    async chatTurn(args, { characterId }) {\n      const identityFields = ['frontend', 'source', 'device_id', 'origin_device_id', 'sync_id'];\n      if (Object.keys(args).some(key => identityFields.includes(key))) throw new WritebackInputError('invalid_chat_turn_arguments');\n      if (!coreClient) throw new WritebackInputError('frontend_not_paired:' + frontend);\n      const threadId = args.thread_id === undefined || args.thread_id === null || args.thread_id === ''\n        ? newId('t') : args.thread_id;\n"
      ],
      [
        "      const plan = planTurns(threadId, turns, characterId, phase);\n      const result = await flush();\n      const pending = Number(db.prepare(\"SELECT COUNT(*) AS n FROM turns WHERE status = 'pending'\").get().n);\n      return {\n        thread_id: threadId,\n",
        "      const plan = planTurns(threadId, turns, characterId, phase);\n      const result = await flush();\n      const pending = Number(db.prepare(\"SELECT COUNT(*) AS n FROM turns LEFT JOIN thread_frontends USING (thread_id) WHERE status = 'pending' AND COALESCE(frontend, 'claude_web') = ?\").get(frontend).n);\n      return {\n        thread_id: threadId,\n"
      ],
      [
        "\n    remember(args) {\n      const action = args.action ?? 'add';\n      if (!['add', 'update', 'delete', 'list'].includes(action)) {\n",
        "\n    remember(args) {\n      if (frontend !== FRONTEND_NAME) throw new WritebackInputError('frontend_forbidden:' + frontend);\n      const action = args.action ?? 'add';\n      if (!['add', 'update', 'delete', 'list'].includes(action)) {\n"
      ]
    ]
  },
  "legacy": {
    "oauth": [
      [
        "  'https://claude.com/api/mcp/auth_callback',\n]);\n\nconst STATE_SCHEMA_VERSION = 1;\n",
        "  'https://claude.com/api/mcp/auth_callback',\n]);\n\nfunction frontendForRedirectUri(redirectUri) {\n  return redirectUri === CHATGPT_CALLBACK_URI ? 'chatgpt_web' : 'claude_web';\n}\n\nfunction frontendForRegisteredClient(client) {\n  return Array.isArray(client?.redirect_uris)\n    && client.redirect_uris.length === 1\n    && client.redirect_uris[0] === CHATGPT_CALLBACK_URI\n    ? 'chatgpt_web'\n    : 'claude_web';\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n"
      ],
      [
        "      client_id: params.client_id,\n      redirect_uri: params.redirect_uri,\n      code_challenge: params.code_challenge,\n      resource: this.resource,\n",
        "      client_id: params.client_id,\n      redirect_uri: params.redirect_uri,\n      frontend: frontendForRedirectUri(params.redirect_uri),\n      code_challenge: params.code_challenge,\n      resource: this.resource,\n"
      ],
      [
        "    record.used = true;\n    record.family_id = familyId;\n    const tokens = this.#issueTokens(client.client_id, familyId, record.scope ?? SCOPE);\n    this.store.save();\n    return { status: 200, body: tokens };\n",
        "    record.used = true;\n    record.family_id = familyId;\n    const tokens = this.#issueTokens(client.client_id, familyId, record.scope ?? SCOPE, record.frontend ?? frontendForRedirectUri(record.redirect_uri));\n    this.store.save();\n    return { status: 200, body: tokens };\n"
      ],
      [
        "    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n    const tokens = this.#issueTokens(client.client_id, record.family_id, this.#limitScope(record.scope ?? SCOPE));\n    this.store.save();\n    return { status: 200, body: tokens };\n",
        "    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n    const tokens = this.#issueTokens(client.client_id, record.family_id, this.#limitScope(record.scope ?? SCOPE), record.frontend ?? frontendForRegisteredClient(client));\n    this.store.save();\n    return { status: 200, body: tokens };\n"
      ],
      [
        "  }\n\n  #issueTokens(clientId, familyId, scope) {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n",
        "  }\n\n  #issueTokens(clientId, familyId, scope, frontend = 'claude_web') {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n"
      ],
      [
        "      resource: this.resource,\n      scope,\n      expires_at: now + this.options.accessTokenTtlMs,\n    };\n",
        "      resource: this.resource,\n      scope,\n      frontend,\n      expires_at: now + this.options.accessTokenTtlMs,\n    };\n"
      ],
      [
        "      family_id: familyId,\n      scope,\n      expires_at: now + this.options.refreshTokenTtlMs,\n      rotated: false,\n",
        "      family_id: familyId,\n      scope,\n      frontend,\n      expires_at: now + this.options.refreshTokenTtlMs,\n      rotated: false,\n"
      ],
      [
        "    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return { ok: true, familyId: record.family_id, clientId: record.client_id, scopes };\n  }\n}\n",
        "    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n      ok: true,\n      familyId: record.family_id,\n      clientId: record.client_id,\n      frontend: record.frontend ?? frontendForRegisteredClient(this.store.state.clients[record.client_id]),\n      scopes,\n    };\n  }\n}\n"
      ]
    ],
    "writeback": [
      [
        "import { DatabaseSync } from 'node:sqlite';\n\nexport const FRONTEND_NAME = 'claude_web';\nexport const FRONTEND_DEVICE_ID = `frontend:${FRONTEND_NAME}`;\nexport const FRONTEND_PLATFORM = 'external-frontend';\n",
        "import { DatabaseSync } from 'node:sqlite';\n\nexport const FRONTENDS = Object.freeze({\n  claude_web: Object.freeze({ name: 'claude_web', deviceId: 'frontend:claude_web', displayName: 'claude.ai 网页端', credentialFile: 'core-frontend.json' }),\n  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n\nexport function frontendDefinition(frontend = FRONTEND_NAME) {\n  if (!Object.hasOwn(FRONTENDS, frontend)) throw new WritebackInputError('invalid_frontend');\n  return FRONTENDS[frontend];\n}\nexport const FRONTEND_DEVICE_ID = `frontend:${FRONTEND_NAME}`;\nexport const FRONTEND_PLATFORM = 'external-frontend';\n"
      ],
      [
        "    CREATE INDEX IF NOT EXISTS notes_active_idx ON notes(status, updated_at_ms);\n  `);\n  const columns = new Set(db.prepare('PRAGMA table_info(turns)').all().map((c) => c.name));\n  if (!columns.has('sketch')) db.exec('ALTER TABLE turns ADD COLUMN sketch TEXT');\n",
        "    CREATE INDEX IF NOT EXISTS notes_active_idx ON notes(status, updated_at_ms);\n  `);\n  db.exec(\"CREATE TABLE IF NOT EXISTS thread_frontends (thread_id TEXT PRIMARY KEY, frontend TEXT NOT NULL)\");\n  const columns = new Set(db.prepare('PRAGMA table_info(turns)').all().map((c) => c.name));\n  if (!columns.has('sketch')) db.exec('ALTER TABLE turns ADD COLUMN sketch TEXT');\n"
      ],
      [
        "}\n\nexport function loadFrontendCredential(stateDir) {\n  const path = join(stateDir, 'core-frontend.json');\n  if (!existsSync(path)) return null;\n  const parsed = JSON.parse(readFileSync(path, 'utf8'));\n  if (parsed?.device_id !== FRONTEND_DEVICE_ID || typeof parsed.device_token !== 'string') {\n    throw new Error('core-frontend.json is invalid');\n  }\n  return parsed;\n",
        "}\n\nexport function loadFrontendCredential(stateDir, frontend = FRONTEND_NAME) {\n  const definition = frontendDefinition(frontend);\n  const path = join(stateDir, definition.credentialFile);\n  if (!existsSync(path)) return null;\n  const parsed = JSON.parse(readFileSync(path, 'utf8'));\n  if (parsed?.device_id !== definition.deviceId || typeof parsed.device_token !== 'string' || !parsed.device_token) {\n    throw new Error(definition.credentialFile + ' is invalid');\n  }\n  return parsed;\n"
      ],
      [
        "}\n\nexport async function pairFrontendDevice({ coreUrl, pairingCode, stateDir, fetchImpl = fetch }) {\n  const res = await fetchImpl(`${coreUrl}/v1/core/devices/pair`, {\n    method: 'POST',\n    headers: { 'content-type': 'application/json' },\n    body: JSON.stringify({\n      device_id: FRONTEND_DEVICE_ID,\n      display_name: 'claude.ai 网页端',\n      platform: FRONTEND_PLATFORM,\n      client_version: '0.1',\n",
        "}\n\nexport async function pairFrontendDevice({ coreUrl, pairingCode, stateDir, frontend = FRONTEND_NAME, fetchImpl = fetch }) {\n  const definition = frontendDefinition(frontend);\n  const res = await fetchImpl(`${coreUrl}/v1/core/devices/pair`, {\n    method: 'POST',\n    headers: { 'content-type': 'application/json' },\n    body: JSON.stringify({\n      device_id: definition.deviceId,\n      display_name: definition.displayName,\n      platform: FRONTEND_PLATFORM,\n      client_version: '0.1',\n"
      ],
      [
        "    throw new Error(`pairing failed: ${body?.error?.code ?? res.status}`);\n  }\n  saveJsonPrivate(join(stateDir, 'core-frontend.json'), {\n    device_id: FRONTEND_DEVICE_ID,\n    device_token: body.device_token,\n    core_node_id: body.core_node_id ?? null,\n    paired_at: new Date().toISOString(),\n  });\n  return { device_id: FRONTEND_DEVICE_ID, core_node_id: body.core_node_id ?? null };\n}\n\nexport function createCoreFrontendClient({ coreUrl, deviceToken, fetchImpl = fetch, timeoutMs = 10_000 }) {\n  return {\n    async submit(messages) {\n",
        "    throw new Error(`pairing failed: ${body?.error?.code ?? res.status}`);\n  }\n  saveJsonPrivate(join(stateDir, definition.credentialFile), {\n    device_id: definition.deviceId,\n    device_token: body.device_token,\n    core_node_id: body.core_node_id ?? null,\n    paired_at: new Date().toISOString(),\n  });\n  return { device_id: definition.deviceId, core_node_id: body.core_node_id ?? null };\n}\n\nexport function createCoreFrontendClient({ coreUrl, deviceToken, frontend = FRONTEND_NAME, fetchImpl = fetch, timeoutMs = 10_000 }) {\n  const definition = frontendDefinition(frontend);\n  return {\n    async submit(messages) {\n"
      ],
      [
        "            authorization: `Bearer ${deviceToken}`,\n          },\n          body: JSON.stringify({ device_id: FRONTEND_DEVICE_ID, messages }),\n          signal: AbortSignal.timeout(timeoutMs),\n        });\n",
        "            authorization: `Bearer ${deviceToken}`,\n          },\n          body: JSON.stringify({ device_id: definition.deviceId, messages }),\n          signal: AbortSignal.timeout(timeoutMs),\n        });\n"
      ],
      [
        "  ledger,\n  coreClient,\n  now = () => Date.now(),\n  rateLimiter = new RateLimiter(DEFAULT_RATE_LIMITS, now),\n}) {\n  const db = ledger;\n\n  function validateTurns(args) {\n",
        "  ledger,\n  coreClient,\n  frontend = FRONTEND_NAME,\n  now = () => Date.now(),\n  rateLimiter = new RateLimiter(DEFAULT_RATE_LIMITS, now),\n}) {\n  const db = ledger;\n  const definition = frontendDefinition(frontend);\n\n  function validateTurns(args) {\n"
      ],
      [
        "    const t = now();\n    return transaction(db, () => {\n      const thread = db.prepare('SELECT thread_id FROM threads WHERE thread_id = ?').get(threadId);\n      if (thread) db.prepare('UPDATE threads SET last_seen_ms = ? WHERE thread_id = ?').run(t, threadId);\n      else db.prepare('INSERT INTO threads(thread_id, created_at_ms, last_seen_ms) VALUES (?, ?, ?)').run(threadId, t, t);\n      const existingRows = db.prepare(`\n        SELECT role, turn_key, sketch, created_at_ms FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT ?\n",
        "    const t = now();\n    return transaction(db, () => {\n      const thread = db.prepare(\"SELECT thread_id, COALESCE(thread_frontends.frontend, 'claude_web') AS frontend FROM threads LEFT JOIN thread_frontends USING (thread_id) WHERE thread_id = ?\").get(threadId);\n      if (thread && thread.frontend !== frontend) throw new WritebackInputError('thread_frontend_mismatch');\n      if (thread) db.prepare('UPDATE threads SET last_seen_ms = ? WHERE thread_id = ?').run(t, threadId);\n      else {\n        db.prepare('INSERT INTO threads(thread_id, created_at_ms, last_seen_ms) VALUES (?, ?, ?)').run(threadId, t, t);\n        db.prepare('INSERT INTO thread_frontends(thread_id, frontend) VALUES (?, ?)').run(threadId, frontend);\n      }\n      const existingRows = db.prepare(`\n        SELECT role, turn_key, sketch, created_at_ms FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT ?\n"
      ],
      [
        "      if (!thread || existing.length === 0) {\n        // 新线程（Claude 丢了 thread_id 或新对话）：用最近 24 小时的全局轮次识别重传。\n        for (const row of db.prepare('SELECT turn_key FROM turns WHERE created_at_ms >= ?').all(t - LIMITS.globalDedupWindowMs)) {\n          known.add(row.turn_key);\n        }\n",
        "      if (!thread || existing.length === 0) {\n        // 新线程（Claude 丢了 thread_id 或新对话）：用最近 24 小时的全局轮次识别重传。\n        for (const row of db.prepare(\"SELECT turn_key FROM turns LEFT JOIN thread_frontends USING (thread_id) WHERE COALESCE(frontend, 'claude_web') = ? AND turns.created_at_ms >= ?\").all(frontend, t - LIMITS.globalDedupWindowMs)) {\n          known.add(row.turn_key);\n        }\n"
      ],
      [
        "          created = threadLast + Math.max(1, Math.floor((current - threadLast) * (index + 1) / (backfillCount + 1)));\n        } else created = current - (backfillCount - index);\n        insert.run(threadId, seq, turn.role, keys[start + index], `${FRONTEND_NAME}:${threadId}:${seq}`,\n          nextOriginSequence(db, t), characterId, created, turn.content, sketches[start + index], isCurrent ? 0 : 1);\n      });\n",
        "          created = threadLast + Math.max(1, Math.floor((current - threadLast) * (index + 1) / (backfillCount + 1)));\n        } else created = current - (backfillCount - index);\n        insert.run(threadId, seq, turn.role, keys[start + index], `${frontend}:${threadId}:${seq}`,\n          nextOriginSequence(db, t), characterId, created, turn.content, sketches[start + index], isCurrent ? 0 : 1);\n      });\n"
      ],
      [
        "    return {\n      sync_id: row.sync_id,\n      origin_device_id: FRONTEND_DEVICE_ID,\n      origin_sequence: Number(row.origin_sequence),\n      character_id: row.character_id,\n",
        "    return {\n      sync_id: row.sync_id,\n      origin_device_id: definition.deviceId,\n      origin_sequence: Number(row.origin_sequence),\n      character_id: row.character_id,\n"
      ],
      [
        "  async function flush() {\n    const rows = db.prepare(`\n      SELECT * FROM turns WHERE status = 'pending' ORDER BY origin_sequence LIMIT ?\n    `).all(LIMITS.maxPendingFlush);\n    let rejected = 0;\n    for (let i = 0; i < rows.length; i += LIMITS.coreBatch) {\n",
        "  async function flush() {\n    const rows = db.prepare(`\n      SELECT turns.* FROM turns LEFT JOIN thread_frontends USING (thread_id) WHERE status = 'pending' AND COALESCE(frontend, 'claude_web') = ? ORDER BY origin_sequence LIMIT ?\n    `).all(frontend, LIMITS.maxPendingFlush);\n    let rejected = 0;\n    for (let i = 0; i < rows.length; i += LIMITS.coreBatch) {\n"
      ],
      [
        "\n  return {\n    async chatTurn(args, { characterId }) {\n      const threadId = args.thread_id === undefined || args.thread_id === null || args.thread_id === ''\n        ? newId('t') : args.thread_id;\n",
        "\n  return {\n    frontend,\n    async chatTurn(args, { characterId }) {\n      const identityFields = ['frontend', 'source', 'device_id', 'origin_device_id', 'sync_id'];\n      if (Object.keys(args).some(key => identityFields.includes(key))) throw new WritebackInputError('invalid_chat_turn_arguments');\n      if (!coreClient) throw new WritebackInputError('frontend_not_paired:' + frontend);\n      const threadId = args.thread_id === undefined || args.thread_id === null || args.thread_id === ''\n        ? newId('t') : args.thread_id;\n"
      ],
      [
        "      const plan = planTurns(threadId, turns, characterId, phase);\n      const result = await flush();\n      const pending = Number(db.prepare(\"SELECT COUNT(*) AS n FROM turns WHERE status = 'pending'\").get().n);\n      return {\n        thread_id: threadId,\n",
        "      const plan = planTurns(threadId, turns, characterId, phase);\n      const result = await flush();\n      const pending = Number(db.prepare(\"SELECT COUNT(*) AS n FROM turns LEFT JOIN thread_frontends USING (thread_id) WHERE status = 'pending' AND COALESCE(frontend, 'claude_web') = ?\").get(frontend).n);\n      return {\n        thread_id: threadId,\n"
      ],
      [
        "\n    remember(args) {\n      const action = args.action ?? 'add';\n      if (!['add', 'update', 'delete', 'list'].includes(action)) {\n",
        "\n    remember(args) {\n      if (frontend !== FRONTEND_NAME) throw new WritebackInputError('frontend_forbidden:' + frontend);\n      const action = args.action ?? 'add';\n      if (!['add', 'update', 'delete', 'list'].includes(action)) {\n"
      ]
    ],
    "server": [
      [
        "  createCoreFrontendClient,\n  createWriteback,\n  issuePhoneToken,\n  loadFrontendCredential,\n",
        "  createCoreFrontendClient,\n  createWriteback,\n  frontendDefinition,\n  issuePhoneToken,\n  loadFrontendCredential,\n"
      ],
      [
        "  diagnostic = () => {},\n  writeback = null,\n}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled });\n  const handlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback });\n  const tools = listTools({ writeEnabled });\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n",
        "  diagnostic = () => {},\n  writeback = null,\n  chatgptWriteback = null,\n}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled });\n  const handlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback });\n  const tools = listTools({ writeEnabled: Boolean(writeback) });\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.\n  const chatgptHandlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: chatgptWriteback,\n    frontend: 'chatgpt_web' });\n  if (writeEnabled && !chatgptWriteback) {\n    chatgptHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:chatgpt_web'); };\n  }\n  const chatgptTools = listTools({ writeEnabled, frontend: 'chatgpt_web' });\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n"
      ],
      [
        "      let dataSourceFailed = false;\n      const response = await handleRpcMessage(message, {\n        handlers,\n        tools,\n        scopes: auth.scopes,\n        session,\n",
        "      let dataSourceFailed = false;\n      const response = await handleRpcMessage(message, {\n        handlers: auth.frontend === 'chatgpt_web' ? chatgptHandlers : handlers,\n        tools: auth.frontend === 'chatgpt_web' ? chatgptTools : tools,\n        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' } : {},\n        scopes: auth.scopes,\n        session,\n"
      ],
      [
        "  const coreUrl = String(args['core-url'] ?? process.env.I_CORE_URL ?? DEFAULTS.coreUrl).replace(/\\/+$/, '');\n  if (command === 'pair-core') {\n    // i_core 需临时以 I_CORE_PAIRING_CODE 启动（打开配对窗口）；这里输入同一个一次性配对码。\n    const code = (await readSecret('i_core 一次性配对码：')).trim();\n    if (!code) throw new Error('配对码为空');\n    const paired = await pairFrontendDevice({ coreUrl, pairingCode: code, stateDir });\n    process.stderr.write(`已配对 ${paired.device_id}；令牌保存在 ${stateDir}/core-frontend.json（勿提交）。\\n`);\n    return;\n  }\n",
        "  const coreUrl = String(args['core-url'] ?? process.env.I_CORE_URL ?? DEFAULTS.coreUrl).replace(/\\/+$/, '');\n  if (command === 'pair-core') {\n    const definition = frontendDefinition(args.frontend);\n    // i_core 需临时以 I_CORE_PAIRING_CODE 启动（打开配对窗口）；这里输入同一个一次性配对码。\n    const code = (await readSecret('i_core 一次性配对码：')).trim();\n    if (!code) throw new Error('配对码为空');\n    const paired = await pairFrontendDevice({ coreUrl, pairingCode: code, stateDir, frontend: definition.name });\n    process.stderr.write(`已配对 ${paired.device_id}；令牌保存在 ${stateDir}/${definition.credentialFile}（勿提交）。\\n`);\n    return;\n  }\n"
      ],
      [
        "    process.stderr.write('写回未启用（未配对 i_core 或 I_REMOTE_MCP_WRITEBACK=0），只开放只读工具。\\n');\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n",
        "    process.stderr.write('写回未启用（未配对 i_core 或 I_REMOTE_MCP_WRITEBACK=0），只开放只读工具。\\n');\n  }\n  let chatgptWriteback = null;\n  if (chatgptEnabled && process.env.I_REMOTE_MCP_WRITEBACK !== '0') {\n    const credential = loadFrontendCredential(stateDir, 'chatgpt_web');\n    if (credential) chatgptWriteback = createWriteback({\n      ledger: openLedger(resolve(stateDir, 'writeback.sqlite')),\n      frontend: 'chatgpt_web',\n      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'chatgpt_web' }),\n    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n"
      ],
      [
        "    diagnostic,\n    writeback,\n  });\n  let phoneServer = null;\n",
        "    diagnostic,\n    writeback,\n    chatgptWriteback,\n  });\n  let phoneServer = null;\n"
      ],
      [
        "    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n",
        "    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n"
      ]
    ],
    "mcp": [
      [
        "]);\n\nexport function listTools({ writeEnabled = false } = {}) {\n  return writeEnabled ? [...TOOLS, ...WRITE_TOOLS] : TOOLS;\n}\n\n",
        "]);\n\nexport function listTools({ writeEnabled = false, frontend = 'claude_web' } = {}) {\n  const writes = WRITE_TOOLS.filter(tool => frontend === 'claude_web' || tool.name === 'i_chat_turn')\n    .map(tool => tool.name === 'i_chat_turn'\n      ? { ...tool, description: tool.description.replace('claude_web', frontend) }\n      : tool);\n  return writeEnabled ? [...TOOLS, ...writes] : TOOLS;\n}\n\n"
      ],
      [
        "// ---------- 工具实现 ----------\n\nexport function createToolHandlers({ getReadModel, identityLoader = loadIdentity, now = () => Date.now(), timeZone, writeback = null }) {\n  const handlers = {\n    async i_context(args) {\n",
        "// ---------- 工具实现 ----------\n\nexport function createToolHandlers({ getReadModel, identityLoader = loadIdentity, now = () => Date.now(), timeZone, writeback = null, frontend = 'claude_web' }) {\n  const notes = frontend === 'claude_web' ? writeback : null;\n  const handlers = {\n    async i_context(args) {\n"
      ],
      [
        "        memory_snapshot_at: isoOrNull(summary?.memorySnapshotAtMs),\n        recent_messages: messages.slice(-limit).map(projectMessage),\n        ...(writeback ? { remembered_notes: writeback.activeNotes(10) } : {}),\n      };\n    },\n",
        "        memory_snapshot_at: isoOrNull(summary?.memorySnapshotAtMs),\n        recent_messages: messages.slice(-limit).map(projectMessage),\n        ...(notes ? { remembered_notes: notes.activeNotes(10) } : {}),\n      };\n    },\n"
      ],
      [
        "        memory: { count: memory.length, items: memory },\n        messages: { count: messages.length, items: messages },\n        ...(writeback ? { notes: (() => { const n = writeback.searchNotes(query, limit); return { count: n.length, items: n }; })() } : {}),\n      };\n    },\n",
        "        memory: { count: memory.length, items: memory },\n        messages: { count: messages.length, items: messages },\n        ...(notes ? { notes: (() => { const n = notes.searchNotes(query, limit); return { count: n.length, items: n }; })() } : {}),\n      };\n    },\n"
      ],
      [
        "\n  handlers.i_chat_turn = async (args) => {\n    const phase = args.phase ?? 'start';\n    if (phase !== 'start' && phase !== 'end') throw new ToolInputError('phase 只能是 start 或 end');\n",
        "\n  handlers.i_chat_turn = async (args) => {\n    if (Object.keys(args).some(key => ['frontend', 'source', 'device_id', 'origin_device_id', 'sync_id'].includes(key))) {\n      throw new ToolInputError('invalid_chat_turn_arguments');\n    }\n    const phase = args.phase ?? 'start';\n    if (phase !== 'start' && phase !== 'end') throw new ToolInputError('phase 只能是 start 或 end');\n"
      ],
      [
        "      now: currentTime(now(), timeZone),\n      recent_messages: recent.map(projectMessage),\n      remembered_notes: writeback.activeNotes(10),\n    };\n  };\n",
        "      now: currentTime(now(), timeZone),\n      recent_messages: recent.map(projectMessage),\n      ...(notes ? { remembered_notes: notes.activeNotes(10) } : {}),\n    };\n  };\n"
      ],
      [
        "// 处理一条 JSON-RPC 消息；通知/响应返回 null。\nexport async function handleRpcMessage(message, {\n  handlers, session, logError = () => {}, tools = TOOLS, scopes = [READ_SCOPE],\n}) {\n  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {\n",
        "// 处理一条 JSON-RPC 消息；通知/响应返回 null。\nexport async function handleRpcMessage(message, {\n  handlers, session, logError = () => {}, tools = TOOLS, scopes = [READ_SCOPE], unavailableTools = {},\n}) {\n  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {\n"
      ],
      [
        "          version: SERVER_VERSION,\n        },\n        instructions: tools.length > TOOLS.length ? SERVER_INSTRUCTIONS_WRITE : SERVER_INSTRUCTIONS,\n      });\n    }\n",
        "          version: SERVER_VERSION,\n        },\n        instructions: tools.some(tool => tool.name === 'i_remember') ? SERVER_INSTRUCTIONS_WRITE\n          : tools.some(tool => tool.name === 'i_chat_turn') ? SERVER_INSTRUCTIONS_WRITE.replace('用户明确说“帮我记一下”时用 i_remember。', '')\n          : SERVER_INSTRUCTIONS,\n      });\n    }\n"
      ],
      [
        "      const tool = tools.find((t) => t.name === name);\n      const handler = tool && Object.hasOwn(handlers, name) ? handlers[name] : null;\n      if (!handler) return rpcError(id, -32602, `Unknown tool: ${String(name).slice(0, 64)}`);\n      if (typeof args !== 'object' || args === null || Array.isArray(args)) return rpcError(id, -32602, 'arguments must be an object');\n      if (tool.requiredScope && !scopes.includes(tool.requiredScope)) {\n",
        "      const tool = tools.find((t) => t.name === name);\n      const handler = tool && Object.hasOwn(handlers, name) ? handlers[name] : null;\n      if (!handler) return Object.hasOwn(unavailableTools, name)\n        ? rpcResult(id, toolError(unavailableTools[name]))\n        : rpcError(id, -32602, `Unknown tool: ${String(name).slice(0, 64)}`);\n      if (typeof args !== 'object' || args === null || Array.isArray(args)) return rpcError(id, -32602, 'arguments must be an object');\n      if (tool.requiredScope && !scopes.includes(tool.requiredScope)) {\n"
      ]
    ]
  }
};
// Literal D1 registry patches, independently checked on mainline and legacy bytes.
const REGISTRY_PATCHES = {
  "mainline": {
    "oauth": [
      [
        "  'https://claude.com/api/mcp/auth_callback',\n]);\n\nfunction frontendForRedirectUri(redirectUri) {\n  return redirectUri === CHATGPT_CALLBACK_URI ? 'chatgpt_web' : 'claude_web';\n}\n\nfunction frontendForRegisteredClient(client) {\n  return Array.isArray(client?.redirect_uris)\n    && client.redirect_uris.length === 1\n    && client.redirect_uris[0] === CHATGPT_CALLBACK_URI\n    ? 'chatgpt_web'\n    : 'claude_web';\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n",
        "  'https://claude.com/api/mcp/auth_callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n});\n\nexport function frontendForRedirectUri(redirectUri) {\n  return Object.keys(FRONTEND_CALLBACKS)\n    .find((frontend) => FRONTEND_CALLBACKS[frontend].includes(redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled) {\n  return Object.hasOwn(FRONTEND_CALLBACKS, frontend)\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled) ? frontend : null;\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n"
      ],
      [
        "}\n\n// 单用户服务：默认只接受 claude.ai 的回调，防止他人注册自己的回调后诱导用户在授权页输入口令。\n// ChatGPT 使用独立开关和稳定精确回调；其他客户端仍可显式追加精确 HTTPS 地址。\nexport function extraRedirectUris(env = process.env) {\n  return String(env.I_REMOTE_MCP_EXTRA_REDIRECT_URIS ?? '')\n    .split(',').map((value) => value.trim()).filter(Boolean);\n}\n\nexport function chatgptEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_CHATGPT_ENABLED;\n",
        "}\n\n// 单用户服务：默认只接受 claude.ai 的回调，防止他人注册自己的回调后诱导用户在授权页输入口令。\n// ChatGPT 使用独立开关；只接受注册表中的精确回调。\n\nexport function chatgptEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_CHATGPT_ENABLED;\n"
      ],
      [
        "  throw new Error('invalid_chatgpt_mode');\n}\n\nexport function isAllowedRedirectUri(value, extra = extraRedirectUris(), chatgptEnabled = chatgptEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  if (CLAUDE_AI_CALLBACKS.includes(value)) return true;\n  if (chatgptEnabled === true && value === CHATGPT_CALLBACK_URI) return true;\n  if (!extra.includes(value)) return false;\n  let url;\n  try { url = new URL(value); } catch { return false; }\n  return url.protocol === 'https:' && !url.hash && !url.username && !url.password;\n}\n\nfunction normalizeResource(value) {\n",
        "  throw new Error('invalid_chatgpt_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled);\n}\n\nfunction normalizeResource(value) {\n"
      ],
      [
        "    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');\n    }\n    if (!redirectUris.every((uri) => isAllowedRedirectUri(uri, extraRedirectUris(), this.chatgptEnabled))) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n    }\n    const grantTypes = body.grant_types ?? ['authorization_code', 'refresh_token'];\n",
        "    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');\n    }\n    if (!frontendForRegisteredClient({ redirect_uris: redirectUris }, this.chatgptEnabled)) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n    }\n    const grantTypes = body.grant_types ?? ['authorization_code', 'refresh_token'];\n"
      ],
      [
        "    const client = clientId ? this.store.state.clients[clientId] : undefined;\n    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, extraRedirectUris(), this.chatgptEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n    const state = get('state');\n",
        "    const client = clientId ? this.store.state.clients[clientId] : undefined;\n    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n    const state = get('state');\n"
      ],
      [
        "    if (form.redirect_uri !== record.redirect_uri) {\n      return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');\n    }\n    if (form.resource !== undefined && normalizeResource(form.resource) !== this.resource) {\n      return oauthError(400, 'invalid_target', 'unknown resource');\n    }\n",
        "    if (form.redirect_uri !== record.redirect_uri) {\n      return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');\n    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n    if (form.resource !== undefined && normalizeResource(form.resource) !== this.resource) {\n      return oauthError(400, 'invalid_target', 'unknown resource');\n    }\n"
      ],
      [
        "    const familyId = randomUUID();\n    record.used = true;\n    record.family_id = familyId;\n    const tokens = this.#issueTokens(client.client_id, familyId, record.scope ?? SCOPE, record.frontend ?? frontendForRedirectUri(record.redirect_uri));\n    this.store.save();\n    return { status: 200, body: tokens };\n  }\n",
        "    const familyId = randomUUID();\n    record.used = true;\n    record.family_id = familyId;\n    const tokens = this.#issueTokens(client.client_id, familyId, record.scope ?? SCOPE, frontend);\n    this.store.save();\n    return { status: 200, body: tokens };\n  }\n"
      ],
      [
        "      this.store.save();\n      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n    const tokens = this.#issueTokens(client.client_id, record.family_id, this.#limitScope(record.scope ?? SCOPE), record.frontend ?? frontendForRegisteredClient(client));\n    this.store.save();\n    return { status: 200, body: tokens };\n  }\n",
        "      this.store.save();\n      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n    const tokens = this.#issueTokens(client.client_id, record.family_id, this.#limitScope(record.scope ?? SCOPE), frontend);\n    this.store.save();\n    return { status: 200, body: tokens };\n  }\n"
      ],
      [
        "    return String(scope).split(' ').filter((s) => this.supportedScopes.includes(s)).join(' ') || SCOPE;\n  }\n\n  #issueTokens(clientId, familyId, scope, frontend = 'claude_web') {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n    const accessToken = newToken('iat');\n",
        "    return String(scope).split(' ').filter((s) => this.supportedScopes.includes(s)).join(' ') || SCOPE;\n  }\n\n  #issueTokens(clientId, familyId, scope, frontend) {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n    const accessToken = newToken('iat');\n"
      ],
      [
        "    if (!record) return { ok: false, error: 'invalid_token' };\n    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n      ok: true,\n      familyId: record.family_id,\n      clientId: record.client_id,\n      frontend: record.frontend ?? frontendForRegisteredClient(this.store.state.clients[record.client_id]),\n      scopes,\n    };\n  }\n",
        "    if (!record) return { ok: false, error: 'invalid_token' };\n    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n      ok: true,\n      familyId: record.family_id,\n      clientId: record.client_id,\n      frontend,\n      scopes,\n    };\n  }\n"
      ]
    ],
    "server": [
      [
        "      return sendJson(res, 401, { error: auth.error ?? 'unauthorized', error_description: 'Bearer token required' });\n    }\n\n    const versionHeader = req.headers['mcp-protocol-version'];\n    if (versionHeader && !SUPPORTED_PROTOCOL_VERSIONS.includes(versionHeader)) {\n      return sendJson(res, 400, rpcErr(null, -32600, `Unsupported MCP-Protocol-Version: ${String(versionHeader).slice(0, 32)}`));\n",
        "      return sendJson(res, 401, { error: auth.error ?? 'unauthorized', error_description: 'Bearer token required' });\n    }\n\n    let frontendHandlers;\n    let frontendTools;\n    if (auth.frontend === 'claude_web') {\n      frontendHandlers = handlers;\n      frontendTools = tools;\n    } else if (auth.frontend === 'chatgpt_web') {\n      frontendHandlers = chatgptHandlers;\n      frontendTools = chatgptTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n      return sendJson(res, 401, { error: 'invalid_token' });\n    }\n\n    const versionHeader = req.headers['mcp-protocol-version'];\n    if (versionHeader && !SUPPORTED_PROTOCOL_VERSIONS.includes(versionHeader)) {\n      return sendJson(res, 400, rpcErr(null, -32600, `Unsupported MCP-Protocol-Version: ${String(versionHeader).slice(0, 32)}`));\n"
      ],
      [
        "    for (const message of messages) {\n      let dataSourceFailed = false;\n      const response = await handleRpcMessage(message, {\n        handlers: auth.frontend === 'chatgpt_web' ? chatgptHandlers : handlers,\n        tools: auth.frontend === 'chatgpt_web' ? chatgptTools : tools,\n        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' } : {},\n        scopes: auth.scopes,\n",
        "    for (const message of messages) {\n      let dataSourceFailed = false;\n      const response = await handleRpcMessage(message, {\n        handlers: frontendHandlers,\n        tools: frontendTools,\n        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' } : {},\n        scopes: auth.scopes,\n"
      ]
    ],
    "mcp": [],
    "writeback": []
  },
  "legacy": {
    "oauth": [
      [
        "  'https://claude.com/api/mcp/auth_callback',\n]);\n\nfunction frontendForRedirectUri(redirectUri) {\n  return redirectUri === CHATGPT_CALLBACK_URI ? 'chatgpt_web' : 'claude_web';\n}\n\nfunction frontendForRegisteredClient(client) {\n  return Array.isArray(client?.redirect_uris)\n    && client.redirect_uris.length === 1\n    && client.redirect_uris[0] === CHATGPT_CALLBACK_URI\n    ? 'chatgpt_web'\n    : 'claude_web';\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n",
        "  'https://claude.com/api/mcp/auth_callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n});\n\nexport function frontendForRedirectUri(redirectUri) {\n  return Object.keys(FRONTEND_CALLBACKS)\n    .find((frontend) => FRONTEND_CALLBACKS[frontend].includes(redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled) {\n  return Object.hasOwn(FRONTEND_CALLBACKS, frontend)\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled) ? frontend : null;\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n"
      ],
      [
        "}\n\n// 单用户服务：默认只接受 claude.ai 的回调，防止他人注册自己的回调后诱导用户在授权页输入口令。\n// ChatGPT 使用独立开关和稳定精确回调；其他客户端仍可显式追加精确 HTTPS 地址。\nexport function extraRedirectUris(env = process.env) {\n  return String(env.I_REMOTE_MCP_EXTRA_REDIRECT_URIS ?? '')\n    .split(',').map((value) => value.trim()).filter(Boolean);\n}\n\nexport function chatgptEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_CHATGPT_ENABLED;\n",
        "}\n\n// 单用户服务：默认只接受 claude.ai 的回调，防止他人注册自己的回调后诱导用户在授权页输入口令。\n// ChatGPT 使用独立开关；只接受注册表中的精确回调。\n\nexport function chatgptEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_CHATGPT_ENABLED;\n"
      ],
      [
        "  throw new Error('invalid_chatgpt_mode');\n}\n\nexport function isAllowedRedirectUri(value, extra = extraRedirectUris(), chatgptEnabled = chatgptEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  if (CLAUDE_AI_CALLBACKS.includes(value)) return true;\n  if (chatgptEnabled === true && value === CHATGPT_CALLBACK_URI) return true;\n  if (!extra.includes(value)) return false;\n  let url;\n  try { url = new URL(value); } catch { return false; }\n  return url.protocol === 'https:' && !url.hash && !url.username && !url.password;\n}\n\nfunction normalizeResource(value) {\n",
        "  throw new Error('invalid_chatgpt_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled);\n}\n\nfunction normalizeResource(value) {\n"
      ],
      [
        "    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');\n    }\n    if (!redirectUris.every((uri) => isAllowedRedirectUri(uri, extraRedirectUris(), this.chatgptEnabled))) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n    }\n    const grantTypes = body.grant_types ?? ['authorization_code', 'refresh_token'];\n",
        "    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');\n    }\n    if (!frontendForRegisteredClient({ redirect_uris: redirectUris }, this.chatgptEnabled)) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n    }\n    const grantTypes = body.grant_types ?? ['authorization_code', 'refresh_token'];\n"
      ],
      [
        "    const client = clientId ? this.store.state.clients[clientId] : undefined;\n    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, extraRedirectUris(), this.chatgptEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n    const state = get('state');\n",
        "    const client = clientId ? this.store.state.clients[clientId] : undefined;\n    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n    const state = get('state');\n"
      ],
      [
        "    if (form.redirect_uri !== record.redirect_uri) {\n      return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');\n    }\n    if (form.resource !== undefined && normalizeResource(form.resource) !== this.resource) {\n      return oauthError(400, 'invalid_target', 'unknown resource');\n    }\n",
        "    if (form.redirect_uri !== record.redirect_uri) {\n      return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');\n    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n    if (form.resource !== undefined && normalizeResource(form.resource) !== this.resource) {\n      return oauthError(400, 'invalid_target', 'unknown resource');\n    }\n"
      ],
      [
        "    const familyId = randomUUID();\n    record.used = true;\n    record.family_id = familyId;\n    const tokens = this.#issueTokens(client.client_id, familyId, record.scope ?? SCOPE, record.frontend ?? frontendForRedirectUri(record.redirect_uri));\n    this.store.save();\n    return { status: 200, body: tokens };\n  }\n",
        "    const familyId = randomUUID();\n    record.used = true;\n    record.family_id = familyId;\n    const tokens = this.#issueTokens(client.client_id, familyId, record.scope ?? SCOPE, frontend);\n    this.store.save();\n    return { status: 200, body: tokens };\n  }\n"
      ],
      [
        "      this.store.save();\n      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n    const tokens = this.#issueTokens(client.client_id, record.family_id, this.#limitScope(record.scope ?? SCOPE), record.frontend ?? frontendForRegisteredClient(client));\n    this.store.save();\n    return { status: 200, body: tokens };\n  }\n",
        "      this.store.save();\n      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n    const tokens = this.#issueTokens(client.client_id, record.family_id, this.#limitScope(record.scope ?? SCOPE), frontend);\n    this.store.save();\n    return { status: 200, body: tokens };\n  }\n"
      ],
      [
        "    return String(scope).split(' ').filter((s) => this.supportedScopes.includes(s)).join(' ') || SCOPE;\n  }\n\n  #issueTokens(clientId, familyId, scope, frontend = 'claude_web') {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n    const accessToken = newToken('iat');\n",
        "    return String(scope).split(' ').filter((s) => this.supportedScopes.includes(s)).join(' ') || SCOPE;\n  }\n\n  #issueTokens(clientId, familyId, scope, frontend) {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n    const accessToken = newToken('iat');\n"
      ],
      [
        "    if (!record) return { ok: false, error: 'invalid_token' };\n    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n      ok: true,\n      familyId: record.family_id,\n      clientId: record.client_id,\n      frontend: record.frontend ?? frontendForRegisteredClient(this.store.state.clients[record.client_id]),\n      scopes,\n    };\n  }\n",
        "    if (!record) return { ok: false, error: 'invalid_token' };\n    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n      ok: true,\n      familyId: record.family_id,\n      clientId: record.client_id,\n      frontend,\n      scopes,\n    };\n  }\n"
      ]
    ],
    "server": [
      [
        "      return sendJson(res, 401, { error: auth.error ?? 'unauthorized', error_description: 'Bearer token required' });\n    }\n\n    const versionHeader = req.headers['mcp-protocol-version'];\n    if (versionHeader && !SUPPORTED_PROTOCOL_VERSIONS.includes(versionHeader)) {\n      return sendJson(res, 400, rpcErr(null, -32600, `Unsupported MCP-Protocol-Version: ${String(versionHeader).slice(0, 32)}`));\n",
        "      return sendJson(res, 401, { error: auth.error ?? 'unauthorized', error_description: 'Bearer token required' });\n    }\n\n    let frontendHandlers;\n    let frontendTools;\n    if (auth.frontend === 'claude_web') {\n      frontendHandlers = handlers;\n      frontendTools = tools;\n    } else if (auth.frontend === 'chatgpt_web') {\n      frontendHandlers = chatgptHandlers;\n      frontendTools = chatgptTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n      return sendJson(res, 401, { error: 'invalid_token' });\n    }\n\n    const versionHeader = req.headers['mcp-protocol-version'];\n    if (versionHeader && !SUPPORTED_PROTOCOL_VERSIONS.includes(versionHeader)) {\n      return sendJson(res, 400, rpcErr(null, -32600, `Unsupported MCP-Protocol-Version: ${String(versionHeader).slice(0, 32)}`));\n"
      ],
      [
        "    for (const message of messages) {\n      let dataSourceFailed = false;\n      const response = await handleRpcMessage(message, {\n        handlers: auth.frontend === 'chatgpt_web' ? chatgptHandlers : handlers,\n        tools: auth.frontend === 'chatgpt_web' ? chatgptTools : tools,\n        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' } : {},\n        scopes: auth.scopes,\n",
        "    for (const message of messages) {\n      let dataSourceFailed = false;\n      const response = await handleRpcMessage(message, {\n        handlers: frontendHandlers,\n        tools: frontendTools,\n        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' } : {},\n        scopes: auth.scopes,\n"
      ]
    ],
    "mcp": [],
    "writeback": []
  }
};

// Gemini adds no runtime files; preserve each input file's original line endings.
const GEMINI_PATCHES = {
  "mainline": {
    "server": [
      [
        "import { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\n",
        "import { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\n"
      ],
      [
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  log = () => {},\n",
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  log = () => {},\n"
      ],
      [
        "  chatgptWriteback = null,\n  coreRemember = null,\n",
        "  chatgptWriteback = null,\n  geminiWriteback = null,\n  coreRemember = null,\n"
      ],
      [
        "  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n",
        "  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n"
      ],
      [
        "  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n",
        "  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const geminiHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: geminiWriteback,\n    frontend: 'gemini_web' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };\n  if (writeEnabled && !geminiWriteback) {\n    geminiHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:gemini_web'); };\n  }\n  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n"
      ],
      [
        "      frontendTools = chatgptTools;\n    } else {\n",
        "      frontendTools = chatgptTools;\n    } else if (auth.frontend === 'gemini_web') {\n      frontendHandlers = geminiHandlers;\n      frontendTools = geminiTools;\n    } else {\n"
      ],
      [
        "        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' } : {},\n        scopes: auth.scopes,\n",
        "        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' }\n          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' } : {},\n        scopes: auth.scopes,\n"
      ],
      [
        "\n  async function handleAuthorize(req, res, url) {\n    if (req.method === 'GET') {\n      const query = Object.fromEntries(url.searchParams);\n      const v = oauth.validateAuthorizeRequest(query);\n",
        "\n  async function handleAuthorize(req, res, url, diagnostics) {\n    if (req.method === 'GET') {\n      const query = Object.fromEntries(url.searchParams);\n      diagnostics.callbacks(query.redirect_uri);\n      const v = oauth.validateAuthorizeRequest(query);\n"
      ],
      [
        "      }\n      const r = oauth.submitPassphrase(form);\n",
        "      }\n      diagnostics.callbacks(form.redirect_uri);\n      const r = oauth.submitPassphrase(form);\n"
      ],
      [
        "      const r = oauth.register(body);\n      return sendJson(res, r.status, r.body, { 'Cache-Control': 'no-store' });\n    }\n    if (path === '/authorize') return handleAuthorize(req, res, url);\n    if (path === '/token') {\n",
        "      const r = oauth.register(body);\n      diagnostics.registration(body?.redirect_uris, r.status === 201 ? r.body.redirect_uris : []);\n      return sendJson(res, r.status, r.body, { 'Cache-Control': 'no-store' });\n    }\n    if (path === '/authorize') return handleAuthorize(req, res, url, diagnostics);\n    if (path === '/token') {\n"
      ],
      [
        "      }\n      const r = oauth.token(form);\n      return sendJson(res, r.status, r.body, { 'Cache-Control': 'no-store', Pragma: 'no-cache' });\n",
        "      }\n      const r = oauth.token(form, req.headers.authorization);\n      return sendJson(res, r.status, r.body, { 'Cache-Control': 'no-store', Pragma: 'no-cache' });\n"
      ],
      [
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n",
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n"
      ],
      [
        "  }\n  const { server, oauth } = createApp({\n",
        "  }\n  let geminiWriteback = null;\n  if (geminiEnabled && process.env.I_REMOTE_MCP_WRITEBACK !== '0') {\n    const credential = loadFrontendCredential(stateDir, 'gemini_web');\n    if (credential) geminiWriteback = createWriteback({\n      ledger: openLedger(resolve(stateDir, 'writeback.sqlite')),\n      frontend: 'gemini_web',\n      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'gemini_web' }),\n    });\n  }\n  const { server, oauth } = createApp({\n"
      ],
      [
        "    chatgptEnabled,\n    getReadModel,\n",
        "    chatgptEnabled,\n    geminiEnabled,\n    getReadModel,\n"
      ],
      [
        "    chatgptWriteback,\n    ...loadWebDomainOptions(args['domain-config']),\n",
        "    chatgptWriteback,\n    geminiWriteback,\n    ...loadWebDomainOptions(args['domain-config']),\n"
      ],
      [
        "  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n",
        "  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n"
      ]
    ],
    "oauth": [
      [
        "\nexport function frontendForRedirectUri(redirectUri) {\n  return Object.keys(FRONTEND_CALLBACKS)\n    .find((frontend) => FRONTEND_CALLBACKS[frontend].includes(redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled) {\n  return Object.hasOwn(FRONTEND_CALLBACKS, frontend)\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled) {\n  const uris = client?.redirect_uris;\n",
        "\n// Exact relay hosts only; canonical spelling also excludes explicit default ports,\n// empty query/fragment delimiters and URL-parser normalization aliases.\nexport const FRONTEND_CALLBACK_PATTERNS = Object.freeze({\n  gemini_web: (value) => {\n    if (typeof value !== 'string' || value.length > 2048) return false;\n    try {\n      const url = new URL(value);\n      return url.protocol === 'https:'\n        && ['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)\n        && !url.port && !url.username && !url.password && !url.search && !url.hash\n        && /^\\/r\\/user_bound_custom-mcp-[A-Za-z0-9_-]{1,200}$/.test(url.pathname)\n        && value === `${url.origin}${url.pathname}`;\n    } catch { return false; }\n  },\n});\n\nexport function frontendForRedirectUri(redirectUri) {\n  return Object.keys(FRONTEND_CALLBACKS)\n    .find((frontend) => FRONTEND_CALLBACKS[frontend].includes(redirectUri))\n    ?? Object.keys(FRONTEND_CALLBACK_PATTERNS)\n      .find((frontend) => FRONTEND_CALLBACK_PATTERNS[frontend](redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled) {\n  const uris = client?.redirect_uris;\n"
      ],
      [
        "  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n",
        "  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n"
      ],
      [
        "\nfunction frontendForRecord(record, client, chatgptEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled) ? frontend : null;\n}\n",
        "\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled) ? frontend : null;\n}\n"
      ],
      [
        "\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled);\n}\n",
        "\nexport function geminiEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_GEMINI_ENABLED;\n  if (value === undefined || value === '1') return true;\n  if (value === '0') return false;\n  throw new Error('invalid_gemini_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled);\n}\n"
      ],
      [
        "export class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.store = new OAuthStateStore(stateDir);\n",
        "export class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.store = new OAuthStateStore(stateDir);\n"
      ],
      [
        "    }\n    const redirectUris = body.redirect_uris;\n    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');\n    }\n    if (!frontendForRegisteredClient({ redirect_uris: redirectUris }, this.chatgptEnabled)) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n",
        "    }\n    let redirectUris = body.redirect_uris;\n    if (!Array.isArray(redirectUris) || redirectUris.length === 0) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');\n    }\n    const frontends = redirectUris.map(frontendForRedirectUri);\n    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n      && !frontends.some(frontend => Object.hasOwn(FRONTEND_CALLBACKS, frontend))) {\n      redirectUris = redirectUris.filter((uri, index) => frontends[index] === 'gemini_web');\n    } else {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n"
      ],
      [
        "    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n",
        "    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n"
      ],
      [
        "\n  token(form) {\n    const grantType = form.grant_type;\n",
        "\n  token(form, authorizationHeader) {\n    if (!form.client_id && typeof authorizationHeader === 'string') {\n      const basic = /^Basic\\s+([A-Za-z0-9+/]+={0,2})$/i.exec(authorizationHeader);\n      if (basic) {\n        const decoded = Buffer.from(basic[1], 'base64').toString('utf8');\n        const colon = decoded.indexOf(':');\n        let clientId;\n        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n      }\n    }\n    const grantType = form.grant_type;\n"
      ],
      [
        "    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n",
        "    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n"
      ],
      [
        "    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n",
        "    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n"
      ],
      [
        "    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n",
        "    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n"
      ]
    ],
    "writeback": [
      [
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n});\n",
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n});\n"
      ]
    ],
    "diagnostics": [
      [
        "import { join, resolve } from 'node:path';\n\n",
        "import { join, resolve } from 'node:path';\nimport { frontendForRedirectUri } from './oauth.mjs';\n\n"
      ],
      [
        "const CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];\n\n",
        "const CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];\n\n// Fixed classifications only: never emit any part of an unrecognized callback.\nexport function callbackClass(value) {\n  if (value === undefined || value === null || value === '') return 'absent';\n  const frontend = frontendForRedirectUri(value);\n  if (frontend === 'claude_web') return 'claude';\n  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  try {\n    const url = new URL(value);\n    if (['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)) return 'google_relay_other';\n  } catch { /* untrusted input */ }\n  return 'other';\n}\n\n"
      ],
      [
        "  return {\n    rpc(message, response, { dataSourceFailed = false } = {}) {\n",
        "  return {\n    callbacks(value) { base.callback_class = callbackClass(value); },\n    registration(values, kept) {\n      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      base.callback_count = callbacks.length;\n      base.gemini_kept_count = kept.filter(value => frontendForRedirectUri(value) === 'gemini_web').length;\n    },\n    rpc(message, response, { dataSourceFailed = false } = {}) {\n"
      ]
    ],
    "mcp": []
  },
  "legacy": {
    "server": [
      [
        "import { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\n",
        "import { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\n"
      ],
      [
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  log = () => {},\n",
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  log = () => {},\n"
      ],
      [
        "  chatgptWriteback = null,\n",
        "  chatgptWriteback = null,\n  geminiWriteback = null,\n"
      ],
      [
        "  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled });\n",
        "  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled });\n"
      ],
      [
        "  const chatgptTools = listTools({ writeEnabled, frontend: 'chatgpt_web' });\n",
        "  const chatgptTools = listTools({ writeEnabled, frontend: 'chatgpt_web' });\n  const geminiHandlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: geminiWriteback, frontend: 'gemini_web' });\n  if (writeEnabled && !geminiWriteback) {\n    geminiHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:gemini_web'); };\n  }\n  const geminiTools = listTools({ writeEnabled, frontend: 'gemini_web' });\n"
      ],
      [
        "      frontendTools = chatgptTools;\n    } else {\n",
        "      frontendTools = chatgptTools;\n    } else if (auth.frontend === 'gemini_web') {\n      frontendHandlers = geminiHandlers;\n      frontendTools = geminiTools;\n    } else {\n"
      ],
      [
        "        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' } : {},\n        scopes: auth.scopes,\n",
        "        unavailableTools: auth.frontend === 'chatgpt_web' && !chatgptWriteback\n          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' }\n          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' } : {},\n        scopes: auth.scopes,\n"
      ],
      [
        "\n  async function handleAuthorize(req, res, url) {\n    if (req.method === 'GET') {\n      const query = Object.fromEntries(url.searchParams);\n      const v = oauth.validateAuthorizeRequest(query);\n",
        "\n  async function handleAuthorize(req, res, url, diagnostics) {\n    if (req.method === 'GET') {\n      const query = Object.fromEntries(url.searchParams);\n      diagnostics.callbacks(query.redirect_uri);\n      const v = oauth.validateAuthorizeRequest(query);\n"
      ],
      [
        "      }\n      const r = oauth.submitPassphrase(form);\n",
        "      }\n      diagnostics.callbacks(form.redirect_uri);\n      const r = oauth.submitPassphrase(form);\n"
      ],
      [
        "      const r = oauth.register(body);\n      return sendJson(res, r.status, r.body, { 'Cache-Control': 'no-store' });\n    }\n    if (path === '/authorize') return handleAuthorize(req, res, url);\n    if (path === '/token') {\n",
        "      const r = oauth.register(body);\n      diagnostics.registration(body?.redirect_uris, r.status === 201 ? r.body.redirect_uris : []);\n      return sendJson(res, r.status, r.body, { 'Cache-Control': 'no-store' });\n    }\n    if (path === '/authorize') return handleAuthorize(req, res, url, diagnostics);\n    if (path === '/token') {\n"
      ],
      [
        "      }\n      const r = oauth.token(form);\n      return sendJson(res, r.status, r.body, { 'Cache-Control': 'no-store', Pragma: 'no-cache' });\n",
        "      }\n      const r = oauth.token(form, req.headers.authorization);\n      return sendJson(res, r.status, r.body, { 'Cache-Control': 'no-store', Pragma: 'no-cache' });\n"
      ],
      [
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n",
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n"
      ],
      [
        "  }\n  const { server, oauth } = createApp({\n",
        "  }\n  let geminiWriteback = null;\n  if (geminiEnabled && process.env.I_REMOTE_MCP_WRITEBACK !== '0') {\n    const credential = loadFrontendCredential(stateDir, 'gemini_web');\n    if (credential) geminiWriteback = createWriteback({\n      ledger: openLedger(resolve(stateDir, 'writeback.sqlite')),\n      frontend: 'gemini_web',\n      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'gemini_web' }),\n    });\n  }\n  const { server, oauth } = createApp({\n"
      ],
      [
        "    chatgptEnabled,\n    getReadModel,\n",
        "    chatgptEnabled,\n    geminiEnabled,\n    getReadModel,\n"
      ],
      [
        "    chatgptWriteback,\n",
        "    chatgptWriteback,\n    geminiWriteback,\n"
      ],
      [
        "  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n",
        "  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n"
      ]
    ],
    "oauth": [
      [
        "\nexport function frontendForRedirectUri(redirectUri) {\n  return Object.keys(FRONTEND_CALLBACKS)\n    .find((frontend) => FRONTEND_CALLBACKS[frontend].includes(redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled) {\n  return Object.hasOwn(FRONTEND_CALLBACKS, frontend)\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled) {\n  const uris = client?.redirect_uris;\n",
        "\n// Exact relay hosts only; canonical spelling also excludes explicit default ports,\n// empty query/fragment delimiters and URL-parser normalization aliases.\nexport const FRONTEND_CALLBACK_PATTERNS = Object.freeze({\n  gemini_web: (value) => {\n    if (typeof value !== 'string' || value.length > 2048) return false;\n    try {\n      const url = new URL(value);\n      return url.protocol === 'https:'\n        && ['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)\n        && !url.port && !url.username && !url.password && !url.search && !url.hash\n        && /^\\/r\\/user_bound_custom-mcp-[A-Za-z0-9_-]{1,200}$/.test(url.pathname)\n        && value === `${url.origin}${url.pathname}`;\n    } catch { return false; }\n  },\n});\n\nexport function frontendForRedirectUri(redirectUri) {\n  return Object.keys(FRONTEND_CALLBACKS)\n    .find((frontend) => FRONTEND_CALLBACKS[frontend].includes(redirectUri))\n    ?? Object.keys(FRONTEND_CALLBACK_PATTERNS)\n      .find((frontend) => FRONTEND_CALLBACK_PATTERNS[frontend](redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled) {\n  const uris = client?.redirect_uris;\n"
      ],
      [
        "  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n",
        "  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n"
      ],
      [
        "\nfunction frontendForRecord(record, client, chatgptEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled) ? frontend : null;\n}\n",
        "\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled) ? frontend : null;\n}\n"
      ],
      [
        "\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled);\n}\n",
        "\nexport function geminiEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_GEMINI_ENABLED;\n  if (value === undefined || value === '1') return true;\n  if (value === '0') return false;\n  throw new Error('invalid_gemini_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled);\n}\n"
      ],
      [
        "export class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.store = new OAuthStateStore(stateDir);\n",
        "export class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.store = new OAuthStateStore(stateDir);\n"
      ],
      [
        "    }\n    const redirectUris = body.redirect_uris;\n    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');\n    }\n    if (!frontendForRegisteredClient({ redirect_uris: redirectUris }, this.chatgptEnabled)) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n",
        "    }\n    let redirectUris = body.redirect_uris;\n    if (!Array.isArray(redirectUris) || redirectUris.length === 0) {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');\n    }\n    const frontends = redirectUris.map(frontendForRedirectUri);\n    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n      && !frontends.some(frontend => Object.hasOwn(FRONTEND_CALLBACKS, frontend))) {\n      redirectUris = redirectUris.filter((uri, index) => frontends[index] === 'gemini_web');\n    } else {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n"
      ],
      [
        "    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n",
        "    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n"
      ],
      [
        "\n  token(form) {\n    const grantType = form.grant_type;\n",
        "\n  token(form, authorizationHeader) {\n    if (!form.client_id && typeof authorizationHeader === 'string') {\n      const basic = /^Basic\\s+([A-Za-z0-9+/]+={0,2})$/i.exec(authorizationHeader);\n      if (basic) {\n        const decoded = Buffer.from(basic[1], 'base64').toString('utf8');\n        const colon = decoded.indexOf(':');\n        let clientId;\n        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n      }\n    }\n    const grantType = form.grant_type;\n"
      ],
      [
        "    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n",
        "    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n"
      ],
      [
        "    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n",
        "    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n"
      ],
      [
        "    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n",
        "    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n"
      ]
    ],
    "writeback": [
      [
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n});\n",
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n});\n"
      ]
    ],
    "diagnostics": [
      [
        "import { join, resolve } from 'node:path';\n\n",
        "import { join, resolve } from 'node:path';\nimport { frontendForRedirectUri } from './oauth.mjs';\n\n"
      ],
      [
        "const CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];\n\n",
        "const CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];\n\n// Fixed classifications only: never emit any part of an unrecognized callback.\nexport function callbackClass(value) {\n  if (value === undefined || value === null || value === '') return 'absent';\n  const frontend = frontendForRedirectUri(value);\n  if (frontend === 'claude_web') return 'claude';\n  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  try {\n    const url = new URL(value);\n    if (['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)) return 'google_relay_other';\n  } catch { /* untrusted input */ }\n  return 'other';\n}\n\n"
      ],
      [
        "  return {\n    rpc(message, response, { dataSourceFailed = false } = {}) {\n",
        "  return {\n    callbacks(value) { base.callback_class = callbackClass(value); },\n    registration(values, kept) {\n      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      base.callback_count = callbacks.length;\n      base.gemini_kept_count = kept.filter(value => frontendForRedirectUri(value) === 'gemini_web').length;\n    },\n    rpc(message, response, { dataSourceFailed = false } = {}) {\n"
      ]
    ],
    "mcp": []
  }
};

// D4 exact loopback frontend; both representations are checked forward and backward.
const ANTIGRAVITY_PATCHES = {
  "mainline": {
    "server": [
      [
        "import { dirname, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\nimport { createDomainClient, createDomainTools, createCoreRemember, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\n",
        "import { dirname, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\nimport { createDomainClient, createDomainTools, createCoreRemember, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\n"
      ],
      [
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  log = () => {},\n  diagnostic = () => {},\n",
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  antigravityEnabled = antigravityEnabledFromEnv(),\n  log = () => {},\n  diagnostic = () => {},\n"
      ],
      [
        "  chatgptWriteback = null,\n  geminiWriteback = null,\n  coreRemember = null,\n  domainTools = null,\n",
        "  chatgptWriteback = null,\n  geminiWriteback = null,\n  antigravityWriteback = null,\n  coreRemember = null,\n  domainTools = null,\n"
      ],
      [
        "  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n",
        "  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n"
      ],
      [
        "  }\n  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n",
        "  }\n  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const antigravityHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: antigravityWriteback,\n    frontend: 'antigravity' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };\n  if (writeEnabled && !antigravityWriteback) {\n    antigravityHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:antigravity'); };\n  }\n  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n"
      ],
      [
        "      frontendHandlers = geminiHandlers;\n      frontendTools = geminiTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n",
        "      frontendHandlers = geminiHandlers;\n      frontendTools = geminiTools;\n    } else if (auth.frontend === 'antigravity') {\n      frontendHandlers = antigravityHandlers;\n      frontendTools = antigravityTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n"
      ],
      [
        "          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' }\n          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' } : {},\n        scopes: auth.scopes,\n        session,\n",
        "          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' }\n          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' }\n            : auth.frontend === 'antigravity' && !antigravityWriteback\n              ? { i_chat_turn: 'frontend_not_paired:antigravity' } : {},\n        scopes: auth.scopes,\n        session,\n"
      ],
      [
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n    process.stderr.write(`警告：public URL 不是 https（${publicUrl}），claude.ai 无法接入，仅适合本机调试。\\n`);\n",
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  const antigravityEnabled = antigravityEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n    process.stderr.write(`警告：public URL 不是 https（${publicUrl}），claude.ai 无法接入，仅适合本机调试。\\n`);\n"
      ],
      [
        "    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n",
        "    });\n  }\n  let antigravityWriteback = null;\n  if (antigravityEnabled && process.env.I_REMOTE_MCP_WRITEBACK !== '0') {\n    const credential = loadFrontendCredential(stateDir, 'antigravity');\n    if (credential) antigravityWriteback = createWriteback({\n      ledger: openLedger(resolve(stateDir, 'writeback.sqlite')),\n      frontend: 'antigravity',\n      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'antigravity' }),\n    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n"
      ],
      [
        "    chatgptEnabled,\n    geminiEnabled,\n    getReadModel,\n    diagnostic,\n",
        "    chatgptEnabled,\n    geminiEnabled,\n    antigravityEnabled,\n    getReadModel,\n    diagnostic,\n"
      ],
      [
        "    chatgptWriteback,\n    geminiWriteback,\n    ...loadWebDomainOptions(args['domain-config']),\n  });\n",
        "    chatgptWriteback,\n    geminiWriteback,\n    antigravityWriteback,\n    ...loadWebDomainOptions(args['domain-config']),\n  });\n"
      ],
      [
        "    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n",
        "    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); antigravityWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n"
      ]
    ],
    "oauth": [
      [
        "]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n});\n\n",
        "]);\n\nexport const ANTIGRAVITY_CALLBACKS = Object.freeze([\n  'http://127.0.0.1:32014/oauth/callback',\n  'http://localhost:32014/oauth/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n  antigravity: ANTIGRAVITY_CALLBACKS,\n});\n\n"
      ],
      [
        "}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled) ? frontend : null;\n}\n\n",
        "}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true)\n    && (frontend !== 'antigravity' || antigravityEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled) ? frontend : null;\n}\n\n"
      ],
      [
        "}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled);\n}\n\n",
        "}\n\nexport function antigravityEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_ANTIGRAVITY_ENABLED;\n  if (value === undefined || value === '1') return true;\n  if (value === '0') return false;\n  throw new Error('invalid_antigravity_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled);\n}\n\n"
      ],
      [
        "\nexport class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.store = new OAuthStateStore(stateDir);\n    // 单用户服务：启用写回后，每次授权都签发全部支持的 scope（授权页会写明），\n",
        "\nexport class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    if (typeof antigravityEnabled !== 'boolean') throw new Error('invalid_antigravity_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.antigravityEnabled = antigravityEnabled;\n    this.store = new OAuthStateStore(stateDir);\n    // 单用户服务：启用写回后，每次授权都签发全部支持的 scope（授权页会写明），\n"
      ],
      [
        "    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n",
        "    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n"
      ],
      [
        "      redirectUris = redirectUris.filter((uri, index) => frontends[index] === 'gemini_web');\n    } else {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n    }\n    const grantTypes = body.grant_types ?? ['authorization_code', 'refresh_token'];\n",
        "      redirectUris = redirectUris.filter((uri, index) => frontends[index] === 'gemini_web');\n    } else {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n    }\n    const grantTypes = body.grant_types ?? ['authorization_code', 'refresh_token'];\n"
      ],
      [
        "    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n",
        "    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n"
      ],
      [
        "        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n",
        "        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n"
      ],
      [
        "    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n",
        "    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n"
      ],
      [
        "      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n",
        "      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n"
      ],
      [
        "    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n",
        "    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n"
      ]
    ],
    "mcp": [],
    "writeback": [
      [
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n",
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n  antigravity: Object.freeze({ name: 'antigravity', deviceId: 'frontend:antigravity', displayName: 'Antigravity', credentialFile: 'core-frontend-antigravity.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n"
      ]
    ],
    "diagnostics": [
      [
        "  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  try {\n    const url = new URL(value);\n",
        "  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  if (frontend === 'antigravity') return 'antigravity';\n  try {\n    const url = new URL(value);\n"
      ],
      [
        "      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      base.callback_count = callbacks.length;\n",
        "      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      base.callback_count = callbacks.length;\n"
      ]
    ]
  },
  "legacy": {
    "server": [
      [
        "import { dirname, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\nimport {\n",
        "import { dirname, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\nimport {\n"
      ],
      [
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  log = () => {},\n  diagnostic = () => {},\n",
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  antigravityEnabled = antigravityEnabledFromEnv(),\n  log = () => {},\n  diagnostic = () => {},\n"
      ],
      [
        "  chatgptWriteback = null,\n  geminiWriteback = null,\n}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled });\n  const handlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback });\n  const tools = listTools({ writeEnabled: Boolean(writeback) });\n",
        "  chatgptWriteback = null,\n  geminiWriteback = null,\n  antigravityWriteback = null,\n}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled });\n  const handlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback });\n  const tools = listTools({ writeEnabled: Boolean(writeback) });\n"
      ],
      [
        "  }\n  const geminiTools = listTools({ writeEnabled, frontend: 'gemini_web' });\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n",
        "  }\n  const geminiTools = listTools({ writeEnabled, frontend: 'gemini_web' });\n  const antigravityHandlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: antigravityWriteback, frontend: 'antigravity' });\n  if (writeEnabled && !antigravityWriteback) {\n    antigravityHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:antigravity'); };\n  }\n  const antigravityTools = listTools({ writeEnabled, frontend: 'antigravity' });\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n"
      ],
      [
        "      frontendHandlers = geminiHandlers;\n      frontendTools = geminiTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n",
        "      frontendHandlers = geminiHandlers;\n      frontendTools = geminiTools;\n    } else if (auth.frontend === 'antigravity') {\n      frontendHandlers = antigravityHandlers;\n      frontendTools = antigravityTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n"
      ],
      [
        "          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' }\n          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' } : {},\n        scopes: auth.scopes,\n        session,\n",
        "          ? { i_chat_turn: 'frontend_not_paired:chatgpt_web' }\n          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' }\n            : auth.frontend === 'antigravity' && !antigravityWriteback\n              ? { i_chat_turn: 'frontend_not_paired:antigravity' } : {},\n        scopes: auth.scopes,\n        session,\n"
      ],
      [
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n    process.stderr.write(`警告：public URL 不是 https（${publicUrl}），claude.ai 无法接入，仅适合本机调试。\\n`);\n",
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  const antigravityEnabled = antigravityEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n    process.stderr.write(`警告：public URL 不是 https（${publicUrl}），claude.ai 无法接入，仅适合本机调试。\\n`);\n"
      ],
      [
        "    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n",
        "    });\n  }\n  let antigravityWriteback = null;\n  if (antigravityEnabled && process.env.I_REMOTE_MCP_WRITEBACK !== '0') {\n    const credential = loadFrontendCredential(stateDir, 'antigravity');\n    if (credential) antigravityWriteback = createWriteback({\n      ledger: openLedger(resolve(stateDir, 'writeback.sqlite')),\n      frontend: 'antigravity',\n      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'antigravity' }),\n    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n"
      ],
      [
        "    chatgptEnabled,\n    geminiEnabled,\n    getReadModel,\n    diagnostic,\n",
        "    chatgptEnabled,\n    geminiEnabled,\n    antigravityEnabled,\n    getReadModel,\n    diagnostic,\n"
      ],
      [
        "    chatgptWriteback,\n    geminiWriteback,\n  });\n  let phoneServer = null;\n",
        "    chatgptWriteback,\n    geminiWriteback,\n    antigravityWriteback,\n  });\n  let phoneServer = null;\n"
      ],
      [
        "    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n",
        "    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); antigravityWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n"
      ]
    ],
    "oauth": [
      [
        "]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n});\n\n",
        "]);\n\nexport const ANTIGRAVITY_CALLBACKS = Object.freeze([\n  'http://127.0.0.1:32014/oauth/callback',\n  'http://localhost:32014/oauth/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n  antigravity: ANTIGRAVITY_CALLBACKS,\n});\n\n"
      ],
      [
        "}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled) ? frontend : null;\n}\n\n",
        "}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true)\n    && (frontend !== 'antigravity' || antigravityEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled) ? frontend : null;\n}\n\n"
      ],
      [
        "}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled);\n}\n\n",
        "}\n\nexport function antigravityEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_ANTIGRAVITY_ENABLED;\n  if (value === undefined || value === '1') return true;\n  if (value === '0') return false;\n  throw new Error('invalid_antigravity_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled);\n}\n\n"
      ],
      [
        "\nexport class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.store = new OAuthStateStore(stateDir);\n    // 单用户服务：启用写回后，每次授权都签发全部支持的 scope（授权页会写明），\n",
        "\nexport class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    if (typeof antigravityEnabled !== 'boolean') throw new Error('invalid_antigravity_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.antigravityEnabled = antigravityEnabled;\n    this.store = new OAuthStateStore(stateDir);\n    // 单用户服务：启用写回后，每次授权都签发全部支持的 scope（授权页会写明），\n"
      ],
      [
        "    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n",
        "    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n"
      ],
      [
        "      redirectUris = redirectUris.filter((uri, index) => frontends[index] === 'gemini_web');\n    } else {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed https callback');\n    }\n    const grantTypes = body.grant_types ?? ['authorization_code', 'refresh_token'];\n",
        "      redirectUris = redirectUris.filter((uri, index) => frontends[index] === 'gemini_web');\n    } else {\n      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n    }\n    const grantTypes = body.grant_types ?? ['authorization_code', 'refresh_token'];\n"
      ],
      [
        "    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n",
        "    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n"
      ],
      [
        "        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n",
        "        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n"
      ],
      [
        "    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n",
        "    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n"
      ],
      [
        "      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n",
        "      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n"
      ],
      [
        "    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n",
        "    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n"
      ]
    ],
    "mcp": [],
    "writeback": [
      [
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n",
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n  antigravity: Object.freeze({ name: 'antigravity', deviceId: 'frontend:antigravity', displayName: 'Antigravity', credentialFile: 'core-frontend-antigravity.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n"
      ]
    ],
    "diagnostics": [
      [
        "  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  try {\n    const url = new URL(value);\n",
        "  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  if (frontend === 'antigravity') return 'antigravity';\n  try {\n    const url = new URL(value);\n"
      ],
      [
        "      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      base.callback_count = callbacks.length;\n",
        "      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      base.callback_count = callbacks.length;\n"
      ]
    ]
  }
};

// Diagnostic shape probe only; callback policy and OAuth behavior are unchanged.
const SESAME_PROBE_PATCHES = {
  "mainline": {
    "server": [],
    "oauth": [],
    "mcp": [],
    "writeback": [],
    "diagnostics": [
      [
        "// Fixed classifications only: never emit any part of an unrecognized callback.\n",
        "// Unrecognized callbacks expose only protocol/host/port and redacted path shapes, never raw URLs.\n"
      ],
      [
        "// User agents are self-reported and are not evidence of client identity.\n",
        "export function callbackShape(value) {\n  if (typeof value !== 'string') return null;\n  try {\n    const url = new URL(value);\n    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hostname.length > 253) return null;\n    const segments = url.pathname.split('/').slice(1);\n    if (segments.length > 20) return null;\n    const path = '/' + segments.map(segment => !segment || /^[a-z][a-z_-]{0,31}$/.test(segment)\n      ? segment : `{${segment.length}}`).join('/');\n    const query = url.search ? '?{q}' : '';\n    const fragment = url.hash ? '#{f}' : '';\n    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}${path}${query}${fragment}`;\n  } catch { return null; }\n}\n\n// User agents are self-reported and are not evidence of client identity.\n"
      ],
      [
        "      base.callback_count = callbacks.length;\n",
        "      if (base.callback_class === 'other') {\n        base.callback_shapes = [...new Set(callbacks.filter(value => callbackClass(value) === 'other')\n          .map(callbackShape).filter(value => value !== null))].slice(0, 8);\n      }\n      base.callback_count = callbacks.length;\n"
      ]
    ]
  },
  "legacy": {
    "server": [],
    "oauth": [],
    "mcp": [],
    "writeback": [],
    "diagnostics": [
      [
        "// Fixed classifications only: never emit any part of an unrecognized callback.\n",
        "// Unrecognized callbacks expose only protocol/host/port and redacted path shapes, never raw URLs.\n"
      ],
      [
        "// User agents are self-reported and are not evidence of client identity.\n",
        "export function callbackShape(value) {\n  if (typeof value !== 'string') return null;\n  try {\n    const url = new URL(value);\n    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hostname.length > 253) return null;\n    const segments = url.pathname.split('/').slice(1);\n    if (segments.length > 20) return null;\n    const path = '/' + segments.map(segment => !segment || /^[a-z][a-z_-]{0,31}$/.test(segment)\n      ? segment : `{${segment.length}}`).join('/');\n    const query = url.search ? '?{q}' : '';\n    const fragment = url.hash ? '#{f}' : '';\n    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}${path}${query}${fragment}`;\n  } catch { return null; }\n}\n\n// User agents are self-reported and are not evidence of client identity.\n"
      ],
      [
        "      base.callback_count = callbacks.length;\n",
        "      if (base.callback_class === 'other') {\n        base.callback_shapes = [...new Set(callbacks.filter(value => callbackClass(value) === 'other')\n          .map(callbackShape).filter(value => value !== null))].slice(0, 8);\n      }\n      base.callback_count = callbacks.length;\n"
      ]
    ]
  }
};

PATCHES.writeback = [];
PATCHES.diagnostics = [];
for (const patchSet of [FRONTEND_PATCHES, REGISTRY_PATCHES]) {
 patchSet.mainline.diagnostics = [];
 patchSet.legacy.diagnostics = [];
}
// D2b: exact Sesame frontend, after the callback probe and before N1.
const SESAME_PATCHES = {
  "mainline": {
    "server": [
      [
        "import { createServer } from 'node:http';\nimport { dirname, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\nimport { createDomainClient, createDomainTools, createCoreRemember, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\n",
        "import { createServer } from 'node:http';\nimport { dirname, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, sesameEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\nimport { createDomainClient, createDomainTools, createCoreRemember, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\n"
      ],
      [
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  antigravityEnabled = antigravityEnabledFromEnv(),\n  log = () => {},\n  diagnostic = () => {},\n  writeback = null,\n  chatgptWriteback = null,\n  geminiWriteback = null,\n  antigravityWriteback = null,\n  coreRemember = null,\n  domainTools = null,\n}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[]).map(tool=>({...tool,requiredScope:tool.name==='capture_add'?'i.write':'i.read'}))];\n",
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  antigravityEnabled = antigravityEnabledFromEnv(),\n  sesameEnabled = sesameEnabledFromEnv(),\n  log = () => {},\n  diagnostic = () => {},\n  writeback = null,\n  chatgptWriteback = null,\n  geminiWriteback = null,\n  antigravityWriteback = null,\n  sesameWriteback = null,\n  coreRemember = null,\n  domainTools = null,\n}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[]).map(tool=>({...tool,requiredScope:tool.name==='capture_add'?'i.write':'i.read'}))];\n"
      ],
      [
        "  }\n  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n\n",
        "  }\n  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const sesameDomainTools = (domainTools?.tools ?? []).filter(tool => ['week_get', 'day_get'].includes(tool.name));\n  const sesameHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: sesameWriteback,\n    frontend: 'sesame' }),\n    ...Object.fromEntries(sesameDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };\n  if (writeEnabled && !sesameWriteback) {\n    sesameHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:sesame'); };\n  }\n  const sesameTools = [...listTools({ writeEnabled, frontend: 'sesame' }),\n    ...sesameDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n\n"
      ],
      [
        "    } else if (auth.frontend === 'antigravity') {\n      frontendHandlers = antigravityHandlers;\n      frontendTools = antigravityTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n      return sendJson(res, 401, { error: 'invalid_token' });\n",
        "    } else if (auth.frontend === 'antigravity') {\n      frontendHandlers = antigravityHandlers;\n      frontendTools = antigravityTools;\n    } else if (auth.frontend === 'sesame') {\n      frontendHandlers = sesameHandlers;\n      frontendTools = sesameTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n      return sendJson(res, 401, { error: 'invalid_token' });\n"
      ],
      [
        "          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' }\n            : auth.frontend === 'antigravity' && !antigravityWriteback\n              ? { i_chat_turn: 'frontend_not_paired:antigravity' } : {},\n        scopes: auth.scopes,\n        session,\n        logError: () => { dataSourceFailed = true; },\n",
        "          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' }\n            : auth.frontend === 'antigravity' && !antigravityWriteback\n              ? { i_chat_turn: 'frontend_not_paired:antigravity' }\n              : auth.frontend === 'sesame' && !sesameWriteback\n                ? { i_chat_turn: 'frontend_not_paired:sesame' } : {},\n        scopes: auth.scopes,\n        session,\n        logError: () => { dataSourceFailed = true; },\n"
      ],
      [
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  const antigravityEnabled = antigravityEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n    process.stderr.write(`警告：public URL 不是 https（${publicUrl}），claude.ai 无法接入，仅适合本机调试。\\n`);\n  }\n",
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  const antigravityEnabled = antigravityEnabledFromEnv();\n  const sesameEnabled = sesameEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n    process.stderr.write(`警告：public URL 不是 https（${publicUrl}），claude.ai 无法接入，仅适合本机调试。\\n`);\n  }\n"
      ],
      [
        "      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'antigravity' }),\n    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n    publicUrl,\n    chatgptEnabled,\n    geminiEnabled,\n    antigravityEnabled,\n    getReadModel,\n    diagnostic,\n    writeback,\n    chatgptWriteback,\n    geminiWriteback,\n    antigravityWriteback,\n    ...loadWebDomainOptions(args['domain-config']),\n  });\n  let phoneServer = null;\n",
        "      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'antigravity' }),\n    });\n  }\n  let sesameWriteback = null;\n  if (sesameEnabled && process.env.I_REMOTE_MCP_WRITEBACK !== '0') {\n    const credential = loadFrontendCredential(stateDir, 'sesame');\n    if (credential) sesameWriteback = createWriteback({\n      ledger: openLedger(resolve(stateDir, 'writeback.sqlite')),\n      frontend: 'sesame',\n      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'sesame' }),\n    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n    publicUrl,\n    chatgptEnabled,\n    geminiEnabled,\n    antigravityEnabled,\n    sesameEnabled,\n    getReadModel,\n    diagnostic,\n    writeback,\n    chatgptWriteback,\n    geminiWriteback,\n    antigravityWriteback,\n    sesameWriteback,\n    ...loadWebDomainOptions(args['domain-config']),\n  });\n  let phoneServer = null;\n"
      ],
      [
        "  server.listen(port, host, () => {\n    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); antigravityWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n}\n",
        "  server.listen(port, host, () => {\n    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); antigravityWriteback?.close(); sesameWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n}\n"
      ]
    ],
    "oauth": [
      [
        "  'http://localhost:32014/oauth/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n  antigravity: ANTIGRAVITY_CALLBACKS,\n});\n\n// Exact relay hosts only; canonical spelling also excludes explicit default ports,\n",
        "  'http://localhost:32014/oauth/callback',\n]);\n\nexport const SESAME_CALLBACKS = Object.freeze([\n  'https://sesameai.app/api/oauth/external-mcp/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n  antigravity: ANTIGRAVITY_CALLBACKS,\n  sesame: SESAME_CALLBACKS,\n});\n\n// Exact relay hosts only; canonical spelling also excludes explicit default ports,\n"
      ],
      [
        "      .find((frontend) => FRONTEND_CALLBACK_PATTERNS[frontend](redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true)\n    && (frontend !== 'antigravity' || antigravityEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled) ? frontend : null;\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n",
        "      .find((frontend) => FRONTEND_CALLBACK_PATTERNS[frontend](redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true)\n    && (frontend !== 'antigravity' || antigravityEnabled === true)\n    && (frontend !== 'sesame' || sesameEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) ? frontend : null;\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n"
      ],
      [
        "  throw new Error('invalid_antigravity_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled);\n}\n\nfunction normalizeResource(value) {\n",
        "  throw new Error('invalid_antigravity_mode');\n}\n\nexport function sesameEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_SESAME_ENABLED;\n  if (value === undefined || value === '1') return true;\n  if (value === '0') return false;\n  throw new Error('invalid_sesame_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled);\n}\n\nfunction normalizeResource(value) {\n"
      ],
      [
        "}\n\nexport class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    if (typeof antigravityEnabled !== 'boolean') throw new Error('invalid_antigravity_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.antigravityEnabled = antigravityEnabled;\n    this.store = new OAuthStateStore(stateDir);\n    // 单用户服务：启用写回后，每次授权都签发全部支持的 scope（授权页会写明），\n    // 避免客户端只请求 i.read 导致写回永远不可用。旧令牌没有 i.write，需要重新授权。\n",
        "}\n\nexport class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    if (typeof antigravityEnabled !== 'boolean') throw new Error('invalid_antigravity_mode');\n    if (typeof sesameEnabled !== 'boolean') throw new Error('invalid_sesame_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.antigravityEnabled = antigravityEnabled;\n    this.sesameEnabled = sesameEnabled;\n    this.store = new OAuthStateStore(stateDir);\n    // 单用户服务：启用写回后，每次授权都签发全部支持的 scope（授权页会写明），\n    // 避免客户端只请求 i.read 导致写回永远不可用。旧令牌没有 i.write，需要重新授权。\n"
      ],
      [
        "    const frontends = redirectUris.map(frontendForRedirectUri);\n    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n",
        "    const frontends = redirectUris.map(frontendForRedirectUri);\n    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n"
      ],
      [
        "    const client = clientId ? this.store.state.clients[clientId] : undefined;\n    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n    const state = get('state');\n",
        "    const client = clientId ? this.store.state.clients[clientId] : undefined;\n    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n    const state = get('state');\n"
      ],
      [
        "        let clientId;\n        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n      }\n",
        "        let clientId;\n        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n      }\n"
      ],
      [
        "      return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');\n    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n    if (form.resource !== undefined && normalizeResource(form.resource) !== this.resource) {\n",
        "      return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');\n    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n    if (form.resource !== undefined && normalizeResource(form.resource) !== this.resource) {\n"
      ],
      [
        "      this.store.save();\n      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n",
        "      this.store.save();\n      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n"
      ],
      [
        "    if (!record) return { ok: false, error: 'invalid_token' };\n    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n",
        "    if (!record) return { ok: false, error: 'invalid_token' };\n    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n"
      ]
    ],
    "mcp": [],
    "writeback": [
      [
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n  antigravity: Object.freeze({ name: 'antigravity', deviceId: 'frontend:antigravity', displayName: 'Antigravity', credentialFile: 'core-frontend-antigravity.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n\n",
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n  antigravity: Object.freeze({ name: 'antigravity', deviceId: 'frontend:antigravity', displayName: 'Antigravity', credentialFile: 'core-frontend-antigravity.json' }),\n  sesame: Object.freeze({ name: 'sesame', deviceId: 'frontend:sesame', displayName: 'Sesame', credentialFile: 'core-frontend-sesame.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n\n"
      ]
    ],
    "diagnostics": [
      [
        "  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  if (frontend === 'antigravity') return 'antigravity';\n  try {\n    const url = new URL(value);\n    if (['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)) return 'google_relay_other';\n",
        "  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  if (frontend === 'antigravity') return 'antigravity';\n  if (frontend === 'sesame') return 'sesame';\n  try {\n    const url = new URL(value);\n    if (['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)) return 'google_relay_other';\n"
      ],
      [
        "    registration(values, kept) {\n      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      if (base.callback_class === 'other') {\n        base.callback_shapes = [...new Set(callbacks.filter(value => callbackClass(value) === 'other')\n",
        "    registration(values, kept) {\n      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      if (base.callback_class === 'other') {\n        base.callback_shapes = [...new Set(callbacks.filter(value => callbackClass(value) === 'other')\n"
      ]
    ]
  },
  "legacy": {
    "server": [
      [
        "import { createServer } from 'node:http';\nimport { dirname, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\nimport {\n  SUPPORTED_PROTOCOL_VERSIONS,\n",
        "import { createServer } from 'node:http';\nimport { dirname, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, sesameEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\nimport {\n  SUPPORTED_PROTOCOL_VERSIONS,\n"
      ],
      [
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  antigravityEnabled = antigravityEnabledFromEnv(),\n  log = () => {},\n  diagnostic = () => {},\n  writeback = null,\n  chatgptWriteback = null,\n  geminiWriteback = null,\n  antigravityWriteback = null,\n}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled });\n  const handlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback });\n  const tools = listTools({ writeEnabled: Boolean(writeback) });\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.\n",
        "  chatgptEnabled = chatgptEnabledFromEnv(),\n  geminiEnabled = geminiEnabledFromEnv(),\n  antigravityEnabled = antigravityEnabledFromEnv(),\n  sesameEnabled = sesameEnabledFromEnv(),\n  log = () => {},\n  diagnostic = () => {},\n  writeback = null,\n  chatgptWriteback = null,\n  geminiWriteback = null,\n  antigravityWriteback = null,\n  sesameWriteback = null,\n}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled });\n  const handlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback });\n  const tools = listTools({ writeEnabled: Boolean(writeback) });\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.\n"
      ],
      [
        "    antigravityHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:antigravity'); };\n  }\n  const antigravityTools = listTools({ writeEnabled, frontend: 'antigravity' });\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n\n",
        "    antigravityHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:antigravity'); };\n  }\n  const antigravityTools = listTools({ writeEnabled, frontend: 'antigravity' });\n  const sesameHandlers = createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: sesameWriteback, frontend: 'sesame' });\n  if (writeEnabled && !sesameWriteback) {\n    sesameHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:sesame'); };\n  }\n  const sesameTools = listTools({ writeEnabled, frontend: 'sesame' });\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n  const sessions = new Map();\n\n"
      ],
      [
        "    } else if (auth.frontend === 'antigravity') {\n      frontendHandlers = antigravityHandlers;\n      frontendTools = antigravityTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n      return sendJson(res, 401, { error: 'invalid_token' });\n",
        "    } else if (auth.frontend === 'antigravity') {\n      frontendHandlers = antigravityHandlers;\n      frontendTools = antigravityTools;\n    } else if (auth.frontend === 'sesame') {\n      frontendHandlers = sesameHandlers;\n      frontendTools = sesameTools;\n    } else {\n      res.setHeader('WWW-Authenticate', oauth.wwwAuthenticate('invalid_token'));\n      return sendJson(res, 401, { error: 'invalid_token' });\n"
      ],
      [
        "          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' }\n            : auth.frontend === 'antigravity' && !antigravityWriteback\n              ? { i_chat_turn: 'frontend_not_paired:antigravity' } : {},\n        scopes: auth.scopes,\n        session,\n        logError: () => { dataSourceFailed = true; },\n",
        "          : auth.frontend === 'gemini_web' && !geminiWriteback\n            ? { i_chat_turn: 'frontend_not_paired:gemini_web' }\n            : auth.frontend === 'antigravity' && !antigravityWriteback\n              ? { i_chat_turn: 'frontend_not_paired:antigravity' }\n              : auth.frontend === 'sesame' && !sesameWriteback\n                ? { i_chat_turn: 'frontend_not_paired:sesame' } : {},\n        scopes: auth.scopes,\n        session,\n        logError: () => { dataSourceFailed = true; },\n"
      ],
      [
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  const antigravityEnabled = antigravityEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n    process.stderr.write(`警告：public URL 不是 https（${publicUrl}），claude.ai 无法接入，仅适合本机调试。\\n`);\n  }\n",
        "  const chatgptEnabled = chatgptEnabledFromEnv();\n  const geminiEnabled = geminiEnabledFromEnv();\n  const antigravityEnabled = antigravityEnabledFromEnv();\n  const sesameEnabled = sesameEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n    process.stderr.write(`警告：public URL 不是 https（${publicUrl}），claude.ai 无法接入，仅适合本机调试。\\n`);\n  }\n"
      ],
      [
        "      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'antigravity' }),\n    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n    publicUrl,\n    chatgptEnabled,\n    geminiEnabled,\n    antigravityEnabled,\n    getReadModel,\n    diagnostic,\n    writeback,\n    chatgptWriteback,\n    geminiWriteback,\n    antigravityWriteback,\n  });\n  let phoneServer = null;\n  const phoneTokenHash = writeback ? loadPhoneTokenHash(stateDir) : null;\n",
        "      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'antigravity' }),\n    });\n  }\n  let sesameWriteback = null;\n  if (sesameEnabled && process.env.I_REMOTE_MCP_WRITEBACK !== '0') {\n    const credential = loadFrontendCredential(stateDir, 'sesame');\n    if (credential) sesameWriteback = createWriteback({\n      ledger: openLedger(resolve(stateDir, 'writeback.sqlite')),\n      frontend: 'sesame',\n      coreClient: createCoreFrontendClient({ coreUrl, deviceToken: credential.device_token, frontend: 'sesame' }),\n    });\n  }\n  const { server, oauth } = createApp({\n    stateDir,\n    publicUrl,\n    chatgptEnabled,\n    geminiEnabled,\n    antigravityEnabled,\n    sesameEnabled,\n    getReadModel,\n    diagnostic,\n    writeback,\n    chatgptWriteback,\n    geminiWriteback,\n    antigravityWriteback,\n    sesameWriteback,\n  });\n  let phoneServer = null;\n  const phoneTokenHash = writeback ? loadPhoneTokenHash(stateDir) : null;\n"
      ],
      [
        "  server.listen(port, host, () => {\n    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); antigravityWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n}\n",
        "  server.listen(port, host, () => {\n    process.stderr.write(`i remote MCP 监听 http://${host}:${port}/mcp ，对外地址 ${oauth.resource}\\n`);\n  });\n  const shutdown = () => { server.close(); phoneServer?.close(); getReadModel.close(); writeback?.close(); chatgptWriteback?.close(); geminiWriteback?.close(); antigravityWriteback?.close(); sesameWriteback?.close(); };\n  process.on('SIGINT', shutdown);\n  process.on('SIGTERM', shutdown);\n}\n"
      ]
    ],
    "oauth": [
      [
        "  'http://localhost:32014/oauth/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n  antigravity: ANTIGRAVITY_CALLBACKS,\n});\n\n// Exact relay hosts only; canonical spelling also excludes explicit default ports,\n",
        "  'http://localhost:32014/oauth/callback',\n]);\n\nexport const SESAME_CALLBACKS = Object.freeze([\n  'https://sesameai.app/api/oauth/external-mcp/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n  antigravity: ANTIGRAVITY_CALLBACKS,\n  sesame: SESAME_CALLBACKS,\n});\n\n// Exact relay hosts only; canonical spelling also excludes explicit default ports,\n"
      ],
      [
        "      .find((frontend) => FRONTEND_CALLBACK_PATTERNS[frontend](redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true)\n    && (frontend !== 'antigravity' || antigravityEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled) ? frontend : null;\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n",
        "      .find((frontend) => FRONTEND_CALLBACK_PATTERNS[frontend](redirectUri)) ?? null;\n}\n\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n    && (frontend !== 'chatgpt_web' || chatgptEnabled === true)\n    && (frontend !== 'gemini_web' || geminiEnabled === true)\n    && (frontend !== 'antigravity' || antigravityEnabled === true)\n    && (frontend !== 'sesame' || sesameEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  const uris = client?.redirect_uris;\n  if (!Array.isArray(uris) || uris.length === 0) return null;\n  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n}\n\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) ? frontend : null;\n}\n\nconst STATE_SCHEMA_VERSION = 1;\n"
      ],
      [
        "  throw new Error('invalid_antigravity_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled);\n}\n\nfunction normalizeResource(value) {\n",
        "  throw new Error('invalid_antigravity_mode');\n}\n\nexport function sesameEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_SESAME_ENABLED;\n  if (value === undefined || value === '1') return true;\n  if (value === '0') return false;\n  throw new Error('invalid_sesame_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled);\n}\n\nfunction normalizeResource(value) {\n"
      ],
      [
        "}\n\nexport class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    if (typeof antigravityEnabled !== 'boolean') throw new Error('invalid_antigravity_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.antigravityEnabled = antigravityEnabled;\n    this.store = new OAuthStateStore(stateDir);\n    // 单用户服务：启用写回后，每次授权都签发全部支持的 scope（授权页会写明），\n    // 避免客户端只请求 i.read 导致写回永远不可用。旧令牌没有 i.write，需要重新授权。\n",
        "}\n\nexport class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n    if (typeof geminiEnabled !== 'boolean') throw new Error('invalid_gemini_mode');\n    if (typeof antigravityEnabled !== 'boolean') throw new Error('invalid_antigravity_mode');\n    if (typeof sesameEnabled !== 'boolean') throw new Error('invalid_sesame_mode');\n    this.chatgptEnabled = chatgptEnabled;\n    this.geminiEnabled = geminiEnabled;\n    this.antigravityEnabled = antigravityEnabled;\n    this.sesameEnabled = sesameEnabled;\n    this.store = new OAuthStateStore(stateDir);\n    // 单用户服务：启用写回后，每次授权都签发全部支持的 scope（授权页会写明），\n    // 避免客户端只请求 i.read 导致写回永远不可用。旧令牌没有 i.write，需要重新授权。\n"
      ],
      [
        "    const frontends = redirectUris.map(frontendForRedirectUri);\n    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n",
        "    const frontends = redirectUris.map(frontendForRedirectUri);\n    const exactFrontend = frontends[0];\n    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n      }\n    } else if (this.geminiEnabled && redirectUris.length <= 8 && frontends.includes('gemini_web')\n"
      ],
      [
        "    const client = clientId ? this.store.state.clients[clientId] : undefined;\n    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n    const state = get('state');\n",
        "    const client = clientId ? this.store.state.clients[clientId] : undefined;\n    if (!client) return { ok: false, status: 400, error: '未知的 client_id' };\n    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri 与注册时不一致' };\n    }\n    const state = get('state');\n"
      ],
      [
        "        let clientId;\n        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n      }\n",
        "        let clientId;\n        try { clientId = colon < 0 ? null : decodeURIComponent(decoded.slice(0, colon)); } catch { /* invalid public identifier */ }\n        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n        }\n      }\n"
      ],
      [
        "      return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');\n    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n    if (form.resource !== undefined && normalizeResource(form.resource) !== this.resource) {\n",
        "      return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');\n    }\n    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n    }\n    if (form.resource !== undefined && normalizeResource(form.resource) !== this.resource) {\n"
      ],
      [
        "      this.store.save();\n      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n",
        "      this.store.save();\n      return oauthError(400, 'invalid_grant', 'refresh_token expired');\n    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n    record.rotated = true;\n    // 刷新不扩大权限；旧版本签发的 refresh token 没有 scope 字段，视为只读。\n"
      ],
      [
        "    if (!record) return { ok: false, error: 'invalid_token' };\n    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n",
        "    if (!record) return { ok: false, error: 'invalid_token' };\n    if (this.now() >= record.expires_at) return { ok: false, error: 'invalid_token' };\n    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n    // 服务关闭写回后，旧的写令牌也只按当前支持的 scope 生效。\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n"
      ]
    ],
    "mcp": [],
    "writeback": [
      [
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n  antigravity: Object.freeze({ name: 'antigravity', deviceId: 'frontend:antigravity', displayName: 'Antigravity', credentialFile: 'core-frontend-antigravity.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n\n",
        "  chatgpt_web: Object.freeze({ name: 'chatgpt_web', deviceId: 'frontend:chatgpt_web', displayName: 'ChatGPT 网页端', credentialFile: 'core-frontend-chatgpt_web.json' }),\n  gemini_web: Object.freeze({ name: 'gemini_web', deviceId: 'frontend:gemini_web', displayName: 'Gemini 网页端', credentialFile: 'core-frontend-gemini_web.json' }),\n  antigravity: Object.freeze({ name: 'antigravity', deviceId: 'frontend:antigravity', displayName: 'Antigravity', credentialFile: 'core-frontend-antigravity.json' }),\n  sesame: Object.freeze({ name: 'sesame', deviceId: 'frontend:sesame', displayName: 'Sesame', credentialFile: 'core-frontend-sesame.json' }),\n});\nexport const FRONTEND_NAME = 'claude_web';\n\n"
      ]
    ],
    "diagnostics": [
      [
        "  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  if (frontend === 'antigravity') return 'antigravity';\n  try {\n    const url = new URL(value);\n    if (['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)) return 'google_relay_other';\n",
        "  if (frontend === 'chatgpt_web') return 'chatgpt';\n  if (frontend === 'gemini_web') return 'gemini_pattern';\n  if (frontend === 'antigravity') return 'antigravity';\n  if (frontend === 'sesame') return 'sesame';\n  try {\n    const url = new URL(value);\n    if (['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)) return 'google_relay_other';\n"
      ],
      [
        "    registration(values, kept) {\n      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      if (base.callback_class === 'other') {\n        base.callback_shapes = [...new Set(callbacks.filter(value => callbackClass(value) === 'other')\n",
        "    registration(values, kept) {\n      const callbacks = Array.isArray(values) ? values : [];\n      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n      if (base.callback_class === 'other') {\n        base.callback_shapes = [...new Set(callbacks.filter(value => callbackClass(value) === 'other')\n"
      ]
    ]
  }
};

// N1 keeps mainline source pinned; N2b inlines food only in the legacy server.
const FOOD_PATCHES = {
  "mainline": {
    "server": [
      [
        "import { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, sesameEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\nimport { createDomainClient, createDomainTools, createCoreRemember, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\nimport {\n  SUPPORTED_PROTOCOL_VERSIONS,\n",
        "import { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, sesameEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\nimport { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\nimport {\n  SUPPORTED_PROTOCOL_VERSIONS,\n"
      ],
      [
        "}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[]).map(tool=>({...tool,requiredScope:tool.name==='capture_add'?'i.write':'i.read'}))];\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.\n  const chatgptDomainTools = (domainTools?.tools ?? []).filter(tool => ['week_get', 'day_get'].includes(tool.name));\n  const chatgptHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: chatgptWriteback,\n    frontend: 'chatgpt_web' }),\n",
        "}) {\n  if (!publicUrl) throw new Error('publicUrl is required');\n  if (typeof getReadModel !== 'function') throw new Error('getReadModel is required');\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write'));\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[])];\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.\n  const chatgptDomainTools = (domainTools?.tools ?? []).filter(tool => ['week_get', 'day_get', 'food_log', 'food_day'].includes(tool.name));\n  const geminiDomainTools = chatgptDomainTools.filter(tool => !['food_log', 'food_day'].includes(tool.name));\n  const chatgptHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: chatgptWriteback,\n    frontend: 'chatgpt_web' }),\n"
      ],
      [
        "    chatgptHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:chatgpt_web'); };\n  }\n  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const geminiHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: geminiWriteback,\n    frontend: 'gemini_web' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };\n  if (writeEnabled && !geminiWriteback) {\n    geminiHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:gemini_web'); };\n  }\n  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n  const antigravityHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: antigravityWriteback,\n    frontend: 'antigravity' }),\n",
        "    chatgptHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:chatgpt_web'); };\n  }\n  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools];\n  const geminiHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: geminiWriteback,\n    frontend: 'gemini_web' }),\n    ...Object.fromEntries(geminiDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };\n  if (writeEnabled && !geminiWriteback) {\n    geminiHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:gemini_web'); };\n  }\n  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...geminiDomainTools];\n  const antigravityHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: antigravityWriteback,\n    frontend: 'antigravity' }),\n"
      ],
      [
        "    antigravityHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:antigravity'); };\n  }\n  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];\n",
        "    antigravityHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:antigravity'); };\n  }\n  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools];\n"
      ],
      [
        "    const planTools=createDomainTools({client:createDomainClient({coreUrl:config.core_url,coreInstanceId:config.core_instance_id,token:plan.token}),scopes:plan.scopes,surface:'web',captureSource:'claude_web'});\n    domainTools.tools.push(...planTools.tools);Object.assign(domainTools.handlers,planTools.handlers);\n  }\n  return {coreRemember:createCoreRemember({client,scopes:config.scopes}),domainTools};\n}\n\n",
        "    const planTools=createDomainTools({client:createDomainClient({coreUrl:config.core_url,coreInstanceId:config.core_instance_id,token:plan.token}),scopes:plan.scopes,surface:'web',captureSource:'claude_web'});\n    domainTools.tools.push(...planTools.tools);Object.assign(domainTools.handlers,planTools.handlers);\n  }\n  if(Object.hasOwn(config,'food')){\n    const food=config.food;\n    if(!food||typeof food!=='object'||Array.isArray(food)||Object.keys(food).some(key=>!['token','scopes','time_zone'].includes(key))\n      ||typeof food.token!=='string'||!food.token||/\\s/.test(food.token)||food.token===config.token||food.token===config.plan_reads?.token\n      ||!Array.isArray(food.scopes)||food.scopes.some(scope=>!['food_entries:read','food_entries:create','food_entries:patch'].includes(scope)))throw new Error('invalid_web_food_configuration');\n    let foodTools;\n    try {\n      foodTools=createFoodTools({client:createDomainClient({coreUrl:config.core_url,coreInstanceId:config.core_instance_id,token:food.token}),scopes:food.scopes,timeZone:food.time_zone??'Asia/Shanghai'});\n    } catch {throw new Error('invalid_web_food_configuration');}\n    domainTools.tools.push(...foodTools.tools);Object.assign(domainTools.handlers,foodTools.handlers);\n  }\n  return {coreRemember:createCoreRemember({client,scopes:config.scopes}),domainTools};\n}\n\n"
      ]
    ],
    "oauth": [],
    "mcp": [],
    "writeback": [],
    "diagnostics": []
  },
  "legacy": {
    "server": [
      [
        "import { dirname, resolve } from 'node:path';",
        "import { dirname, resolve } from 'node:path';\nimport { readFileSync } from 'node:fs';"
      ],
      [
        "  handleRpcMessage,",
        "  handleRpcMessage as handleLegacyRpcMessage,"
      ],
      [
        "  pairFrontendDevice,",
        "  pairFrontendDevice,\n  saveJsonPrivate,"
      ],
      [
        "const HERE = dirname(fileURLToPath(import.meta.url));",
        "// N2b: self-contained food adapter; keep schemas and semantics aligned with N1.\nclass FoodInputError extends Error {}\nconst object = value => value !== null && typeof value === 'object' && !Array.isArray(value);\nconst fail = code => { throw new FoodInputError(code); };\nconst idSchema = { type: 'string', minLength: 1, maxLength: 200 };\nconst shape=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});\nfunction checkArgs(args, allowed, required = []) {\n  if (!object(args) || Object.keys(args).some(key => !allowed.includes(key)) || required.some(key=>!Object.hasOwn(args,key))) fail('invalid_request');\n}\nfunction safeId(value) { if(typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(value))fail('invalid_id');return encodeURIComponent(value); }\nconst validFoodToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);\nconst validFoodCore = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(value);\nexport function loadFoodCredential(stateDir) {\n  let text;\n  try { text = readFileSync(resolve(stateDir, 'core-food.json'), 'utf8'); }\n  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('invalid_food_credential'); }\n  try {\n    const value = JSON.parse(text);\n    const keys = ['format','principal_id','token','core_instance_id','time_zone'];\n    if (!object(value) || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value,key))\n      || value.format !== 'core-food-v1' || value.principal_id !== 'food-mcp-writer'\n      || !validFoodToken(value.token) || !validFoodCore(value.core_instance_id) || value.time_zone !== 'Asia/Shanghai') throw new Error();\n    return value;\n  } catch { throw new Error('invalid_food_credential'); }\n}\nasync function saveFoodCredential({stateDir,coreUrl}) {\n  let input = Buffer.alloc(0);\n  for await (const chunk of process.stdin) {\n    if (input.length + chunk.length > 8192) throw new Error('invalid_food_credential');\n    input = Buffer.concat([input,chunk]);\n    if (input.includes(10)) break;\n  }\n  let value;\n  try {\n    const text = input.toString('utf8').replace(/^\\uFEFF/, '');\n    if (text.trim().split(/\\r?\\n/).length !== 1) throw new Error();\n    value = JSON.parse(text);\n  } catch { throw new Error('invalid_food_credential'); }\n  if (!object(value) || !Object.hasOwn(value,'writer_token')) throw new Error('food_writer_token_missing: 请用 -Rotate writer 重新发出');\n  if (!validFoodToken(value.writer_token)) throw new Error('invalid_food_credential');\n  let node;\n  try {\n    const url = new URL(coreUrl);\n    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();\n    const response = await fetch(new URL('/v1/core/health',url), {redirect:'error',signal:AbortSignal.timeout(5000)});\n    const health = await response.json();\n    if (!response.ok || !validFoodCore(health?.node_id)) throw new Error();\n    node = health.node_id;\n  } catch { throw new Error('food_core_unreachable'); }\n  try {\n    saveJsonPrivate(resolve(stateDir,'core-food.json'), {format:'core-food-v1',principal_id:'food-mcp-writer',token:value.writer_token,core_instance_id:node,time_zone:'Asia/Shanghai'});\n  } catch { throw new Error('food_credential_write_failed'); }\n  process.stdout.write('已保存食物写入凭据\\n');\n}\n\n// Preserve the mainline structured input errors without changing the frozen RPC module.\nasync function handleRpcMessage(message, options) {\n  const name = message?.params?.name;\n  const args = message?.params?.arguments ?? {};\n  const tool = options.tools?.find(tool => tool.name === name);\n  if (message?.method !== 'tools/call' || message.id == null || !['food_log','food_day'].includes(name)\n    || !tool || !Object.hasOwn(options.handlers,name) || !object(args) || !options.scopes.includes(tool.requiredScope)) {\n    return handleLegacyRpcMessage(message, options);\n  }\n  try {\n    const payload = await options.handlers[name](args);\n    return {jsonrpc:'2.0',id:message.id,result:{content:[{type:'text',text:JSON.stringify(payload,null,2)}],structuredContent:payload,isError:Boolean(payload?.http_status>=400||['rejected','expired','needs_resolution','transport_unknown'].includes(payload?.outcome))}};\n  } catch (error) {\n    if (!(error instanceof FoodInputError)) throw error;\n    const payload = {error:{code:error.message,retryable:false}};\n    return {jsonrpc:'2.0',id:message.id,result:{content:[{type:'text',text:JSON.stringify(payload)}],structuredContent:payload,isError:true}};\n  }\n}\n\nfunction createFoodClient({coreUrl, token, coreInstanceId, fetchImpl = fetch, timeoutMs = 15000}) {\n  const url = new URL(coreUrl);\n  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('invalid_core_url');\n  if (typeof token !== 'string' || !token || /\\s/.test(token) || typeof coreInstanceId !== 'string' || !coreInstanceId) throw new Error('invalid_domain_credential');\n  async function request(domain, resource, body, query = {}) {\n    if (domain !== 'food_entries') fail('domain_forbidden');\n    const endpoint = new URL(`/v1/core/domains/${domain}/${resource}`, url);\n    if (!body) { endpoint.searchParams.set('core_instance_id',coreInstanceId);for(const [key,value] of Object.entries(query))if(value!==undefined)endpoint.searchParams.set(key,String(value)); }\n    try {\n      const response = await fetchImpl(endpoint, {method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{authorization:`Bearer ${token}`,'x-i-core-domain-protocol':'1',...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});\n      const payload = await response.json();\n      if (!object(payload)) throw new Error('invalid_response');\n      return {http_status:response.status,...payload};\n    } catch {\n      return {outcome:'transport_unknown',error:{code:'core_unavailable',retryable:true},retry:'Retry the exact same intent with the same op_id. Do not create a new operation or claim acceptance.'};\n    }\n  }\n  return {\n    coreInstanceId,\n    submit:(domain, intent)=>request(domain,'ops',{domain_protocol_version:1,core_instance_id:coreInstanceId,schema_version:1,...intent}),\n    record:(domain,id)=>request(domain,`records/${safeId(id)}`),\n    snapshot:(domain,query)=>request(domain,'snapshot',null,query),\n    operation:(domain,id)=>request(domain,`ops/${safeId(id)}`),\n    acknowledge:(domain,cursor,snapshotId)=>request(domain,'ack',{domain_protocol_version:1,core_instance_id:coreInstanceId,cursor,snapshot_id:snapshotId}),\n  };\n}\n\n// Food is opt-in and uses a separate Core credential. No photos enter this adapter.\nconst foodKeys = ['kcal','kcal_low','kcal_high','protein_g','fat_g','carb_g'];\nconst roundFood = value => Math.round(value*10)/10;\nfunction foodSum(items) {\n  return Object.fromEntries(foodKeys.map(key=>[key,roundFood(items.reduce((sum,item)=>sum+\n    (key==='kcal_low'?item.kcal*item.grams_low/item.grams:key==='kcal_high'?item.kcal*item.grams_high/item.grams:item[key]),0))]));\n}\nconst foodInstructions = '照片由你自己看，不要尝试上传。逐项列食物，中式炒菜把“烹调油”单列一项。给克数范围，参照物写进 note。不确定标 low，不编数；food_ref.source 用 model，拍到营养标签时用 label、basis:\"label\"。写入后把结果和今日累计告诉用户并请对方纠正。用户说记错了、不要这条时用 void。';\nconst foodNumber = {type:'number',minimum:0,maximum:10000};\nconst foodItemSchema = shape({\n  name:{type:'string',minLength:1,maxLength:100},\n  food_ref:shape({source:{type:'string',enum:['model','label','personal','usda']},id:{type:['string','null']}}),\n  grams:{type:'number',exclusiveMinimum:0,maximum:5000},grams_low:{type:'number',exclusiveMinimum:0,maximum:5000},grams_high:{type:'number',exclusiveMinimum:0,maximum:5000},\n  kcal:foodNumber,protein_g:foodNumber,fat_g:foodNumber,carb_g:foodNumber,\n  basis:{type:'string',enum:['weighed','label','photo','described','model_guess']},confidence:{type:'string',enum:['high','medium','low']},\n});\nconst foodEntrySchema = {...shape({eaten_at:{type:'string'},meal:{type:'string',enum:['breakfast','lunch','dinner','snack','drink']},title:{type:'string',minLength:1,maxLength:200},\n  note:{type:'string',maxLength:2000},input_kind:{type:'string',enum:['photo','text','mixed','app']},items:{type:'array',minItems:1,maxItems:40,items:foodItemSchema}}),required:['eaten_at','meal','title','input_kind','items']};\nconst FOOD_TOOLS = Object.freeze([\n  {name:'food_log',requiredScope:'i.write',description:foodInstructions+' action 为 add/update/void。新意图用新 UUID op_id，重试保留原参数。update/void 必须提供 base_revision；void 仅撤销该条。',inputSchema:{type:'object',properties:{\n    action:{type:'string',enum:['add','update','void']},op_id:idSchema,id:idSchema,base_revision:{type:'integer',minimum:1},entry:foodEntrySchema},required:['action','op_id','id'],additionalProperties:false},\n    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},\n  {name:'food_day',requiredScope:'i.read',description:'读取指定日或按配置时区本地 04:00 日界的今天，返回未撤销条目及累计。'+foodInstructions,inputSchema:{type:'object',properties:{date:{type:'string',pattern:\"^\\\\d{4}-\\\\d{2}-\\\\d{2}$\"}},additionalProperties:false},\n    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},\n]);\nconst foodUuid = value => typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);\nconst foodDate = value => typeof value==='string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;\nfunction foodTime(value) {\n  if(typeof value!=='string'||!foodDate(value.slice(0,10)))return false;\n  const m=value.match(/^\\d{4}-\\d{2}-\\d{2}T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.\\d{3})?(Z|[+-](\\d{2}):(\\d{2}))$/);\n  return !!m && +m[1]<24 && +m[2]<60 && +m[3]<60 && (m[4]==='Z'||+m[5]<=14&&+m[6]<60&&(+m[5]!==14||+m[6]===0)) && Number.isFinite(Date.parse(value));\n}\nfunction foodShape(value,keys,optional=[]) {\n  return object(value)&&keys.every(key=>Object.hasOwn(value,key))&&Object.keys(value).every(key=>keys.includes(key)||optional.includes(key));\n}\nfunction checkFoodEntry(entry) {\n  if(!object(entry))fail('invalid_food_entry');\n  if(Object.keys(entry).some(key=>!Object.hasOwn(foodEntrySchema.properties,key)))fail('food_field_not_allowed');\n  if(!foodShape(entry,foodEntrySchema.required,['note'])||!foodTime(entry.eaten_at)\n    ||!foodEntrySchema.properties.meal.enum.includes(entry.meal)||!foodEntrySchema.properties.input_kind.enum.includes(entry.input_kind)\n    ||typeof entry.title!=='string'||!entry.title.trim()||[...entry.title].length>200\n    ||entry.note!==undefined&&(typeof entry.note!=='string'||[...entry.note].length>2000)\n    ||!Array.isArray(entry.items)||entry.items.length<1||entry.items.length>40)fail('invalid_food_entry');\n  for(const item of entry.items) {\n    if(!foodShape(item,Object.keys(foodItemSchema.properties))||typeof item.name!=='string'||!item.name.trim()||[...item.name].length>100\n      ||!foodShape(item.food_ref,['source','id'])||!['model','label','personal','usda'].includes(item.food_ref.source)\n      ||!(item.food_ref.id===null||typeof item.food_ref.id==='string')\n      ||!['weighed','label','photo','described','model_guess'].includes(item.basis)||!['high','medium','low'].includes(item.confidence)\n      ||!['grams','grams_low','grams_high','kcal','protein_g','fat_g','carb_g'].every(key=>typeof item[key]==='number'&&Number.isFinite(item[key]))\n      ||!(0<item.grams_low&&item.grams_low<=item.grams&&item.grams<=item.grams_high&&item.grams_high<=5000)\n      ||!['kcal','protein_g','fat_g','carb_g'].every(key=>item[key]>=0&&item[key]<=10000))fail('invalid_food_item');\n  }\n}\n\nexport function createCandidateFoodTools({client,scopes,timeZone='Asia/Shanghai',now=()=>Date.now()}) {\n  if(!client||!Array.isArray(scopes)||scopes.some(scope=>!['food_entries:read','food_entries:create','food_entries:patch'].includes(scope)))throw new Error('invalid_food_configuration');\n  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});\n  function localDate(time) {\n    const parts=Object.fromEntries(formatter.formatToParts(new Date(time)).map(part=>[part.type,part.value]));\n    const date=new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);\n    if(Number(parts.hour)<4)date.setUTCDate(date.getUTCDate()-1);\n    return date.toISOString().slice(0,10);\n  }\n  const has=kind=>scopes.includes('food_entries:'+kind);\n  const tools=FOOD_TOOLS.filter(tool=>has('read')&&(tool.name==='food_day'||has('create')||has('patch')));\n  // Keep generated timestamps identical on retries. On restart/eviction, an existing\n  // Core op is fail-closed rather than reconstructing a different intent.\n  const intents=new Map();\n  async function day(date) {\n    const rows=[];let pageToken;\n    for(let n=0;n<200;n++) {\n      const page=await client.snapshot('food_entries',{limit:100,...(pageToken?{page_token:pageToken}:{})});\n      if(page.http_status!==200||!Array.isArray(page.records))fail(page.error?.code??'core_unavailable');\n      rows.push(...page.records.filter(row=>!row.deleted_at&&row.data?.voided!==true&&row.data?.local_date===date));\n      pageToken=page.next_page_token;\n      if(!pageToken) {\n        if(page.manifest?.base_cursor)await client.acknowledge('food_entries',page.manifest.base_cursor,page.snapshot_id);\n        rows.sort((a,b)=>Date.parse(a.data.eaten_at)-Date.parse(b.data.eaten_at)||a.id.localeCompare(b.id));\n        return {date,entries:rows,day_totals:Object.fromEntries(foodKeys.map(key=>[key,roundFood(rows.reduce((sum,row)=>sum+row.data.totals[key],0))]))};\n      }\n    }\n    fail('food_day_too_large');\n  }\n  const handlers={\n    async food_day(args={}) {\n      checkArgs(args,['date']);if(args.date!==undefined&&!foodDate(args.date))fail('invalid_food_date');\n      return day(args.date??localDate(now()));\n    },\n    async food_log(args={}) {\n      if(object(args)&&Object.keys(args).some(key=>!Object.hasOwn(FOOD_TOOLS[0].inputSchema.properties,key)))fail('food_field_not_allowed');\n      checkArgs(args,Object.keys(FOOD_TOOLS[0].inputSchema.properties),['action','op_id','id']);\n      if(!['add','update','void'].includes(args.action))fail('invalid_action');\n      if(!foodUuid(args.op_id)||!foodUuid(args.id)||args.op_id===args.id)fail('invalid_id');\n      const kind=args.action==='add'?'create':'patch';\n      if(!has(kind)||!has('read'))return {error:{code:'scope_forbidden',retryable:false},http_status:403};\n      if(args.action==='add'&&args.base_revision!==undefined||args.action!=='add'&&(!Number.isSafeInteger(args.base_revision)||args.base_revision<1))fail('invalid_base');\n      if(args.action==='void'&&args.entry!==undefined)fail('invalid_request');\n      if(args.action!=='void')checkFoodEntry(args.entry);\n      const data=args.action==='void'?{voided:true}:{...structuredClone(args.entry),note:args.entry.note??'',local_date:localDate(args.entry.eaten_at),totals:foodSum(args.entry.items),user_corrected:false,voided:false};\n      const intent={op_id:args.op_id,id:args.id,base_revision:args.action==='add'?0:args.base_revision,kind,actor:'agent_inferred',...(kind==='create'?{data,provenance:{source:'food_log',source_refs:[],import_batch_id:null}}:{patch:data})};\n      const fingerprint=JSON.stringify(intent);let cached=intents.get(args.op_id);\n      if(cached&&cached.fingerprint!==fingerprint)fail('idempotency_conflict');\n      if(!cached) {\n        if(client.operation) {\n          const prior=await client.operation('food_entries',args.op_id);\n          if(prior.http_status===200)fail('food_retry_state_unavailable');\n          if(prior.http_status!==404)fail(prior.error?.code??'core_unavailable');\n        }\n        const stamp=now();cached={fingerprint,created_at:new Date(stamp).toISOString(),expires_at:new Date(stamp+60*86400000).toISOString()};\n        if(intents.size>=1024)intents.delete(intents.keys().next().value);\n        intents.set(args.op_id,cached);\n      }\n      const result=await client.submit('food_entries',{...intent,created_at:cached.created_at,expires_at:cached.expires_at});\n      if(!['accepted','duplicate'].includes(result.outcome))return result;\n      const record=result.record??(await client.record('food_entries',args.id)).record;\n      if(!record?.data)fail('food_record_unavailable');\n      const snapshot=await day(record.data.local_date);\n      return {id:record.id,revision:record.revision,local_date:record.data.local_date,totals:record.data.totals,day_totals:snapshot.day_totals};\n    },\n  };\n  return {tools,handlers:Object.fromEntries(tools.map(tool=>[tool.name,handlers[tool.name]]))};\n}\n\nconst HERE = dirname(fileURLToPath(import.meta.url));"
      ],
      [
        "  antigravityWriteback = null,\n  sesameWriteback = null,\n}) {",
        "  antigravityWriteback = null,\n  sesameWriteback = null,\n  coreUrl = DEFAULTS.coreUrl,\n}) {"
      ],
      [
        "  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);",
        "  const foodCredential = loadFoodCredential(stateDir);\n  const foodTools = foodCredential ? createCandidateFoodTools({client:createFoodClient({coreUrl,token:foodCredential.token,coreInstanceId:foodCredential.core_instance_id}),scopes:['food_entries:read','food_entries:create','food_entries:patch'],timeZone:foodCredential.time_zone,now}) : null;\n  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools);"
      ],
      [
        "  const tools = listTools({ writeEnabled: Boolean(writeback) });\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.",
        "  const tools = [...listTools({ writeEnabled: Boolean(writeback) })];\n  if (foodTools) { Object.assign(handlers,foodTools.handlers); tools.push(...foodTools.tools); }\n  // These handlers are selected only from the verified OAuth token, never MCP arguments."
      ],
      [
        "  if (writeEnabled && !chatgptWriteback)",
        "  if (legacyWriteEnabled && !chatgptWriteback)"
      ],
      [
        "  const chatgptTools = listTools({ writeEnabled, frontend: 'chatgpt_web' });",
        "  const chatgptTools = [...listTools({ writeEnabled: legacyWriteEnabled, frontend: 'chatgpt_web' })];\n  if (foodTools) { Object.assign(chatgptHandlers,foodTools.handlers); chatgptTools.push(...foodTools.tools); }"
      ],
      [
        "  if (writeEnabled && !geminiWriteback)",
        "  if (legacyWriteEnabled && !geminiWriteback)"
      ],
      [
        "  const geminiTools = listTools({ writeEnabled, frontend: 'gemini_web' });",
        "  const geminiTools = listTools({ writeEnabled: legacyWriteEnabled, frontend: 'gemini_web' });"
      ],
      [
        "  if (writeEnabled && !antigravityWriteback)",
        "  if (legacyWriteEnabled && !antigravityWriteback)"
      ],
      [
        "  const antigravityTools = listTools({ writeEnabled, frontend: 'antigravity' });",
        "  const antigravityTools = [...listTools({ writeEnabled: legacyWriteEnabled, frontend: 'antigravity' })];\n  if (foodTools) { Object.assign(antigravityHandlers,foodTools.handlers); antigravityTools.push(...foodTools.tools); }"
      ],
      [
        "  if (writeEnabled && !sesameWriteback)",
        "  if (legacyWriteEnabled && !sesameWriteback)"
      ],
      [
        "  const sesameTools = listTools({ writeEnabled, frontend: 'sesame' });",
        "  const sesameTools = listTools({ writeEnabled: legacyWriteEnabled, frontend: 'sesame' });"
      ],
      [
        "  if (command === 'pair-core') {",
        "  if (command === 'set-food-credential') {\n    await saveFoodCredential({stateDir,coreUrl});\n    return;\n  }\n  if (command === 'pair-core') {"
      ],
      [
        "  const host = args.host ??",
        "  loadFoodCredential(stateDir); // Fail before opening any service or ledger.\n  const host = args.host ??"
      ],
      [
        "    antigravityEnabled,\n    sesameEnabled,\n    getReadModel,",
        "    antigravityEnabled,\n    sesameEnabled,\n    coreUrl,\n    getReadModel,"
      ],
      [
        "serve、set-passphrase、revoke-all、pair-core、issue-phone-token",
        "serve、set-passphrase、revoke-all、pair-core、issue-phone-token、set-food-credential"
      ],
      [
        "  main(process.argv.slice(2)).catch(() => {\n    process.stderr.write('启动或管理操作失败；请检查参数、权限与本机配置。\\n');",
        "  main(process.argv.slice(2)).catch((error) => {\n    // Food credential codes are fixed strings and never contain secrets.\n    const foodCode = /^(?:food_[a-z_]+|invalid_food_credential)(?::|$)/.test(String(error?.message ?? '')) ? error.message : null;\n    if (foodCode) { process.stderr.write(`${foodCode}\\n`); process.exitCode = 1; return; }\n    process.stderr.write('启动或管理操作失败；请检查参数、权限与本机配置。\\n');"
      ]
    ],
    "oauth": [],
    "mcp": [],
    "writeback": [],
    "diagnostics": []
  }
};

// ST1: study tools for claude_web/chatgpt_web, configured by <stateDir>/study.json. The legacy server
// inlines study_tools.mjs verbatim (asserted by study_candidate.test.mjs).
const STUDY_PATCHES = {
  "mainline": {
    "server": [
      [
        "import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';",
        "import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';"
      ],
      [
        "  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write'));",
        "  const studyTools = createStudyDomainTools({ stateDir, now });\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write') || studyTools);"
      ],
      [
        "  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[])];",
        "  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers,...studyTools?.claude_web.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[]),...(studyTools?.claude_web.tools??[])];"
      ],
      [
        "    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };\n  if (writeEnabled && !chatgptWriteback) {",
        "    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...studyTools?.chatgpt_web.handlers };\n  if (writeEnabled && !chatgptWriteback) {"
      ],
      [
        "  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools];",
        "  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools, ...(studyTools?.chatgpt_web.tools ?? [])];"
      ]
    ],
    "oauth": [],
    "mcp": [],
    "writeback": [],
    "diagnostics": []
  },
  "legacy": {
    "server": [
      [
        "const HERE = dirname(fileURLToPath(import.meta.url));",
        "// ST1 study tools. Self-contained (node: imports only) so the legacy candidate can inline this file verbatim.\n// Reads only today.md, state/sources.json and state/ledger.json under the configured study directory;\n// writes only new files in its inbox/. Never deletes, overwrites, follows links or creates directories.\nimport * as studyFs from 'node:fs';\nimport * as studyPath from 'node:path';\n\nexport class StudyInputError extends Error {}\nconst studyFail = code => { throw new StudyInputError(code); };\nconst studyObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);\nexport const STUDY_FRONTENDS = Object.freeze({claude_web:'claude', chatgpt_web:'chatgpt'});\nconst STUDY_TIME_ZONE = 'Asia/Shanghai';\nconst STUDY_LIMITS = Object.freeze({today:1024*1024, sources:32*1024*1024, ledger:16*1024*1024, sourceChars:20000, resultChars:8000});\nconst STUDY_HINT = '出题方式：先调 study_today 取当天要点（可传 subject 只取一科），必要时用 study_source 读原笔记；用互动题一题一题练，每次只问一个问题，等用户回答再讲评。用户说结束或学习单做完时，按 TUTOR_RULES 的【学习结果】格式整理（知识点名照抄学习单，结果只能是 对/错/不会），调用一次 study_result 写回；写回成功后告诉用户明早入账。';\nconst studyReadOnly = {readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};\nexport const STUDY_TOOLS = Object.freeze([\n  {name:'study_today',requiredScope:'i.read',description:'读取今天的学习单（家里电脑每天 06:30 生成）。返回学习单日期、是否是今天、科目列表，以及指定科目那一节或整份。is_today 为 false 时如实告诉用户学习单还没更新，不要假装是今天的。'+STUDY_HINT,\n    inputSchema:{type:'object',properties:{subject:{type:'string',minLength:1,maxLength:50,description:'科目名，与学习单二级标题一致，如 日语、英语、数据分析；不传返回整份。'}},additionalProperties:false},annotations:studyReadOnly},\n  {name:'study_source',requiredScope:'i.read',description:'按标题读取一篇学习笔记（飞书文档快照）正文，单次最多 20000 字，超出时用 offset 续读；不传 title 时返回笔记标题列表。以笔记为准出题，不编造出处。',\n    inputSchema:{type:'object',properties:{title:{type:'string',minLength:1,maxLength:200},offset:{type:'integer',minimum:0}},additionalProperties:false},annotations:studyReadOnly},\n  {name:'study_progress',requiredScope:'i.read',description:'读取学习进度：各科知识点数、掌握/模糊/未学、今天到期复习数、最近 7 天正确率、错次前 10 的薄弱点。数据是家里账本的最近一次快照（见 pulled_at）。',\n    inputSchema:{type:'object',properties:{subject:{type:'string',minLength:1,maxLength:50}},additionalProperties:false},annotations:studyReadOnly},\n  {name:'study_result',requiredScope:'i.write',description:'练完把一段【学习结果】写回家里学习目录的收件箱，次日由学习导师入账。content 不超过 8000 字，第一行必须是“【学习结果】YYYY-MM-DD 科目”。每次练习只调用一次；只新建文件，不能修改或删除已写的结果。',\n    inputSchema:{type:'object',properties:{content:{type:'string',minLength:1,maxLength:8000}},required:['content'],additionalProperties:false},\n    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},\n]);\n\nfunction studySameRoot(a, b) {\n  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;\n}\nexport function loadStudyConfig(stateDir) {\n  let text;\n  try { text = studyFs.readFileSync(studyPath.resolve(stateDir, 'study.json'), 'utf8'); }\n  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('study_config_invalid'); }\n  try {\n    const value = JSON.parse(text.replace(/^﻿/, ''));\n    if (!studyObject(value) || Object.keys(value).length !== 2 || value.format !== 'study-v1' || typeof value.study_dir !== 'string'\n      || !studyPath.isAbsolute(value.study_dir) || studyPath.resolve(value.study_dir) !== value.study_dir || value.study_dir.includes('\\0')) throw new Error();\n    return {format:value.format, study_dir:value.study_dir};\n  } catch { throw new Error('study_config_invalid'); }\n}\n\n// Every component under the root must be a real entry, never a symlink or junction.\nfunction studyRoot(root) {\n  let stat;\n  try { stat = studyFs.lstatSync(root); } catch { studyFail('study_dir_unavailable'); }\n  if (stat.isSymbolicLink() || !stat.isDirectory()) studyFail('study_path_forbidden');\n  let real;\n  try { real = studyFs.realpathSync.native(root); } catch { studyFail('study_dir_unavailable'); }\n  if (!studySameRoot(real, root)) studyFail('study_path_forbidden');\n  return real;\n}\nfunction studyEntry(root, parts, kind) {\n  const real = studyRoot(root);\n  let current = root, stat;\n  for (const part of parts) {\n    current = studyPath.join(current, part);\n    try { stat = studyFs.lstatSync(current); }\n    catch (error) { studyFail(error.code === 'ENOENT' ? 'study_file_missing' : 'study_dir_unavailable'); }\n    if (stat.isSymbolicLink()) studyFail('study_path_forbidden');\n  }\n  if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) studyFail('study_path_forbidden');\n  let resolved;\n  try { resolved = studyFs.realpathSync.native(current); } catch { studyFail('study_dir_unavailable'); }\n  if (!studySameRoot(resolved, studyPath.join(real, ...parts))) studyFail('study_path_forbidden');\n  return current;\n}\nfunction studyRead(root, parts, limit) {\n  const path = studyEntry(root, parts, 'file');\n  let fd;\n  try {\n    fd = studyFs.openSync(path, 'r');\n    const stat = studyFs.fstatSync(fd);\n    if (!stat.isFile()) studyFail('study_path_forbidden');\n    if (stat.size > limit) studyFail('study_file_too_large');\n    const bytes = studyFs.readFileSync(fd);\n    if (bytes.length > limit) studyFail('study_file_too_large');\n    return bytes.toString('utf8').replace(/^﻿/, '');\n  } catch (error) {\n    if (error instanceof StudyInputError) throw error;\n    studyFail('study_dir_unavailable');\n  } finally { if (fd !== undefined) studyFs.closeSync(fd); }\n}\nfunction studyJson(root, name, limit) {\n  try { const value = JSON.parse(studyRead(root, ['state', name], limit)); if (studyObject(value)) return value; }\n  catch (error) { if (error instanceof StudyInputError) throw error; }\n  studyFail('study_snapshot_invalid');\n}\nfunction studyArgs(args, allowed, required = []) {\n  if (!studyObject(args) || Object.keys(args).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(args, key))) studyFail('invalid_request');\n}\nfunction studySubject(value) {\n  if (value === undefined) return undefined;\n  if (typeof value !== 'string' || !value.trim() || [...value].length > 50 || /[\\0\\r\\n]/.test(value)) studyFail('invalid_study_subject');\n  return value.trim();\n}\nconst studyValidDate = value => typeof value === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(value)\n  && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;\nconst studyDay = (date, delta) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };\nfunction studyClock(time) {\n  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone:STUDY_TIME_ZONE, year:'numeric', month:'2-digit', day:'2-digit',\n    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'}).formatToParts(new Date(time)).map(part => [part.type, part.value]));\n  return {date:`${parts.year}-${parts.month}-${parts.day}`, stamp:`${parts.hour}${parts.minute}${parts.second}`};\n}\n// \"## 日语（25 分钟）\" → 日语\nconst studyHeading = line => line.slice(3).split(/[（(]/)[0].trim();\nfunction studyTodayPayload(text, today, subject) {\n  const lines = text.replace(/\\r\\n/g, '\\n').split('\\n');\n  const match = /^# 学习单 (\\d{4}-\\d{2}-\\d{2})(?:\\s|$)/.exec(lines[0] ?? '');\n  const date = match && studyValidDate(match[1]) ? match[1] : null;\n  const sections = [];let header = [];\n  for (const line of lines) {\n    if (line.startsWith('## ')) sections.push({subject:studyHeading(line), lines:[line]});\n    else if (sections.length) sections.at(-1).lines.push(line);\n    else header.push(line);\n  }\n  const subjects = sections.map(section => section.subject);\n  const base = {date, today, is_today:date === today, subjects};\n  if (subject === undefined) return {...base, content:text.replace(/\\r\\n/g, '\\n').trimEnd()};\n  const section = sections.find(item => item.subject === subject);\n  if (!section) studyFail('study_subject_not_found');\n  return {...base, subject, header:header.join('\\n').trimEnd(), content:section.lines.join('\\n').trimEnd()};\n}\nfunction studyProgressPayload(ledger, today, subject) {\n  if (!Array.isArray(ledger.records) || !Array.isArray(ledger.practice)) studyFail('study_snapshot_invalid');\n  const fields = row => studyObject(row) && studyObject(row.fields) ? row.fields : {};\n  const weekStart = studyDay(today, -6), bySubject = new Map();\n  const entry = name => {\n    if (!bySubject.has(name)) bySubject.set(name, {subject:name, total:0, mastery:{掌握:0, 模糊:0, 未学:0}, due_today:0,\n      last_7_days:{answered:0, correct:0, accuracy:null}, weak_points:[]});\n    return bySubject.get(name);\n  };\n  for (const row of ledger.records) {\n    const f = fields(row);\n    if (typeof f.科目 !== 'string' || subject !== undefined && f.科目 !== subject) continue;\n    const item = entry(f.科目);item.total++;\n    if (Object.hasOwn(item.mastery, f.掌握度)) item.mastery[f.掌握度]++;\n    if (typeof f.下次复习 === 'string' && studyValidDate(f.下次复习.slice(0, 10)) && f.下次复习.slice(0, 10) <= today) item.due_today++;\n    if (Number.isSafeInteger(f.错次) && f.错次 > 0 && typeof f.知识点 === 'string')\n      item.weak_points.push({知识点:f.知识点, 错次:f.错次, 掌握度:f.掌握度 ?? null, 下次复习:typeof f.下次复习 === 'string' ? f.下次复习.slice(0, 10) : null});\n  }\n  for (const row of ledger.practice) {\n    const f = fields(row);\n    if (typeof f.科目 !== 'string' || subject !== undefined && f.科目 !== subject || typeof f.时间 !== 'string') continue;\n    const time = Date.parse(f.时间);\n    if (!Number.isFinite(time)) continue;\n    const day = studyClock(time).date;\n    if (day < weekStart || day > today || !['对', '错', '不会'].includes(f.结果)) continue;\n    const item = entry(f.科目);item.last_7_days.answered++;if (f.结果 === '对') item.last_7_days.correct++;\n  }\n  const subjects = [...bySubject.values()].map(item => ({...item,\n    last_7_days:{...item.last_7_days, accuracy:item.last_7_days.answered ? Math.round(item.last_7_days.correct / item.last_7_days.answered * 1000) / 1000 : null},\n    weak_points:item.weak_points.sort((a, b) => b.错次 - a.错次 || a.知识点.localeCompare(b.知识点)).slice(0, 10)}));\n  if (subject !== undefined && !subjects.length) studyFail('study_subject_not_found');\n  return {pulled_at:typeof ledger.pulled_at === 'string' ? ledger.pulled_at : null, today, subjects};\n}\nfunction studyResultContent(value) {\n  if (typeof value !== 'string' || /[\\0-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]/.test(value)) studyFail('invalid_study_result');\n  const text = value.replace(/^﻿/, '').replace(/\\r\\n/g, '\\n').trim();\n  if (!text || [...text].length > STUDY_LIMITS.resultChars) studyFail('study_result_too_long');\n  const match = /^【学习结果】(\\d{4}-\\d{2}-\\d{2}) ([^\\s][^\\n]{0,49})$/.exec(text.split('\\n')[0].trimEnd());\n  if (!match || !studyValidDate(match[1])) studyFail('invalid_study_result_header');\n  return text;\n}\n\nexport function createStudyTools({studyDir, frontend, now = () => Date.now()}) {\n  if (typeof studyDir !== 'string' || !studyPath.isAbsolute(studyDir) || !Object.hasOwn(STUDY_FRONTENDS, frontend)) throw new Error('invalid_study_configuration');\n  const today = () => studyClock(now()).date;\n  const handlers = {\n    async study_today(args = {}) {\n      studyArgs(args, ['subject']);\n      return studyTodayPayload(studyRead(studyDir, ['today.md'], STUDY_LIMITS.today), today(), studySubject(args.subject));\n    },\n    async study_source(args = {}) {\n      studyArgs(args, ['title', 'offset']);\n      if (args.title === undefined && args.offset !== undefined) studyFail('invalid_request');\n      if (args.title !== undefined && (typeof args.title !== 'string' || !args.title.trim() || [...args.title].length > 200)) studyFail('invalid_study_title');\n      if (args.offset !== undefined && (!Number.isSafeInteger(args.offset) || args.offset < 0)) studyFail('invalid_study_offset');\n      const snapshot = studyJson(studyDir, 'sources.json', STUDY_LIMITS.sources);\n      if (!Array.isArray(snapshot.sources)) studyFail('study_snapshot_invalid');\n      const sources = snapshot.sources.filter(item => studyObject(item) && typeof item.title === 'string' && typeof item.document?.content === 'string');\n      const url = item => typeof item.url === 'string' ? item.url : null;\n      if (args.title === undefined) return {pulled_at:snapshot.pulled_at ?? null, sources:sources.map(item => ({title:item.title, url:url(item), chars:[...item.document.content].length}))};\n      const found = sources.find(item => item.title.trim() === args.title.trim());\n      if (!found) studyFail('study_source_not_found');\n      const chars = [...found.document.content], offset = args.offset ?? 0;\n      if (offset > chars.length) studyFail('invalid_study_offset');\n      const end = Math.min(chars.length, offset + STUDY_LIMITS.sourceChars);\n      return {pulled_at:snapshot.pulled_at ?? null, title:found.title, url:url(found), total_chars:chars.length, offset,\n        content:chars.slice(offset, end).join(''), next_offset:end < chars.length ? end : null};\n    },\n    async study_progress(args = {}) {\n      studyArgs(args, ['subject']);\n      return studyProgressPayload(studyJson(studyDir, 'ledger.json', STUDY_LIMITS.ledger), today(), studySubject(args.subject));\n    },\n    async study_result(args = {}) {\n      studyArgs(args, ['content'], ['content']);\n      const text = studyResultContent(args.content);\n      const inbox = studyEntry(studyDir, ['inbox'], 'dir');\n      const clock = studyClock(now()), name = `${clock.date}-${clock.stamp}-${STUDY_FRONTENDS[frontend]}.md`;\n      if (!/^\\d{4}-\\d{2}-\\d{2}-\\d{6}-(?:claude|chatgpt)\\.md$/.test(name)) studyFail('invalid_study_result');\n      let fd;\n      try { fd = studyFs.openSync(studyPath.join(inbox, name), 'wx', 0o600); }\n      catch (error) { studyFail(error.code === 'EEXIST' ? 'study_result_exists' : 'study_dir_unavailable'); }\n      try { studyFs.writeFileSync(fd, text + '\\n', 'utf8'); }\n      catch { studyFail('study_result_write_failed'); }\n      finally { studyFs.closeSync(fd); }\n      return {written:true, file:'inbox/' + name, chars:[...text].length};\n    },\n  };\n  return {tools:STUDY_TOOLS, handlers};\n}\n\nconst HERE = dirname(fileURLToPath(import.meta.url));"
      ],
      [
        "  if (!(error instanceof FoodInputError)) throw error;",
        "  if (!(error instanceof FoodInputError) && !(error instanceof StudyInputError)) throw error;"
      ],
      [
        "!['food_log','food_day'].includes(name)",
        "![...['food_log','food_day'],...STUDY_TOOLS.map(item => item.name)].includes(name)"
      ],
      [
        "  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools);",
        "  const studyConfig = loadStudyConfig(stateDir);\n  // ST1: study tools for Claude and ChatGPT only; the frontend comes from the verified OAuth token.\n  const studyTools = studyConfig ? Object.fromEntries(Object.keys(STUDY_FRONTENDS).map(frontend => [frontend, createStudyTools({ studyDir: studyConfig.study_dir, frontend, now })])) : null;\n  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools || studyTools);"
      ],
      [
        "  if (foodTools) { Object.assign(handlers,foodTools.handlers); tools.push(...foodTools.tools); }",
        "  if (foodTools) { Object.assign(handlers,foodTools.handlers); tools.push(...foodTools.tools); }\n  if (studyTools) { Object.assign(handlers,studyTools.claude_web.handlers); tools.push(...studyTools.claude_web.tools); }"
      ],
      [
        "  if (foodTools) { Object.assign(chatgptHandlers,foodTools.handlers); chatgptTools.push(...foodTools.tools); }",
        "  if (foodTools) { Object.assign(chatgptHandlers,foodTools.handlers); chatgptTools.push(...foodTools.tools); }\n  if (studyTools) { Object.assign(chatgptHandlers,studyTools.chatgpt_web.handlers); chatgptTools.push(...studyTools.chatgpt_web.tools); }"
      ],
      [
        "  loadFoodCredential(stateDir); // Fail before opening any service or ledger.",
        "  loadFoodCredential(stateDir); // Fail before opening any service or ledger.\n  loadStudyConfig(stateDir);"
      ],
      [
        "/^(?:food_[a-z_]+|invalid_food_credential)(?::|$)/",
        "/^(?:food_[a-z_]+|invalid_food_credential|study_[a-z_]+)(?::|$)/"
      ]
    ],
    "oauth": [],
    "mcp": [],
    "writeback": [],
    "diagnostics": []
  }
};

// HR1: heart_rate for claude_web/chatgpt_web/antigravity/sesame, configured by <stateDir>/heart_rate.json. The legacy
// server inlines heart_rate.mjs verbatim (read from this checkout; asserted by heart_rate.test.mjs).
const HEART_RATE_SOURCE = readFileSync(join(REPO_ROOT,'tools','i_remote_mcp','heart_rate.mjs'),'utf8').replaceAll('\r\n','\n');
assert.ok(!/\$[$&`'<0-9]/.test(HEART_RATE_SOURCE),'heart_rate.mjs must not contain String.replace patterns');
const HEART_RATE_PATCHES = {
  "mainline": {
    "server": [
      ["import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';",
        "import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, createHeartRateDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\nimport { HEART_RATE_DEFAULT_PORT, createHeartRateIngestServer } from './heart_rate.mjs';"],
      ["  const studyTools = createStudyDomainTools({ stateDir, now });\n",
        "  const studyTools = createStudyDomainTools({ stateDir, now });\n  const heartRate = createHeartRateDomainTools({ stateDir, now });\n"],
      ["...domainTools?.handlers,...studyTools?.claude_web.handlers};",
        "...domainTools?.handlers,...studyTools?.claude_web.handlers,...heartRate?.handlers};"],
      ["...(domainTools?.tools??[]),...(studyTools?.claude_web.tools??[])];",
        "...(domainTools?.tools??[]),...(studyTools?.claude_web.tools??[]),...(heartRate?.tools??[])];"],
      ["    ...studyTools?.chatgpt_web.handlers };",
        "    ...studyTools?.chatgpt_web.handlers,\n    ...heartRate?.handlers };"],
      ["    ...chatgptDomainTools, ...(studyTools?.chatgpt_web.tools ?? [])];",
        "    ...chatgptDomainTools, ...(studyTools?.chatgpt_web.tools ?? []), ...(heartRate?.tools ?? [])];"],
      ["    frontend: 'antigravity' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };",
        "    frontend: 'antigravity' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...heartRate?.handlers };"],
      ["  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools];",
        "  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools, ...(heartRate?.tools ?? [])];"],
      ["    ...Object.fromEntries(sesameDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };",
        "    ...Object.fromEntries(sesameDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...heartRate?.handlers };"],
      ["    ...sesameDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' }))];",
        "    ...sesameDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' })), ...(heartRate?.tools ?? [])];"],
      ["  return { server, oauth, sessions };",
        "  return { server, oauth, sessions, heartRate };"],
      ["  const { server, oauth } = createApp({",
        "  const { server, oauth, heartRate } = createApp({"],
      ["  if (!oauth.hasPassphrase()) process.stderr.write('警告：尚未设置口令，授权页会拒绝所有请求。先运行 set-passphrase。\\n');",
        "  let heartRateServer = null;\n  if (heartRate) {\n    // HR1: bind to loopback only; the phone reaches it solely through `tailscale serve`, which sets Tailscale-User-Login.\n    const heartRatePort = Number(process.env.I_REMOTE_MCP_HEART_RATE_PORT ?? HEART_RATE_DEFAULT_PORT);\n    heartRateServer = createHeartRateIngestServer({ store: heartRate.store, config: heartRate.config }).server;\n    heartRateServer.listen(heartRatePort, '127.0.0.1', () => {\n      process.stderr.write(`心率接收通道监听 http://127.0.0.1:${heartRatePort}/v1/heart-rate/samples（只经 tailscale serve，不要接公网隧道）\\n`);\n    });\n  }\n  if (!oauth.hasPassphrase()) process.stderr.write('警告：尚未设置口令，授权页会拒绝所有请求。先运行 set-passphrase。\\n');"],
      ["server.close(); phoneServer?.close(); getReadModel.close();",
        "server.close(); phoneServer?.close(); heartRateServer?.close(); getReadModel.close();"]
    ],
    "oauth": [],
    "mcp": [],
    "writeback": [],
    "diagnostics": []
  },
  "legacy": {
    "server": [
      ["const HERE = dirname(fileURLToPath(import.meta.url));",
        HEART_RATE_SOURCE.trimEnd()+"\n\n"+"const HERE = dirname(fileURLToPath(import.meta.url));"],
      ["  if (!(error instanceof FoodInputError) && !(error instanceof StudyInputError)) throw error;",
        "  if (!(error instanceof FoodInputError) && !(error instanceof StudyInputError) && !(error instanceof HeartRateInputError)) throw error;"],
      ["![...['food_log','food_day'],...STUDY_TOOLS.map(item => item.name)].includes(name)",
        "![...['food_log','food_day'],...STUDY_TOOLS.map(item => item.name),...HEART_RATE_TOOLS.map(item => item.name)].includes(name)"],
      ["  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools || studyTools);",
        "  // HR1: heart_rate for Claude, ChatGPT, Antigravity and Sesame; the ingest listener in main() shares this store.\n  const heartRateConfig = loadHeartRateConfig(stateDir);\n  const heartRateStore = heartRateConfig ? createHeartRateStore({ stateDir, now }) : null;\n  const heartRateTools = heartRateStore ? createHeartRateTools({ store: heartRateStore }) : null;\n  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools || studyTools);"],
      ["  if (studyTools) { Object.assign(handlers,studyTools.claude_web.handlers); tools.push(...studyTools.claude_web.tools); }",
        "  if (studyTools) { Object.assign(handlers,studyTools.claude_web.handlers); tools.push(...studyTools.claude_web.tools); }\n  if (heartRateTools) { Object.assign(handlers,heartRateTools.handlers); tools.push(...heartRateTools.tools); }"],
      ["  if (studyTools) { Object.assign(chatgptHandlers,studyTools.chatgpt_web.handlers); chatgptTools.push(...studyTools.chatgpt_web.tools); }",
        "  if (studyTools) { Object.assign(chatgptHandlers,studyTools.chatgpt_web.handlers); chatgptTools.push(...studyTools.chatgpt_web.tools); }\n  if (heartRateTools) { Object.assign(chatgptHandlers,heartRateTools.handlers); chatgptTools.push(...heartRateTools.tools); }"],
      ["  if (foodTools) { Object.assign(antigravityHandlers,foodTools.handlers); antigravityTools.push(...foodTools.tools); }",
        "  if (foodTools) { Object.assign(antigravityHandlers,foodTools.handlers); antigravityTools.push(...foodTools.tools); }\n  if (heartRateTools) { Object.assign(antigravityHandlers,heartRateTools.handlers); antigravityTools.push(...heartRateTools.tools); }"],
      ["  const sesameTools = listTools({ writeEnabled: legacyWriteEnabled, frontend: 'sesame' });",
        "  const sesameTools = [...listTools({ writeEnabled: legacyWriteEnabled, frontend: 'sesame' })];\n  if (heartRateTools) { Object.assign(sesameHandlers,heartRateTools.handlers); sesameTools.push(...heartRateTools.tools); }"],
      ["  return { server, oauth, sessions };",
        "  return { server, oauth, sessions, heartRate: heartRateStore ? { store: heartRateStore, config: heartRateConfig } : null };"],
      ["  const { server, oauth } = createApp({",
        "  const { server, oauth, heartRate } = createApp({"],
      ["  if (!oauth.hasPassphrase()) process.stderr.write('警告：尚未设置口令，授权页会拒绝所有请求。先运行 set-passphrase。\\n');",
        "  let heartRateServer = null;\n  if (heartRate) {\n    // HR1: bind to loopback only; the phone reaches it solely through `tailscale serve`, which sets Tailscale-User-Login.\n    const heartRatePort = Number(process.env.I_REMOTE_MCP_HEART_RATE_PORT ?? HEART_RATE_DEFAULT_PORT);\n    heartRateServer = createHeartRateIngestServer({ store: heartRate.store, config: heartRate.config }).server;\n    heartRateServer.listen(heartRatePort, '127.0.0.1', () => {\n      process.stderr.write(`心率接收通道监听 http://127.0.0.1:${heartRatePort}/v1/heart-rate/samples（只经 tailscale serve，不要接公网隧道）\\n`);\n    });\n  }\n  if (!oauth.hasPassphrase()) process.stderr.write('警告：尚未设置口令，授权页会拒绝所有请求。先运行 set-passphrase。\\n');"],
      ["server.close(); phoneServer?.close(); getReadModel.close();",
        "server.close(); phoneServer?.close(); heartRateServer?.close(); getReadModel.close();"],
      ["  loadFoodCredential(stateDir); // Fail before opening any service or ledger.\n  loadStudyConfig(stateDir);",
        "  loadFoodCredential(stateDir); // Fail before opening any service or ledger.\n  loadStudyConfig(stateDir);\n  loadHeartRateConfig(stateDir);"],
      ["/^(?:food_[a-z_]+|invalid_food_credential|study_[a-z_]+)(?::|$)/",
        "/^(?:food_[a-z_]+|invalid_food_credential|study_[a-z_]+|heart_rate_[a-z_]+)(?::|$)/"]
    ],
    "oauth": [],
    "mcp": [],
    "writeback": [],
    "diagnostics": []
  }
};

// Gemini (11-05) sends MCP-Protocol-Version 2025-11-25 and was rejected with 400 before any RPC.
// Accept it, and record the date-shaped header as a fixed diagnostics label.
const PROTOCOL_VERSION_HUNKS = {
  "mcp": [
    ["export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26']);",
      "export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26']);"]
  ],
  "diagnostics": [
    ["export function createRequestDiagnostics(",
      "// Date-shaped MCP-Protocol-Version values only; anything else collapses to a fixed label.\nexport function protocolVersionLabel(value) {\n  if (value === undefined || value === null || value === '') return 'absent';\n  return typeof value === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(value) ? value : 'other';\n}\n\nexport function createRequestDiagnostics("],
    ["    origin: endpoint(req.headers.origin, ['https://claude.ai/', 'https://claude.com/', `${issuer}/`]),\n  };\n",
      "    origin: endpoint(req.headers.origin, ['https://claude.ai/', 'https://claude.com/', `${issuer}/`]),\n  };\n  if (req.headers['mcp-protocol-version'] !== undefined) base.protocol_version = protocolVersionLabel(req.headers['mcp-protocol-version']);\n"]
  ],
  "server": [],
  "oauth": [],
  "writeback": []
};
const PROTOCOL_PATCHES = { "mainline": PROTOCOL_VERSION_HUNKS, "legacy": PROTOCOL_VERSION_HUNKS };

// G1 (11-05): Gemini calls tools now; give it the ChatGPT tool set (food, study, heart_rate).
const GEMINI_TOOLS_PATCHES = {
  "mainline": {
    "server": [
      [
            "  const geminiDomainTools = chatgptDomainTools.filter(tool => !['food_log', 'food_day'].includes(tool.name));\n  const chatgptHandlers = {",
            "  const chatgptHandlers = {"
      ],
      [
            "    frontend: 'gemini_web' }),\n    ...Object.fromEntries(geminiDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])) };",
            "    frontend: 'gemini_web' }),\n    // G1 (11-05): Gemini now calls tools, so it gets the ChatGPT set.\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...studyTools?.gemini_web.handlers,\n    ...heartRate?.handlers };"
      ],
      [
            "  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...geminiDomainTools];",
            "  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...chatgptDomainTools, ...(studyTools?.gemini_web.tools ?? []), ...(heartRate?.tools ?? [])];"
      ]
],
    "oauth": [], "mcp": [], "writeback": [], "diagnostics": []
  },
  "legacy": {
    "server": [
      [
            "export const STUDY_FRONTENDS = Object.freeze({claude_web:'claude', chatgpt_web:'chatgpt'});",
            "export const STUDY_FRONTENDS = Object.freeze({claude_web:'claude', chatgpt_web:'chatgpt', gemini_web:'gemini'});"
      ],
      [
            "(?:claude|chatgpt)\\.md$",
            "(?:claude|chatgpt|gemini)\\.md$"
      ],
      [
            "  const geminiTools = listTools({ writeEnabled: legacyWriteEnabled, frontend: 'gemini_web' });",
            "  // G1 (11-05): Gemini now calls tools, so it gets the ChatGPT set.\n  const geminiTools = [...listTools({ writeEnabled: legacyWriteEnabled, frontend: 'gemini_web' })];\n  if (foodTools) { Object.assign(geminiHandlers,foodTools.handlers); geminiTools.push(...foodTools.tools); }\n  if (studyTools) { Object.assign(geminiHandlers,studyTools.gemini_web.handlers); geminiTools.push(...studyTools.gemini_web.tools); }\n  if (heartRateTools) { Object.assign(geminiHandlers,heartRateTools.handlers); geminiTools.push(...heartRateTools.tools); }"
      ]
],
    "oauth": [], "mcp": [], "writeback": [], "diagnostics": []
  }
};

// M1 (11-07): life_digest / life_todo for every frontend and a short life snapshot on i_chat_turn start, configured by
// <stateDir>/life_digest.json. The legacy server inlines life_digest.mjs verbatim (asserted by life_digest.test.mjs).
const LIFE_DIGEST_SOURCE = readFileSync(join(REPO_ROOT,'tools','i_remote_mcp','life_digest.mjs'),'utf8').replaceAll('\r\n','\n');
assert.ok(!/\$[$&`'<0-9]/.test(LIFE_DIGEST_SOURCE),'life_digest.mjs must not contain String.replace patterns');
const LIFE_DIGEST_ATTACH = "  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n";
const LIFE_DIGEST_PATCHES = {
  "mainline": {
    "server": [
      ["createHeartRateDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';",
        "createHeartRateDomainTools, createLifeDigestDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';"],
      [LIFE_DIGEST_ATTACH,
        "  // M1: life_digest / life_todo for every frontend; i_chat_turn start also returns a short life snapshot.\n  const lifeDigest = createLifeDigestDomainTools({ stateDir, now });\n  if (lifeDigest) {\n    for (const [frontendHandlers, frontendTools] of [[handlers, tools], [chatgptHandlers, chatgptTools], [geminiHandlers, geminiTools],\n      [antigravityHandlers, antigravityTools], [sesameHandlers, sesameTools]]) lifeDigest.attach(frontendHandlers, frontendTools, { writeback, getReadModel });\n  }\n"+LIFE_DIGEST_ATTACH]
    ],
    "oauth": [], "mcp": [], "writeback": [], "diagnostics": []
  },
  "legacy": {
    "server": [
      ["const HERE = dirname(fileURLToPath(import.meta.url));",
        LIFE_DIGEST_SOURCE.trimEnd()+"\n\n"+"const HERE = dirname(fileURLToPath(import.meta.url));"],
      ["  if (!(error instanceof FoodInputError) && !(error instanceof StudyInputError) && !(error instanceof HeartRateInputError)) throw error;",
        "  if (!(error instanceof FoodInputError) && !(error instanceof StudyInputError) && !(error instanceof HeartRateInputError) && !(error instanceof LifeDigestInputError)) throw error;"],
      ["...HEART_RATE_TOOLS.map(item => item.name)].includes(name)",
        "...HEART_RATE_TOOLS.map(item => item.name),...LIFE_DIGEST_TOOLS.map(item => item.name)].includes(name)"],
      [LIFE_DIGEST_ATTACH,
        "  // M1: life_digest / life_todo for every frontend; i_chat_turn start also returns a short life snapshot.\n  const lifeDigest = createLifeDigest({ stateDir, now });\n  if (lifeDigest) {\n    for (const [frontendHandlers, frontendTools] of [[handlers, tools], [chatgptHandlers, chatgptTools], [geminiHandlers, geminiTools],\n      [antigravityHandlers, antigravityTools], [sesameHandlers, sesameTools]]) lifeDigest.attach(frontendHandlers, frontendTools, { writeback, getReadModel });\n  }\n"+LIFE_DIGEST_ATTACH],
      ["  loadStudyConfig(stateDir);\n  loadHeartRateConfig(stateDir);",
        "  loadStudyConfig(stateDir);\n  loadHeartRateConfig(stateDir);\n  loadLifeDigestConfig(stateDir);"],
      ["|heart_rate_[a-z_]+)(?::|$)/",
        "|heart_rate_[a-z_]+|life_digest_[a-z_]+)(?::|$)/"]
    ],
    "oauth": [], "mcp": [], "writeback": [], "diagnostics": []
  }
};

// E1 (11-07, after M1): expense_log/expense_day for Claude, ChatGPT, Gemini and Antigravity, enabled by <stateDir>/expense.json and
// written with the food writer credential. The legacy server inlines expense_tools.mjs verbatim (asserted by expense_tools.test.mjs).
const EXPENSE_SOURCE = readFileSync(join(REPO_ROOT,'tools','i_remote_mcp','expense_tools.mjs'),'utf8').replaceAll('\r\n','\n');
assert.ok(!/\$[$&`'<0-9]/.test(EXPENSE_SOURCE),'expense_tools.mjs must not contain String.replace patterns');
const EXPENSE_PATCHES = {
  "mainline": {"server": [], "oauth": [], "mcp": [], "writeback": [], "diagnostics": []},
  "legacy": {
    "server": [
      ["const HERE = dirname(fileURLToPath(import.meta.url));",
        EXPENSE_SOURCE.trimEnd()+"\n\n"+"const HERE = dirname(fileURLToPath(import.meta.url));"],
      ["...LIFE_DIGEST_TOOLS.map(item => item.name)].includes(name)",
        "...LIFE_DIGEST_TOOLS.map(item => item.name),...EXPENSE_TOOL_NAMES].includes(name)"],
      [" && !(error instanceof LifeDigestInputError)) throw error;",
        " && !(error instanceof LifeDigestInputError) && !(error instanceof ExpenseInputError)) throw error;"],
      ["  const heartRateTools = heartRateStore ? createHeartRateTools({ store: heartRateStore }) : null;\n",
        "  const heartRateTools = heartRateStore ? createHeartRateTools({ store: heartRateStore }) : null;\n  // E1: expense tools need both expense.json and the food writer credential; source_frontend comes from the verified OAuth token.\n  const expenseConfig = loadExpenseConfig(stateDir);\n  const expenseClient = expenseConfig && foodCredential ? createExpenseClient({coreUrl,token:foodCredential.token,coreInstanceId:foodCredential.core_instance_id}) : null;\n  const expenseTools = expenseClient ? Object.fromEntries(EXPENSE_TOOL_FRONTENDS.map(frontend => [frontend, createExpenseTools({ client: expenseClient, frontend, timeZone: foodCredential.time_zone, now })])) : null;\n"],
      ["  if (heartRateTools) { Object.assign(handlers,heartRateTools.handlers); tools.push(...heartRateTools.tools); }",
        "  if (heartRateTools) { Object.assign(handlers,heartRateTools.handlers); tools.push(...heartRateTools.tools); }\n  if (expenseTools) { Object.assign(handlers,expenseTools.claude_web.handlers); tools.push(...expenseTools.claude_web.tools); }"],
      ["  if (heartRateTools) { Object.assign(chatgptHandlers,heartRateTools.handlers); chatgptTools.push(...heartRateTools.tools); }",
        "  if (heartRateTools) { Object.assign(chatgptHandlers,heartRateTools.handlers); chatgptTools.push(...heartRateTools.tools); }\n  if (expenseTools) { Object.assign(chatgptHandlers,expenseTools.chatgpt_web.handlers); chatgptTools.push(...expenseTools.chatgpt_web.tools); }"],
      ["  if (heartRateTools) { Object.assign(geminiHandlers,heartRateTools.handlers); geminiTools.push(...heartRateTools.tools); }",
        "  if (heartRateTools) { Object.assign(geminiHandlers,heartRateTools.handlers); geminiTools.push(...heartRateTools.tools); }\n  if (expenseTools) { Object.assign(geminiHandlers,expenseTools.gemini_web.handlers); geminiTools.push(...expenseTools.gemini_web.tools); }"],
      ["  if (heartRateTools) { Object.assign(antigravityHandlers,heartRateTools.handlers); antigravityTools.push(...heartRateTools.tools); }",
        "  if (heartRateTools) { Object.assign(antigravityHandlers,heartRateTools.handlers); antigravityTools.push(...heartRateTools.tools); }\n  if (expenseTools) { Object.assign(antigravityHandlers,expenseTools.antigravity.handlers); antigravityTools.push(...expenseTools.antigravity.tools); }"],
      ["  loadHeartRateConfig(stateDir);\n  loadLifeDigestConfig(stateDir);",
        "  loadHeartRateConfig(stateDir);\n  loadLifeDigestConfig(stateDir);\n  loadExpenseConfig(stateDir);"],
      ["|life_digest_[a-z_]+)(?::|$)/",
        "|life_digest_[a-z_]+|expense_[a-z_]+)(?::|$)/"]
    ],
    "oauth": [], "mcp": [], "writeback": [], "diagnostics": []
  }
};

// N2 (11-08, after E1): notes_recent/notes_search/notes_read over the home Feishu notes mirror, for Claude, ChatGPT, Gemini and
// Antigravity, enabled by <stateDir>/notes.json. Read-only. The legacy server inlines notes_tools.mjs verbatim (asserted by notes_tools.test.mjs).
const NOTES_SOURCE = readFileSync(join(REPO_ROOT,'tools','i_remote_mcp','notes_tools.mjs'),'utf8').replaceAll('\r\n','\n');
assert.ok(!/\$[$&`'<0-9]/.test(NOTES_SOURCE),'notes_tools.mjs must not contain String.replace patterns');
const NOTES_PATCHES = {
  "mainline": {"server": [], "oauth": [], "mcp": [], "writeback": [], "diagnostics": []},
  "legacy": {
    "server": [
      ["const HERE = dirname(fileURLToPath(import.meta.url));",
        NOTES_SOURCE.trimEnd()+"\n\n"+"const HERE = dirname(fileURLToPath(import.meta.url));"],
      ["...LIFE_DIGEST_TOOLS.map(item => item.name),...EXPENSE_TOOL_NAMES].includes(name)",
        "...LIFE_DIGEST_TOOLS.map(item => item.name),...EXPENSE_TOOL_NAMES,...NOTES_TOOLS.map(item => item.name)].includes(name)"],
      [" && !(error instanceof LifeDigestInputError) && !(error instanceof ExpenseInputError)) throw error;",
        " && !(error instanceof LifeDigestInputError) && !(error instanceof ExpenseInputError) && !(error instanceof NotesInputError)) throw error;"],
      ["  const heartRateTools = heartRateStore ? createHeartRateTools({ store: heartRateStore }) : null;\n",
        "  const heartRateTools = heartRateStore ? createHeartRateTools({ store: heartRateStore }) : null;\n  // N2: read-only notes tools over the local Feishu notes mirror named in notes.json.\n  const notesConfig = loadNotesConfig(stateDir);\n  const notesTools = notesConfig ? createNotesTools({ notesDir: notesConfig.notes_dir, now }) : null;\n"],
      ["  if (heartRateTools) { Object.assign(handlers,heartRateTools.handlers); tools.push(...heartRateTools.tools); }",
        "  if (heartRateTools) { Object.assign(handlers,heartRateTools.handlers); tools.push(...heartRateTools.tools); }\n  if (notesTools) { Object.assign(handlers,notesTools.handlers); tools.push(...notesTools.tools); }"],
      ["  if (heartRateTools) { Object.assign(chatgptHandlers,heartRateTools.handlers); chatgptTools.push(...heartRateTools.tools); }",
        "  if (heartRateTools) { Object.assign(chatgptHandlers,heartRateTools.handlers); chatgptTools.push(...heartRateTools.tools); }\n  if (notesTools) { Object.assign(chatgptHandlers,notesTools.handlers); chatgptTools.push(...notesTools.tools); }"],
      ["  if (heartRateTools) { Object.assign(geminiHandlers,heartRateTools.handlers); geminiTools.push(...heartRateTools.tools); }",
        "  if (heartRateTools) { Object.assign(geminiHandlers,heartRateTools.handlers); geminiTools.push(...heartRateTools.tools); }\n  if (notesTools) { Object.assign(geminiHandlers,notesTools.handlers); geminiTools.push(...notesTools.tools); }"],
      ["  if (heartRateTools) { Object.assign(antigravityHandlers,heartRateTools.handlers); antigravityTools.push(...heartRateTools.tools); }",
        "  if (heartRateTools) { Object.assign(antigravityHandlers,heartRateTools.handlers); antigravityTools.push(...heartRateTools.tools); }\n  if (notesTools) { Object.assign(antigravityHandlers,notesTools.handlers); antigravityTools.push(...notesTools.tools); }"],
      ["  loadLifeDigestConfig(stateDir);\n  loadExpenseConfig(stateDir);",
        "  loadLifeDigestConfig(stateDir);\n  loadExpenseConfig(stateDir);\n  loadNotesConfig(stateDir);"],
      ["|life_digest_[a-z_]+|expense_[a-z_]+)(?::|$)/",
        "|life_digest_[a-z_]+|expense_[a-z_]+|notes_[a-z_]+)(?::|$)/"]
    ],
    "oauth": [], "mcp": [], "writeback": [], "diagnostics": []
  }
};

// A1 app frontend
const APP_PATCHES = {
  mainline: { server: [
    ["import { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, sesameEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\n","import { fileURLToPath, pathToFileURL } from 'node:url';\nimport { OAuthServer, chatgptEnabledFromEnv, geminiEnabledFromEnv, antigravityEnabledFromEnv, sesameEnabledFromEnv, appEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';\nimport { readFileSync } from 'node:fs';\n"], // A1 app frontend
    ["const CHATGPT_CORS_HEADERS = ['accept', 'authorization', 'content-type', 'mcp-session-id', 'mcp-protocol-version'];\n\n","const CHATGPT_CORS_HEADERS = ['accept', 'authorization', 'content-type', 'mcp-session-id', 'mcp-protocol-version'];\nconst APP_TOOL_NAMES = Object.freeze([\n  'notes_recent', 'notes_search', 'notes_read', 'life_digest', 'study_today',\n  'study_source', 'study_progress', 'heart_rate', 'food_day', 'expense_day',\n]);\n\n"], // A1 app frontend
    ["  sesameEnabled = sesameEnabledFromEnv(),\n  log = () => {},\n","  sesameEnabled = sesameEnabledFromEnv(),\n  appEnabled = appEnabledFromEnv(),\n  log = () => {},\n"], // A1 app frontend
    ["  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write') || studyTools);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n","  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write') || studyTools);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n"], // A1 app frontend
    ["  }\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n","  }\n  // A1 app frontend: a separate read-only surface; never inherit the chat or write handlers.\n  const appTools = tools.filter(tool => APP_TOOL_NAMES.includes(tool.name))\n    .map(tool => ({ ...tool, requiredScope: 'i.read' }));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, handlers[tool.name]]));\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n"], // A1 app frontend
    ["      frontendTools = sesameTools;\n    } else {\n","      frontendTools = sesameTools;\n    } else if (auth.frontend === 'here_i_am_app') {\n      frontendHandlers = appHandlers;\n      frontendTools = appTools;\n    } else {\n"], // A1 app frontend
    ["  const sesameEnabled = sesameEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n","  const sesameEnabled = sesameEnabledFromEnv();\n  const appEnabled = appEnabledFromEnv();\n  if (!publicUrl.startsWith('https://')) {\n"], // A1 app frontend
    ["    sesameEnabled,\n    getReadModel,\n","    sesameEnabled,\n    appEnabled,\n    getReadModel,\n"], // A1 app frontend
  ], oauth: [
    ["\nexport const FRONTEND_CALLBACKS = Object.freeze({\n", "\nexport const APP_CALLBACKS = Object.freeze([\n  'http://127.0.0.1:47859/hereiam/i-mcp/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n"], // A1 app frontend
    ["  sesame: SESAME_CALLBACKS,\n});\n", "  sesame: SESAME_CALLBACKS,\n  here_i_am_app: APP_CALLBACKS,\n});\n"], // A1 app frontend
    ["\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n", "\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n"], // A1 app frontend
    ["    && (frontend !== 'antigravity' || antigravityEnabled === true)\n    && (frontend !== 'sesame' || sesameEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  const uris = client?.redirect_uris;\n", "    && (frontend !== 'antigravity' || antigravityEnabled === true)\n    && (frontend !== 'sesame' || sesameEnabled === true)\n    && (frontend !== 'here_i_am_app' || appEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled) {\n  const uris = client?.redirect_uris;\n"], // A1 app frontend
    ["  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n", "  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n"], // A1 app frontend
    ["\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n", "\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n"], // A1 app frontend
    ["  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) ? frontend : null;\n}\n", "  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled) ? frontend : null;\n}\n"], // A1 app frontend
    ["\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n", "\nexport function appEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_APP_ENABLED;\n  if (value === undefined || value === '1') return true;\n  if (value === '0') return false;\n  throw new Error('invalid_app_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv(), appEnabled = appEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n"], // A1 app frontend
    ["  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled);\n}\n", "  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled);\n}\n"], // A1 app frontend
    ["export class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n", "export class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv(), appEnabled = appEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n"], // A1 app frontend
    ["    if (typeof sesameEnabled !== 'boolean') throw new Error('invalid_sesame_mode');\n    this.chatgptEnabled = chatgptEnabled;\n", "    if (typeof sesameEnabled !== 'boolean') throw new Error('invalid_sesame_mode');\n    if (typeof appEnabled !== 'boolean') throw new Error('invalid_app_mode');\n    this.chatgptEnabled = chatgptEnabled;\n"], // A1 app frontend
    ["    this.sesameEnabled = sesameEnabled;\n    this.store = new OAuthStateStore(stateDir);\n", "    this.sesameEnabled = sesameEnabled;\n    this.appEnabled = appEnabled;\n    this.store = new OAuthStateStore(stateDir);\n"], // A1 app frontend
    ["    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n", "    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n"], // A1 app frontend
    ["      token_endpoint_auth_method: 'none',\n      scope: this.grantedScope,\n    };\n", "      token_endpoint_auth_method: 'none',\n      scope: exactFrontend === 'here_i_am_app' ? SCOPE : this.grantedScope,\n    };\n"], // A1 app frontend
    ["    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri \u4e0e\u6ce8\u518c\u65f6\u4e0d\u4e00\u81f4' };\n", "    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri \u4e0e\u6ce8\u518c\u65f6\u4e0d\u4e00\u81f4' };\n"], // A1 app frontend
    ["        scope: get('scope'),\n        granted_scope: this.grantedScope,\n        resource,\n", "        scope: get('scope'),\n        granted_scope: frontendForRedirectUri(redirectUri) === 'here_i_am_app' ? SCOPE : this.grantedScope,\n        resource,\n"], // A1 app frontend
    ["      resource: this.resource,\n      scope: this.grantedScope,\n      expires_at: this.now() + this.options.authCodeTtlMs,\n", "      resource: this.resource,\n      scope: frontendForRedirectUri(params.redirect_uri) === 'here_i_am_app' ? SCOPE : this.grantedScope,\n      expires_at: this.now() + this.options.authCodeTtlMs,\n"], // A1 app frontend
    ["        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n", "        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n"], // A1 app frontend
    ["    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n", "    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n"], // A1 app frontend
    ["      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n", "      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n"], // A1 app frontend
    ["    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n", "    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n"], // A1 app frontend
    ["  #issueTokens(clientId, familyId, scope, frontend) {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n", "  #issueTokens(clientId, familyId, scope, frontend) {\n    scope = frontend === 'here_i_am_app' ? SCOPE : this.#limitScope(scope);\n    const now = this.now();\n"], // A1 app frontend
    ["    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n", "    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n"], // A1 app frontend
    ["    // \u670d\u52a1\u5173\u95ed\u5199\u56de\u540e\uff0c\u65e7\u7684\u5199\u4ee4\u724c\u4e5f\u53ea\u6309\u5f53\u524d\u652f\u6301\u7684 scope \u751f\u6548\u3002\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n", "    // \u670d\u52a1\u5173\u95ed\u5199\u56de\u540e\uff0c\u65e7\u7684\u5199\u4ee4\u724c\u4e5f\u53ea\u6309\u5f53\u524d\u652f\u6301\u7684 scope \u751f\u6548\u3002\n    const scopes = frontend === 'here_i_am_app' ? [SCOPE] : String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n"], // A1 app frontend
  ], mcp: [], writeback: [], diagnostics: [
    ["  if (frontend === 'sesame') return 'sesame';\n  try {\n", "  if (frontend === 'sesame') return 'sesame';\n  if (frontend === 'here_i_am_app') return 'here_i_am_app';\n  try {\n"], // A1 app frontend
    ["      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n", "      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'here_i_am_app', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n"], // A1 app frontend
  ] },
  legacy: { server: [
    ["sesameEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';", "sesameEnabledFromEnv, appEnabledFromEnv, revokeAll, setPassphrase } from './oauth.mjs';"], // A1 app frontend
    ["const CHATGPT_CORS_HEADERS = ['accept', 'authorization', 'content-type', 'mcp-session-id', 'mcp-protocol-version'];\n", "const CHATGPT_CORS_HEADERS = ['accept', 'authorization', 'content-type', 'mcp-session-id', 'mcp-protocol-version'];\nconst APP_TOOL_NAMES = Object.freeze([\n  'notes_recent', 'notes_search', 'notes_read', 'life_digest', 'study_today',\n  'study_source', 'study_progress', 'heart_rate', 'food_day', 'expense_day',\n]);\n"], // A1 app frontend
    ["  sesameEnabled = sesameEnabledFromEnv(),\n", "  sesameEnabled = sesameEnabledFromEnv(),\n  appEnabled = appEnabledFromEnv(),\n"], // A1 app frontend
    ["chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled });", "chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled });"], // A1 app frontend
    ["  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n", "  // A1 app frontend: expose only the ten approved read handlers, including life_digest without life_todo.\n  const appTools = tools.filter(tool => APP_TOOL_NAMES.includes(tool.name))\n    .map(tool => ({ ...tool, requiredScope: 'i.read' }));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, handlers[tool.name]]));\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);\n"], // A1 app frontend
    ["      frontendTools = sesameTools;\n    } else {", "      frontendTools = sesameTools;\n    } else if (auth.frontend === 'here_i_am_app') {\n      frontendHandlers = appHandlers;\n      frontendTools = appTools;\n    } else {"], // A1 app frontend
    ["  const sesameEnabled = sesameEnabledFromEnv();\n", "  const sesameEnabled = sesameEnabledFromEnv();\n  const appEnabled = appEnabledFromEnv();\n"], // A1 app frontend
    ["    sesameEnabled,\n    coreUrl,\n    getReadModel,", "    sesameEnabled,\n    appEnabled,\n    coreUrl,\n    getReadModel,"], // A1 app frontend
  ], oauth: [
    ["\nexport const FRONTEND_CALLBACKS = Object.freeze({\n", "\nexport const APP_CALLBACKS = Object.freeze([\n  'http://127.0.0.1:47859/hereiam/i-mcp/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n"], // A1 app frontend
    ["  sesame: SESAME_CALLBACKS,\n});\n", "  sesame: SESAME_CALLBACKS,\n  here_i_am_app: APP_CALLBACKS,\n});\n"], // A1 app frontend
    ["\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n", "\nfunction isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled) {\n  return (Object.hasOwn(FRONTEND_CALLBACKS, frontend) || Object.hasOwn(FRONTEND_CALLBACK_PATTERNS, frontend))\n"], // A1 app frontend
    ["    && (frontend !== 'antigravity' || antigravityEnabled === true)\n    && (frontend !== 'sesame' || sesameEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  const uris = client?.redirect_uris;\n", "    && (frontend !== 'antigravity' || antigravityEnabled === true)\n    && (frontend !== 'sesame' || sesameEnabled === true)\n    && (frontend !== 'here_i_am_app' || appEnabled === true);\n}\n\nfunction frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled) {\n  const uris = client?.redirect_uris;\n"], // A1 app frontend
    ["  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n", "  const frontend = frontendForRedirectUri(uris[0]);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled)\n    && uris.every((uri) => frontendForRedirectUri(uri) === frontend) ? frontend : null;\n"], // A1 app frontend
    ["\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n", "\nfunction frontendForRecord(record, client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled) {\n  // Only an absent field is legacy; null, empty and unknown values fail closed.\n"], // A1 app frontend
    ["  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled) ? frontend : null;\n}\n", "  const frontend = Object.hasOwn(record, 'frontend')\n    ? record.frontend : frontendForRegisteredClient(client, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled);\n  return isEnabledFrontend(frontend, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled) ? frontend : null;\n}\n"], // A1 app frontend
    ["\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n", "\nexport function appEnabledFromEnv(env = process.env) {\n  const value = env.I_REMOTE_MCP_APP_ENABLED;\n  if (value === undefined || value === '1') return true;\n  if (value === '0') return false;\n  throw new Error('invalid_app_mode');\n}\n\nexport function isAllowedRedirectUri(value, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv(), appEnabled = appEnabledFromEnv()) {\n  if (typeof value !== 'string' || value.length > 2048) return false;\n"], // A1 app frontend
    ["  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled);\n}\n", "  if (typeof value !== 'string' || value.length > 2048) return false;\n  return isEnabledFrontend(frontendForRedirectUri(value), chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled);\n}\n"], // A1 app frontend
    ["export class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n", "export class OAuthServer {\n  constructor({ stateDir, publicUrl, now = () => Date.now(), options = {}, writeEnabled = false, chatgptEnabled = chatgptEnabledFromEnv(), geminiEnabled = geminiEnabledFromEnv(), antigravityEnabled = antigravityEnabledFromEnv(), sesameEnabled = sesameEnabledFromEnv(), appEnabled = appEnabledFromEnv() }) {\n    if (typeof chatgptEnabled !== 'boolean') throw new Error('invalid_chatgpt_mode');\n"], // A1 app frontend
    ["    if (typeof sesameEnabled !== 'boolean') throw new Error('invalid_sesame_mode');\n    this.chatgptEnabled = chatgptEnabled;\n", "    if (typeof sesameEnabled !== 'boolean') throw new Error('invalid_sesame_mode');\n    if (typeof appEnabled !== 'boolean') throw new Error('invalid_app_mode');\n    this.chatgptEnabled = chatgptEnabled;\n"], // A1 app frontend
    ["    this.sesameEnabled = sesameEnabled;\n    this.store = new OAuthStateStore(stateDir);\n", "    this.sesameEnabled = sesameEnabled;\n    this.appEnabled = appEnabled;\n    this.store = new OAuthStateStore(stateDir);\n"], // A1 app frontend
    ["    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n", "    if (Object.hasOwn(FRONTEND_CALLBACKS, exactFrontend) && frontends.every(frontend => frontend === exactFrontend)) {\n      if (redirectUris.length > MAX_REDIRECT_URIS || !isEnabledFrontend(exactFrontend, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled)) {\n        return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be an allowed callback');\n"], // A1 app frontend
    ["      token_endpoint_auth_method: 'none',\n      scope: this.grantedScope,\n    };\n", "      token_endpoint_auth_method: 'none',\n      scope: exactFrontend === 'here_i_am_app' ? SCOPE : this.grantedScope,\n    };\n"], // A1 app frontend
    ["    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri \u4e0e\u6ce8\u518c\u65f6\u4e0d\u4e00\u81f4' };\n", "    const redirectUri = get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);\n    if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled)) {\n      return { ok: false, status: 400, error: 'redirect_uri \u4e0e\u6ce8\u518c\u65f6\u4e0d\u4e00\u81f4' };\n"], // A1 app frontend
    ["        scope: get('scope'),\n        granted_scope: this.grantedScope,\n        resource,\n", "        scope: get('scope'),\n        granted_scope: frontendForRedirectUri(redirectUri) === 'here_i_am_app' ? SCOPE : this.grantedScope,\n        resource,\n"], // A1 app frontend
    ["      resource: this.resource,\n      scope: this.grantedScope,\n      expires_at: this.now() + this.options.authCodeTtlMs,\n", "      resource: this.resource,\n      scope: frontendForRedirectUri(params.redirect_uri) === 'here_i_am_app' ? SCOPE : this.grantedScope,\n      expires_at: this.now() + this.options.authCodeTtlMs,\n"], // A1 app frontend
    ["        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n", "        const client = this.store.state.clients[clientId];\n        if (frontendForRegisteredClient(client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled) === 'gemini_web') {\n          form = { ...form, client_id: clientId };\n"], // A1 app frontend
    ["    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n", "    const frontend = frontendForRedirectUri(record.redirect_uri);\n    if (!isAllowedRedirectUri(record.redirect_uri, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled)\n      || !client.redirect_uris.includes(record.redirect_uri)\n"], // A1 app frontend
    ["      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n", "      || !client.redirect_uris.includes(record.redirect_uri)\n      || frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled) !== frontend) {\n      return oauthError(400, 'invalid_grant', 'invalid frontend');\n"], // A1 app frontend
    ["    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n", "    }\n    const frontend = frontendForRecord(record, client, this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled);\n    if (!frontend) return oauthError(400, 'invalid_grant', 'invalid frontend');\n"], // A1 app frontend
    ["  #issueTokens(clientId, familyId, scope, frontend) {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n", "  #issueTokens(clientId, familyId, scope, frontend) {\n    scope = frontend === 'here_i_am_app' ? SCOPE : this.#limitScope(scope);\n    const now = this.now();\n"], // A1 app frontend
    ["    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n", "    if (record.resource !== this.resource) return { ok: false, error: 'invalid_token' };\n    const frontend = frontendForRecord(record, this.store.state.clients[record.client_id], this.chatgptEnabled, this.geminiEnabled, this.antigravityEnabled, this.sesameEnabled, this.appEnabled);\n    if (!frontend) return { ok: false, error: 'invalid_token' };\n"], // A1 app frontend
    ["    // \u670d\u52a1\u5173\u95ed\u5199\u56de\u540e\uff0c\u65e7\u7684\u5199\u4ee4\u724c\u4e5f\u53ea\u6309\u5f53\u524d\u652f\u6301\u7684 scope \u751f\u6548\u3002\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n", "    // \u670d\u52a1\u5173\u95ed\u5199\u56de\u540e\uff0c\u65e7\u7684\u5199\u4ee4\u724c\u4e5f\u53ea\u6309\u5f53\u524d\u652f\u6301\u7684 scope \u751f\u6548\u3002\n    const scopes = frontend === 'here_i_am_app' ? [SCOPE] : String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n"], // A1 app frontend
  ], mcp: [], writeback: [], diagnostics: [
    ["  if (frontend === 'sesame') return 'sesame';\n  try {\n", "  if (frontend === 'sesame') return 'sesame';\n  if (frontend === 'here_i_am_app') return 'here_i_am_app';\n  try {\n"], // A1 app frontend
    ["      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n", "      const classes = callbacks.map(callbackClass);\n      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'here_i_am_app', 'google_relay_other', 'other', 'absent']\n        .find(value => classes.includes(value)) ?? 'absent';\n"], // A1 app frontend
  ] },
};

// W1 (12-12): Watch-out M1 — notes_append (Feishu diary), watchout_today/watchout_item/watchout_lesson + i_context/i_chat_turn
// hot-injection, food/expense *_latest undo/edit, full toolset for Sesame, and controlled domain i.write for here_i_am_app.
const NOTES_DIARY_SOURCE = readFileSync(join(REPO_ROOT,'tools','i_remote_mcp','notes_diary_tools.mjs'),'utf8').replaceAll('\r\n','\n');
assert.ok(!/\$[$&`'<0-9]/.test(NOTES_DIARY_SOURCE),'notes_diary_tools.mjs must not contain String.replace patterns');
const WATCHOUT_SOURCE = readFileSync(join(REPO_ROOT,'tools','i_remote_mcp','watchout_tools.mjs'),'utf8').replaceAll('\r\n','\n');
assert.ok(!/\$[$&`'<0-9]/.test(WATCHOUT_SOURCE),'watchout_tools.mjs must not contain String.replace patterns');
const WATCHOUT_M1_OAUTH_HUNKS = [
  ["      token_endpoint_auth_method: 'none',\n      scope: exactFrontend === 'here_i_am_app' ? SCOPE : this.grantedScope,\n    };\n",
    "      token_endpoint_auth_method: 'none',\n      scope: this.grantedScope,\n    };\n"],
  ["        scope: get('scope'),\n        granted_scope: frontendForRedirectUri(redirectUri) === 'here_i_am_app' ? SCOPE : this.grantedScope,\n        resource,\n",
    "        scope: get('scope'),\n        granted_scope: this.grantedScope,\n        resource,\n"],
  ["      resource: this.resource,\n      scope: frontendForRedirectUri(params.redirect_uri) === 'here_i_am_app' ? SCOPE : this.grantedScope,\n      expires_at: this.now() + this.options.authCodeTtlMs,\n",
    "      resource: this.resource,\n      scope: this.grantedScope,\n      expires_at: this.now() + this.options.authCodeTtlMs,\n"],
  ["  #issueTokens(clientId, familyId, scope, frontend) {\n    scope = frontend === 'here_i_am_app' ? SCOPE : this.#limitScope(scope);\n    const now = this.now();\n",
    "  #issueTokens(clientId, familyId, scope, frontend) {\n    scope = this.#limitScope(scope);\n    const now = this.now();\n"],
  ["    // \u670d\u52a1\u5173\u95ed\u5199\u56de\u540e\uff0c\u65e7\u7684\u5199\u4ee4\u724c\u4e5f\u53ea\u6309\u5f53\u524d\u652f\u6301\u7684 scope \u751f\u6548\u3002\n    const scopes = frontend === 'here_i_am_app' ? [SCOPE] : String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n",
    "    // \u670d\u52a1\u5173\u95ed\u5199\u56de\u540e\uff0c\u65e7\u7684\u5199\u4ee4\u724c\u4e5f\u53ea\u6309\u5f53\u524d\u652f\u6301\u7684 scope \u751f\u6548\u3002\n    const scopes = String(record.scope ?? SCOPE).split(' ').filter((s) => this.supportedScopes.includes(s));\n    return {\n"],
];
const WATCHOUT_M1_PATCHES = {
  mainline: {
    server: [
      ["import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, createHeartRateDomainTools, createLifeDigestDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';",
        "import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, createHeartRateDomainTools, createLifeDigestDomainTools, createNotesDiaryDomainTools, createWatchoutDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';"],
      ["const APP_TOOL_NAMES = Object.freeze([\n  'notes_recent', 'notes_search', 'notes_read', 'life_digest', 'study_today',\n  'study_source', 'study_progress', 'heart_rate', 'food_day', 'expense_day',\n]);",
        "const APP_TOOL_NAMES = Object.freeze([\n  'notes_recent', 'notes_search', 'notes_read', 'notes_append',\n  'life_digest', 'life_todo', 'life_profile',\n  'study_today', 'study_source', 'study_progress',\n  'heart_rate', 'food_day', 'food_log', 'expense_day', 'expense_log',\n  'watchout_today', 'watchout_item', 'watchout_lesson', 'watchout_plan',\n  'weight_trend', 'weight_log',\n]);"],
      ["  const studyTools = createStudyDomainTools({ stateDir, now });\n  const heartRate = createHeartRateDomainTools({ stateDir, now });\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write') || studyTools);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers,...studyTools?.claude_web.handlers,...heartRate?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[]),...(studyTools?.claude_web.tools??[]),...(heartRate?.tools??[])];\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.\n  const chatgptDomainTools = (domainTools?.tools ?? []).filter(tool => ['week_get', 'day_get', 'food_log', 'food_day'].includes(tool.name));\n  const chatgptHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: chatgptWriteback,\n    frontend: 'chatgpt_web' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...studyTools?.chatgpt_web.handlers,\n    ...heartRate?.handlers };\n  if (writeEnabled && !chatgptWriteback) {\n    chatgptHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:chatgpt_web'); };\n  }\n  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools, ...(studyTools?.chatgpt_web.tools ?? []), ...(heartRate?.tools ?? [])];\n  const geminiHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: geminiWriteback,\n    frontend: 'gemini_web' }),\n    // G1 (11-05): Gemini now calls tools, so it gets the ChatGPT set.\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...studyTools?.gemini_web.handlers,\n    ...heartRate?.handlers };\n  if (writeEnabled && !geminiWriteback) {\n    geminiHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:gemini_web'); };\n  }\n  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...chatgptDomainTools, ...(studyTools?.gemini_web.tools ?? []), ...(heartRate?.tools ?? [])];\n  const antigravityHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: antigravityWriteback,\n    frontend: 'antigravity' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...heartRate?.handlers };\n  if (writeEnabled && !antigravityWriteback) {\n    antigravityHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:antigravity'); };\n  }\n  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools, ...(heartRate?.tools ?? [])];\n  const sesameDomainTools = (domainTools?.tools ?? []).filter(tool => ['week_get', 'day_get'].includes(tool.name));\n  const sesameHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: sesameWriteback,\n    frontend: 'sesame' }),\n    ...Object.fromEntries(sesameDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...heartRate?.handlers };\n  if (writeEnabled && !sesameWriteback) {\n    sesameHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:sesame'); };\n  }\n  const sesameTools = [...listTools({ writeEnabled, frontend: 'sesame' }),\n    ...sesameDomainTools.map(tool => ({ ...tool, requiredScope: 'i.read' })), ...(heartRate?.tools ?? [])];\n  // M1: life_digest / life_todo for every frontend; i_chat_turn start also returns a short life snapshot.\n  const lifeDigest = createLifeDigestDomainTools({ stateDir, now });\n  if (lifeDigest) {\n    for (const [frontendHandlers, frontendTools] of [[handlers, tools], [chatgptHandlers, chatgptTools], [geminiHandlers, geminiTools],\n      [antigravityHandlers, antigravityTools], [sesameHandlers, sesameTools]]) lifeDigest.attach(frontendHandlers, frontendTools, { writeback, getReadModel });\n  }\n  // A1 app frontend: a separate read-only surface; never inherit the chat or write handlers.\n  const appTools = tools.filter(tool => APP_TOOL_NAMES.includes(tool.name))\n    .map(tool => ({ ...tool, requiredScope: 'i.read' }));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, handlers[tool.name]]));",
        "  const studyTools = createStudyDomainTools({ stateDir, now });\n  const heartRate = createHeartRateDomainTools({ stateDir, now });\n  const lifeDigest = createLifeDigestDomainTools({ stateDir, now });\n  const notesDiary = createNotesDiaryDomainTools({ stateDir, now });\n  const watchout = createWatchoutDomainTools({ stateDir, now });\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write') || studyTools || lifeDigest || notesDiary || watchout);\n  const oauth = new OAuthServer({ stateDir, publicUrl, now, options: oauthOptions, writeEnabled, chatgptEnabled, geminiEnabled, antigravityEnabled, sesameEnabled, appEnabled });\n  if(domainTools&&(domainTools.tools.some(tool=>!WEB_DOMAIN_TOOLS.includes(tool.name))||Object.keys(domainTools.handlers).some(name=>!domainTools.tools.some(tool=>tool.name===name))))throw new Error('planner_tools_forbidden_on_web');\n  const handlers = {...createToolHandlers({ getReadModel, identityLoader, now, timeZone, writeback, coreRemember }),...domainTools?.handlers,...studyTools?.claude_web.handlers,...heartRate?.handlers,...notesDiary?.handlers};\n  const tools = [...listTools({ writeEnabled:Boolean(writeback),coreRemember:Boolean(coreRemember) }),...(domainTools?.tools??[]),...(studyTools?.claude_web.tools??[]),...(heartRate?.tools??[]),...(notesDiary?.tools??[])];\n  // These handlers are selected only from the verified OAuth token, never MCP arguments.\n  const chatgptDomainTools = (domainTools?.tools ?? []).filter(tool => ['week_get', 'day_get', 'food_log', 'food_day'].includes(tool.name));\n  const chatgptHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: chatgptWriteback,\n    frontend: 'chatgpt_web' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...studyTools?.chatgpt_web.handlers,\n    ...heartRate?.handlers,\n    ...notesDiary?.handlers };\n  if (writeEnabled && !chatgptWriteback) {\n    chatgptHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:chatgpt_web'); };\n  }\n  const chatgptTools = [...listTools({ writeEnabled, frontend: 'chatgpt_web' }),\n    ...chatgptDomainTools, ...(studyTools?.chatgpt_web.tools ?? []), ...(heartRate?.tools ?? []), ...(notesDiary?.tools ?? [])];\n  const geminiHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: geminiWriteback,\n    frontend: 'gemini_web' }),\n    // G1 (11-05): Gemini now calls tools, so it gets the ChatGPT set.\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...studyTools?.gemini_web.handlers,\n    ...heartRate?.handlers,\n    ...notesDiary?.handlers };\n  if (writeEnabled && !geminiWriteback) {\n    geminiHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:gemini_web'); };\n  }\n  const geminiTools = [...listTools({ writeEnabled, frontend: 'gemini_web' }),\n    ...chatgptDomainTools, ...(studyTools?.gemini_web.tools ?? []), ...(heartRate?.tools ?? []), ...(notesDiary?.tools ?? [])];\n  const antigravityHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: antigravityWriteback,\n    frontend: 'antigravity' }),\n    ...Object.fromEntries(chatgptDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...heartRate?.handlers,\n    ...notesDiary?.handlers };\n  if (writeEnabled && !antigravityWriteback) {\n    antigravityHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:antigravity'); };\n  }\n  const antigravityTools = [...listTools({ writeEnabled, frontend: 'antigravity' }),\n    ...chatgptDomainTools, ...(heartRate?.tools ?? []), ...(notesDiary?.tools ?? [])];\n  const sesameDomainTools = chatgptDomainTools;\n  const sesameHandlers = { ...createToolHandlers({ getReadModel, identityLoader, now, timeZone,\n    writeback: sesameWriteback,\n    frontend: 'sesame' }),\n    ...Object.fromEntries(sesameDomainTools.map(tool => [tool.name, domainTools.handlers[tool.name]])),\n    ...studyTools?.sesame.handlers,\n    ...heartRate?.handlers,\n    ...notesDiary?.handlers };\n  if (writeEnabled && !sesameWriteback) {\n    sesameHandlers.i_chat_turn = async () => { throw new WritebackInputError('frontend_not_paired:sesame'); };\n  }\n  const sesameTools = [...listTools({ writeEnabled, frontend: 'sesame' }),\n    ...sesameDomainTools, ...(studyTools?.sesame.tools ?? []), ...(heartRate?.tools ?? []), ...(notesDiary?.tools ?? [])];\n  // M1: life_digest / life_todo for every frontend; i_chat_turn start also returns a short life snapshot.\n  if (lifeDigest) {\n    for (const [frontendHandlers, frontendTools] of [[handlers, tools], [chatgptHandlers, chatgptTools], [geminiHandlers, geminiTools],\n      [antigravityHandlers, antigravityTools], [sesameHandlers, sesameTools]]) lifeDigest.attach(frontendHandlers, frontendTools, { writeback, getReadModel });\n  }\n  if (watchout) {\n    for (const [frontendHandlers, frontendTools, frontend] of [[handlers, tools, 'claude_web'], [chatgptHandlers, chatgptTools, 'chatgpt_web'],\n      [geminiHandlers, geminiTools, 'gemini_web'], [antigravityHandlers, antigravityTools, 'antigravity'], [sesameHandlers, sesameTools, 'sesame']]) {\n      watchout.attach(frontendHandlers, frontendTools, { frontend });\n    }\n  }\n  // A1 + W1 app frontend: separate domain surface (approved read and domain write tools; never i_chat_turn or i_remember).\n  const appWatchout = watchout?.forFrontend('here_i_am_app') ?? null;\n  const appSourceTools = appWatchout ? [...tools.filter(tool => !tool.name.startsWith('watchout_') && !tool.name.startsWith('weight_')), ...appWatchout.tools] : tools;\n  const appSourceHandlers = appWatchout ? { ...handlers, ...appWatchout.handlers } : handlers;\n  const appTools = appSourceTools.filter(tool => APP_TOOL_NAMES.includes(tool.name));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, appSourceHandlers[tool.name]]));"],
    ],
    oauth: WATCHOUT_M1_OAUTH_HUNKS,
    mcp: [], writeback: [], diagnostics: [],
  },
  legacy: {
    server: [
      ["const HERE = dirname(fileURLToPath(import.meta.url));",
        NOTES_DIARY_SOURCE.trimEnd()+"\n\n"+WATCHOUT_SOURCE.trimEnd()+"\n\n"+"const HERE = dirname(fileURLToPath(import.meta.url));"],
      ["export const STUDY_FRONTENDS = Object.freeze({claude_web:'claude', chatgpt_web:'chatgpt', gemini_web:'gemini'});",
        "export const STUDY_FRONTENDS = Object.freeze({claude_web:'claude', chatgpt_web:'chatgpt', gemini_web:'gemini', sesame:'sesame'});"],
      ["(?:claude|chatgpt|gemini)\\.md$",
        "(?:claude|chatgpt|gemini|sesame)\\.md$"],
      ["  {name:'food_log',requiredScope:'i.write',description:foodInstructions+' action 为 add/update/void。新意图用新 UUID op_id，重试保留原参数。update/void 必须提供 base_revision；void 仅撤销该条。',inputSchema:{type:'object',properties:{\n    action:{type:'string',enum:['add','update','void']},op_id:idSchema,id:idSchema,base_revision:{type:'integer',minimum:1},entry:foodEntrySchema},required:['action','op_id','id'],additionalProperties:false},",
        "  {name:'food_log',requiredScope:'i.write',description:foodInstructions+' action 为 add/update/void/update_latest/void_latest。新意图用新 UUID op_id，重试保留原参数。update/void 必须提供 id 与 base_revision；用户随口说“刚才那条记错了，删掉/改一下”时可用 void_latest 或 update_latest 自动定位当日最新一条（无需传 id 与 base_revision）；void 仅撤销该条。',inputSchema:{type:'object',properties:{\n    action:{type:'string',enum:['add','update','void','update_latest','void_latest']},op_id:idSchema,id:idSchema,base_revision:{type:'integer',minimum:1},date:{type:'string',format:'date',description:'YYYY-MM-DD，仅 update_latest / void_latest 可选（默认按 04:00 日界算今天）。'},entry:foodEntrySchema},required:['action','op_id'],additionalProperties:false},"],
      ["    async food_log(args={}) {\n      if(object(args)&&Object.keys(args).some(key=>!Object.hasOwn(FOOD_TOOLS[0].inputSchema.properties,key)))fail('food_field_not_allowed');\n      checkArgs(args,Object.keys(FOOD_TOOLS[0].inputSchema.properties),['action','op_id','id']);\n      if(!['add','update','void'].includes(args.action))fail('invalid_action');\n      if(!foodUuid(args.op_id)||!foodUuid(args.id)||args.op_id===args.id)fail('invalid_id');\n      const kind=args.action==='add'?'create':'patch';\n      if(!has(kind)||!has('read'))return {error:{code:'scope_forbidden',retryable:false},http_status:403};\n      if(args.action==='add'&&args.base_revision!==undefined||args.action!=='add'&&(!Number.isSafeInteger(args.base_revision)||args.base_revision<1))fail('invalid_base');\n      if(args.action==='void'&&args.entry!==undefined)fail('invalid_request');\n      if(args.action!=='void')checkFoodEntry(args.entry);\n      const data=args.action==='void'?{voided:true}:{...structuredClone(args.entry),note:args.entry.note??'',local_date:localDate(args.entry.eaten_at),totals:foodSum(args.entry.items),user_corrected:false,voided:false};\n      const intent={op_id:args.op_id,id:args.id,base_revision:args.action==='add'?0:args.base_revision,kind,actor:'agent_inferred',...(kind==='create'?{data,provenance:{source:'food_log',source_refs:[],import_batch_id:null}}:{patch:data})};\n      const fingerprint=JSON.stringify(intent);let cached=intents.get(args.op_id);\n      if(cached&&cached.fingerprint!==fingerprint)fail('idempotency_conflict');\n      if(!cached) {\n        if(client.operation) {\n          const prior=await client.operation('food_entries',args.op_id);\n          if(prior.http_status===200)fail('food_retry_state_unavailable');\n          if(prior.http_status!==404)fail(prior.error?.code??'core_unavailable');\n        }\n        const stamp=now();cached={fingerprint,created_at:new Date(stamp).toISOString(),expires_at:new Date(stamp+60*86400000).toISOString()};\n        if(intents.size>=1024)intents.delete(intents.keys().next().value);\n        intents.set(args.op_id,cached);\n      }\n      const result=await client.submit('food_entries',{...intent,created_at:cached.created_at,expires_at:cached.expires_at});\n      if(!['accepted','duplicate'].includes(result.outcome))return result;\n      const record=result.record??(await client.record('food_entries',args.id)).record;",
        "    async food_log(args={}) {\n      if(object(args)&&Object.keys(args).some(key=>!Object.hasOwn(FOOD_TOOLS[0].inputSchema.properties,key)))fail('food_field_not_allowed');\n      checkArgs(args,Object.keys(FOOD_TOOLS[0].inputSchema.properties),['action','op_id']);\n      if(!['add','update','void','update_latest','void_latest'].includes(args.action))fail('invalid_action');\n      const isLatest=args.action==='update_latest'||args.action==='void_latest';\n      const isVoid=args.action==='void'||args.action==='void_latest';\n      if(!foodUuid(args.op_id))fail('invalid_id');\n      if(isLatest) {\n        if(args.id!==undefined||args.base_revision!==undefined)fail('invalid_request');\n        if(args.date!==undefined&&!foodDate(args.date))fail('invalid_food_date');\n      } else {\n        if(!Object.hasOwn(args,'id'))fail('invalid_request');\n        if(!foodUuid(args.id)||args.op_id===args.id)fail('invalid_id');\n        if(args.date!==undefined)fail('invalid_request');\n        if(args.action==='add'&&args.base_revision!==undefined||args.action!=='add'&&(!Number.isSafeInteger(args.base_revision)||args.base_revision<1))fail('invalid_base');\n      }\n      const kind=args.action==='add'?'create':'patch';\n      if(!has(kind)||!has('read'))return {error:{code:'scope_forbidden',retryable:false},http_status:403};\n      if(isVoid&&args.entry!==undefined)fail('invalid_request');\n      if(!isVoid)checkFoodEntry(args.entry);\n      const data=isVoid?{voided:true}:{...structuredClone(args.entry),note:args.entry.note??'',local_date:localDate(args.entry.eaten_at),totals:foodSum(args.entry.items),user_corrected:false,voided:false};\n      const fingerprint=JSON.stringify([args.action,isLatest?(args.date??null):args.id,args.base_revision??0,data]);\n      let cached=intents.get(args.op_id);\n      if(cached&&cached.fingerprint!==fingerprint)fail('idempotency_conflict');\n      if(!cached) {\n        if(client.operation) {\n          const prior=await client.operation('food_entries',args.op_id);\n          if(prior.http_status===200)fail('food_retry_state_unavailable');\n          if(prior.http_status!==404)fail(prior.error?.code??'core_unavailable');\n        }\n        const stamp=now();\n        let targetId=args.id,targetBase=args.action==='add'?0:args.base_revision;\n        if(isLatest) {\n          const current=await day(args.date??localDate(stamp));\n          const latest=current.entries[current.entries.length-1];\n          if(!latest)fail('food_latest_not_found');\n          targetId=latest.id;targetBase=latest.revision;\n        }\n        cached={fingerprint,targetId,targetBase,created_at:new Date(stamp).toISOString(),expires_at:new Date(stamp+60*86400000).toISOString()};\n        if(intents.size>=1024)intents.delete(intents.keys().next().value);\n        intents.set(args.op_id,cached);\n      }\n      const intent={op_id:args.op_id,id:cached.targetId,base_revision:cached.targetBase,kind,actor:'agent_inferred',...(kind==='create'?{data,provenance:{source:'food_log',source_refs:[],import_batch_id:null}}:{patch:data})};\n      const result=await client.submit('food_entries',{...intent,created_at:cached.created_at,expires_at:cached.expires_at});\n      if(!['accepted','duplicate'].includes(result.outcome))return result;\n      const record=result.record??(await client.record('food_entries',cached.targetId)).record;"],
      ["...LIFE_DIGEST_TOOLS.map(item => item.name),...EXPENSE_TOOL_NAMES,...NOTES_TOOLS.map(item => item.name)].includes(name)",
        "...LIFE_DIGEST_TOOLS.map(item => item.name),...EXPENSE_TOOL_NAMES,...NOTES_TOOLS.map(item => item.name),...NOTES_DIARY_TOOL_NAMES,...WATCHOUT_TOOL_NAMES].includes(name)"],
      [" && !(error instanceof LifeDigestInputError) && !(error instanceof ExpenseInputError) && !(error instanceof NotesInputError)) throw error;",
        " && !(error instanceof LifeDigestInputError) && !(error instanceof ExpenseInputError) && !(error instanceof NotesInputError) && !(error instanceof NotesDiaryInputError) && !(error instanceof WatchoutInputError)) throw error;"],
      ["const APP_TOOL_NAMES = Object.freeze([\n  'notes_recent', 'notes_search', 'notes_read', 'life_digest', 'study_today',\n  'study_source', 'study_progress', 'heart_rate', 'food_day', 'expense_day',\n]);\n",
        "const APP_TOOL_NAMES = Object.freeze([\n  'notes_recent', 'notes_search', 'notes_read', 'notes_append',\n  'life_digest', 'life_todo', 'life_profile',\n  'study_today', 'study_source', 'study_progress',\n  'heart_rate', 'food_day', 'food_log', 'expense_day', 'expense_log',\n  'watchout_today', 'watchout_item', 'watchout_lesson', 'watchout_plan',\n  'weight_trend', 'weight_log',\n]);\n"],
      ["  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools || studyTools);",
        "  const notesDiaryConfig = loadNotesDiaryConfig(stateDir);\n  const notesDiaryTools = notesDiaryConfig ? createNotesDiaryTools({ config: notesDiaryConfig, stateDir, now }) : null;\n  const watchout = createWatchoutTools({ stateDir, now });\n  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools || studyTools || expenseTools || notesDiaryTools || watchout || loadLifeDigestConfig(stateDir));"],
      ["  if (notesTools) { Object.assign(handlers,notesTools.handlers); tools.push(...notesTools.tools); }",
        "  if (notesTools) { Object.assign(handlers,notesTools.handlers); tools.push(...notesTools.tools); }\n  if (notesDiaryTools) { Object.assign(handlers,notesDiaryTools.handlers); tools.push(...notesDiaryTools.tools); }"],
      ["  if (notesTools) { Object.assign(chatgptHandlers,notesTools.handlers); chatgptTools.push(...notesTools.tools); }",
        "  if (notesTools) { Object.assign(chatgptHandlers,notesTools.handlers); chatgptTools.push(...notesTools.tools); }\n  if (notesDiaryTools) { Object.assign(chatgptHandlers,notesDiaryTools.handlers); chatgptTools.push(...notesDiaryTools.tools); }"],
      ["  if (notesTools) { Object.assign(geminiHandlers,notesTools.handlers); geminiTools.push(...notesTools.tools); }",
        "  if (notesTools) { Object.assign(geminiHandlers,notesTools.handlers); geminiTools.push(...notesTools.tools); }\n  if (notesDiaryTools) { Object.assign(geminiHandlers,notesDiaryTools.handlers); geminiTools.push(...notesDiaryTools.tools); }"],
      ["  if (notesTools) { Object.assign(antigravityHandlers,notesTools.handlers); antigravityTools.push(...notesTools.tools); }",
        "  if (notesTools) { Object.assign(antigravityHandlers,notesTools.handlers); antigravityTools.push(...notesTools.tools); }\n  if (notesDiaryTools) { Object.assign(antigravityHandlers,notesDiaryTools.handlers); antigravityTools.push(...notesDiaryTools.tools); }"],
      ["  const sesameTools = [...listTools({ writeEnabled: legacyWriteEnabled, frontend: 'sesame' })];\n  if (heartRateTools) { Object.assign(sesameHandlers,heartRateTools.handlers); sesameTools.push(...heartRateTools.tools); }",
        "  const sesameTools = [...listTools({ writeEnabled: legacyWriteEnabled, frontend: 'sesame' })];\n  if (foodTools) { Object.assign(sesameHandlers,foodTools.handlers); sesameTools.push(...foodTools.tools); }\n  if (studyTools) { Object.assign(sesameHandlers,studyTools.sesame.handlers); sesameTools.push(...studyTools.sesame.tools); }\n  if (heartRateTools) { Object.assign(sesameHandlers,heartRateTools.handlers); sesameTools.push(...heartRateTools.tools); }\n  if (expenseTools) { Object.assign(sesameHandlers,expenseTools.sesame.handlers); sesameTools.push(...expenseTools.sesame.tools); }\n  if (notesTools) { Object.assign(sesameHandlers,notesTools.handlers); sesameTools.push(...notesTools.tools); }\n  if (notesDiaryTools) { Object.assign(sesameHandlers,notesDiaryTools.handlers); sesameTools.push(...notesDiaryTools.tools); }"],
      ["  // A1 app frontend: expose only the ten approved read handlers, including life_digest without life_todo.\n  const appTools = tools.filter(tool => APP_TOOL_NAMES.includes(tool.name))\n    .map(tool => ({ ...tool, requiredScope: 'i.read' }));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, handlers[tool.name]]));\n",
        "  if (watchout) {\n    for (const [frontendHandlers, frontendTools, frontend] of [[handlers, tools, 'claude_web'], [chatgptHandlers, chatgptTools, 'chatgpt_web'],\n      [geminiHandlers, geminiTools, 'gemini_web'], [antigravityHandlers, antigravityTools, 'antigravity'], [sesameHandlers, sesameTools, 'sesame']]) {\n      watchout.attach(frontendHandlers, frontendTools, { frontend });\n    }\n  }\n  // A1 + W1 app frontend: expose approved read and domain write tools (never i_chat_turn or i_remember).\n  const appWatchout = watchout?.forFrontend('here_i_am_app') ?? null;\n  const appSourceTools = appWatchout ? [...tools.filter(tool => !tool.name.startsWith('watchout_') && !tool.name.startsWith('weight_')), ...appWatchout.tools] : tools;\n  const appSourceHandlers = { ...handlers, ...(expenseTools ? expenseTools.here_i_am_app.handlers : {}), ...(appWatchout ? appWatchout.handlers : {}) };\n  const appTools = appSourceTools.filter(tool => APP_TOOL_NAMES.includes(tool.name));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, appSourceHandlers[tool.name]]));\n"],
      ["  loadLifeDigestConfig(stateDir);\n  loadExpenseConfig(stateDir);\n  loadNotesConfig(stateDir);",
        "  loadLifeDigestConfig(stateDir);\n  loadExpenseConfig(stateDir);\n  loadNotesConfig(stateDir);\n  loadNotesDiaryConfig(stateDir);\n  loadWatchoutConfig(stateDir);"],
      ["|life_digest_[a-z_]+|expense_[a-z_]+|notes_[a-z_]+)(?::|$)/",
        "|life_digest_[a-z_]+|expense_[a-z_]+|notes_[a-z_]+|watchout_[a-z_]+|weight_[a-z_]+)(?::|$)/"],
    ],
    oauth: WATCHOUT_M1_OAUTH_HUNKS,
    mcp: [], writeback: [], diagnostics: [],
  },
};
// L1 (12-25): language knowledge base — lang_log/lang_review/lang_review_log for Claude/ChatGPT and the app
// domain surface, i_context hot-injection, enabled by <stateDir>/lang.json. Koma exchange lives in tools/lang_bridge.
const LANG_SOURCE = readFileSync(join(REPO_ROOT,'tools','i_remote_mcp','lang_tools.mjs'),'utf8').replaceAll('\r\n','\n');
assert.ok(!/\$[$&`'<0-9]/.test(LANG_SOURCE),'lang_tools.mjs must not contain String.replace patterns');
const LANG_MAIN_IMPORT = ["import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, createHeartRateDomainTools, createLifeDigestDomainTools, createNotesDiaryDomainTools, createWatchoutDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';",
  "import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, createHeartRateDomainTools, createLifeDigestDomainTools, createNotesDiaryDomainTools, createWatchoutDomainTools, createLangDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';"];
const LANG_APP_NAMES = ["  'weight_trend', 'weight_log',\n]);",
  "  'weight_trend', 'weight_log',\n  'lang_review', 'lang_log', 'lang_review_log',\n]);"];
const LANG_MAIN_CREATE = ["  const watchout = createWatchoutDomainTools({ stateDir, now });\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write') || studyTools || lifeDigest || notesDiary || watchout);",
  "  const watchout = createWatchoutDomainTools({ stateDir, now });\n  const lang = createLangDomainTools({ stateDir, now });\n  const writeEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback || coreRemember || domainTools?.tools.some(tool => tool.requiredScope === 'i.write') || studyTools || lifeDigest || notesDiary || watchout || lang);"];
const LANG_MAIN_ATTACH_BEFORE = "  if (watchout) {\n    for (const [frontendHandlers, frontendTools, frontend] of [[handlers, tools, 'claude_web'], [chatgptHandlers, chatgptTools, 'chatgpt_web'],\n      [geminiHandlers, geminiTools, 'gemini_web'], [antigravityHandlers, antigravityTools, 'antigravity'], [sesameHandlers, sesameTools, 'sesame']]) {\n      watchout.attach(frontendHandlers, frontendTools, { frontend });\n    }\n  }\n  // A1 + W1 app frontend: separate domain surface (approved read and domain write tools; never i_chat_turn or i_remember).\n  const appWatchout = watchout?.forFrontend('here_i_am_app') ?? null;\n  const appSourceTools = appWatchout ? [...tools.filter(tool => !tool.name.startsWith('watchout_') && !tool.name.startsWith('weight_')), ...appWatchout.tools] : tools;\n  const appSourceHandlers = appWatchout ? { ...handlers, ...appWatchout.handlers } : handlers;\n  const appTools = appSourceTools.filter(tool => APP_TOOL_NAMES.includes(tool.name));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, appSourceHandlers[tool.name]]));";
const LANG_MAIN_ATTACH_AFTER = "  if (watchout) {\n    for (const [frontendHandlers, frontendTools, frontend] of [[handlers, tools, 'claude_web'], [chatgptHandlers, chatgptTools, 'chatgpt_web'],\n      [geminiHandlers, geminiTools, 'gemini_web'], [antigravityHandlers, antigravityTools, 'antigravity'], [sesameHandlers, sesameTools, 'sesame']]) {\n      watchout.attach(frontendHandlers, frontendTools, { frontend });\n    }\n  }\n  // L1: language review for every connected frontend (i_context hot-injection) and the app domain surface.\n  if (lang) {\n    for (const [frontendHandlers, frontendTools, frontend] of [[handlers, tools, 'claude_web'], [chatgptHandlers, chatgptTools, 'chatgpt_web'],\n      [geminiHandlers, geminiTools, 'gemini_web'], [antigravityHandlers, antigravityTools, 'antigravity'], [sesameHandlers, sesameTools, 'sesame']]) {\n      lang.attach(frontendHandlers, frontendTools, { frontend });\n    }\n  }\n  // A1 + W1 app frontend: separate domain surface (approved read and domain write tools; never i_chat_turn or i_remember).\n  const appWatchout = watchout?.forFrontend('here_i_am_app') ?? null;\n  const appSourceTools = appWatchout ? [...tools.filter(tool => !tool.name.startsWith('watchout_') && !tool.name.startsWith('weight_')), ...appWatchout.tools] : tools;\n  const appSourceHandlers = appWatchout ? { ...handlers, ...appWatchout.handlers } : handlers;\n  const appTools = appSourceTools.filter(tool => APP_TOOL_NAMES.includes(tool.name));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, appSourceHandlers[tool.name]]));\n  if (lang) {\n    const appLang = lang.forFrontend('here_i_am_app');\n    for (const tool of appLang.tools) if (!appTools.some(item => item.name === tool.name)) appTools.push(tool);\n    Object.assign(appHandlers, appLang.handlers);\n  }";
const LANG_LEGACY_CREATE_BEFORE = "  const notesDiaryConfig = loadNotesDiaryConfig(stateDir);\n  const notesDiaryTools = notesDiaryConfig ? createNotesDiaryTools({ config: notesDiaryConfig, stateDir, now }) : null;\n  const watchout = createWatchoutTools({ stateDir, now });\n  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools || studyTools || expenseTools || notesDiaryTools || watchout || loadLifeDigestConfig(stateDir));";
const LANG_LEGACY_CREATE_AFTER = "  const notesDiaryConfig = loadNotesDiaryConfig(stateDir);\n  const notesDiaryTools = notesDiaryConfig ? createNotesDiaryTools({ config: notesDiaryConfig, stateDir, now }) : null;\n  const watchout = createWatchoutTools({ stateDir, now });\n  const langTools = createLangTools({ stateDir, now });\n  const legacyWriteEnabled = Boolean(writeback || chatgptWriteback || geminiWriteback || antigravityWriteback || sesameWriteback);\n  const writeEnabled = Boolean(legacyWriteEnabled || foodTools || studyTools || expenseTools || notesDiaryTools || watchout || loadLifeDigestConfig(stateDir) || langTools);";
const LANG_LEGACY_ATTACH_BEFORE = "  if (watchout) {\n    for (const [frontendHandlers, frontendTools, frontend] of [[handlers, tools, 'claude_web'], [chatgptHandlers, chatgptTools, 'chatgpt_web'],\n      [geminiHandlers, geminiTools, 'gemini_web'], [antigravityHandlers, antigravityTools, 'antigravity'], [sesameHandlers, sesameTools, 'sesame']]) {\n      watchout.attach(frontendHandlers, frontendTools, { frontend });\n    }\n  }\n  // A1 + W1 app frontend: expose approved read and domain write tools (never i_chat_turn or i_remember).\n  const appWatchout = watchout?.forFrontend('here_i_am_app') ?? null;\n  const appSourceTools = appWatchout ? [...tools.filter(tool => !tool.name.startsWith('watchout_') && !tool.name.startsWith('weight_')), ...appWatchout.tools] : tools;\n  const appSourceHandlers = { ...handlers, ...(expenseTools ? expenseTools.here_i_am_app.handlers : {}), ...(appWatchout ? appWatchout.handlers : {}) };\n  const appTools = appSourceTools.filter(tool => APP_TOOL_NAMES.includes(tool.name));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, appSourceHandlers[tool.name]]));\n";
const LANG_LEGACY_ATTACH_AFTER = "  if (watchout) {\n    for (const [frontendHandlers, frontendTools, frontend] of [[handlers, tools, 'claude_web'], [chatgptHandlers, chatgptTools, 'chatgpt_web'],\n      [geminiHandlers, geminiTools, 'gemini_web'], [antigravityHandlers, antigravityTools, 'antigravity'], [sesameHandlers, sesameTools, 'sesame']]) {\n      watchout.attach(frontendHandlers, frontendTools, { frontend });\n    }\n  }\n  // L1: language review for every connected frontend (i_context hot-injection) and the app domain surface.\n  if (langTools) {\n    for (const [frontendHandlers, frontendTools, frontend] of [[handlers, tools, 'claude_web'], [chatgptHandlers, chatgptTools, 'chatgpt_web'],\n      [geminiHandlers, geminiTools, 'gemini_web'], [antigravityHandlers, antigravityTools, 'antigravity'], [sesameHandlers, sesameTools, 'sesame']]) {\n      langTools.attach(frontendHandlers, frontendTools, { frontend });\n    }\n  }\n  // A1 + W1 app frontend: expose approved read and domain write tools (never i_chat_turn or i_remember).\n  const appWatchout = watchout?.forFrontend('here_i_am_app') ?? null;\n  const appSourceTools = appWatchout ? [...tools.filter(tool => !tool.name.startsWith('watchout_') && !tool.name.startsWith('weight_')), ...appWatchout.tools] : tools;\n  const appSourceHandlers = { ...handlers, ...(expenseTools ? expenseTools.here_i_am_app.handlers : {}), ...(appWatchout ? appWatchout.handlers : {}) };\n  const appTools = appSourceTools.filter(tool => APP_TOOL_NAMES.includes(tool.name));\n  const appHandlers = Object.fromEntries(appTools.map(tool => [tool.name, appSourceHandlers[tool.name]]));\n  if (langTools) {\n    const appLang = langTools.forFrontend('here_i_am_app');\n    for (const tool of appLang.tools) if (!appTools.some(item => item.name === tool.name)) appTools.push(tool);\n    Object.assign(appHandlers, appLang.handlers);\n  }\n";
const LANG_PATCHES = {
  mainline: {
    server: [LANG_MAIN_IMPORT, LANG_APP_NAMES, LANG_MAIN_CREATE, [LANG_MAIN_ATTACH_BEFORE, LANG_MAIN_ATTACH_AFTER]],
    oauth: [], mcp: [], writeback: [], diagnostics: [],
  },
  legacy: {
    server: [
      ["const HERE = dirname(fileURLToPath(import.meta.url));",
        LANG_SOURCE.trimEnd()+"\n\n"+"const HERE = dirname(fileURLToPath(import.meta.url));"],
      LANG_APP_NAMES,
      [LANG_LEGACY_CREATE_BEFORE, LANG_LEGACY_CREATE_AFTER],
      [LANG_LEGACY_ATTACH_BEFORE, LANG_LEGACY_ATTACH_AFTER],
      ["  loadNotesDiaryConfig(stateDir);\n  loadWatchoutConfig(stateDir);",
        "  loadNotesDiaryConfig(stateDir);\n  loadWatchoutConfig(stateDir);\n  loadLangConfig(stateDir);"],
      [" && !(error instanceof NotesDiaryInputError) && !(error instanceof WatchoutInputError)) throw error;",
        " && !(error instanceof NotesDiaryInputError) && !(error instanceof WatchoutInputError) && !(error instanceof LangInputError)) throw error;"],
      ["|watchout_[a-z_]+|weight_[a-z_]+)(?::|$)/",
        "|watchout_[a-z_]+|weight_[a-z_]+|lang_[a-z_]+)(?::|$)/"],
      ["...NOTES_DIARY_TOOL_NAMES,...WATCHOUT_TOOL_NAMES].includes(name)",
        "...NOTES_DIARY_TOOL_NAMES,...WATCHOUT_TOOL_NAMES,...LANG_TOOL_NAMES].includes(name)"],
    ],
    oauth: [], mcp: [], writeback: [], diagnostics: [],
  },
};
// K1 (12-25): Koma sync hub — a 'koma' OAuth frontend (loopback callback) hosting the devices/*.json snapshot
// store Koma's sync client talks to, with inline merge into the lang ledger on write. 2MB body cap for koma only.
const KOMA_SOURCE = readFileSync(join(REPO_ROOT,'tools','i_remote_mcp','koma_sync_tools.mjs'),'utf8').replaceAll('\r\n','\n');
assert.ok(!/\$[$&`'<0-9]/.test(KOMA_SOURCE),'koma_sync_tools.mjs must not contain String.replace patterns');
const KOMA_OAUTH_CALLBACKS = ["export const APP_CALLBACKS = Object.freeze([\n  'http://127.0.0.1:47859/hereiam/i-mcp/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n  antigravity: ANTIGRAVITY_CALLBACKS,\n  sesame: SESAME_CALLBACKS,\n  here_i_am_app: APP_CALLBACKS,\n});",
  "export const APP_CALLBACKS = Object.freeze([\n  'http://127.0.0.1:47859/hereiam/i-mcp/callback',\n]);\n\nexport const KOMA_CALLBACKS = Object.freeze([\n  'http://127.0.0.1:47861/koma/sync/callback',\n]);\n\nexport const FRONTEND_CALLBACKS = Object.freeze({\n  claude_web: CLAUDE_AI_CALLBACKS,\n  chatgpt_web: Object.freeze([CHATGPT_CALLBACK_URI]),\n  antigravity: ANTIGRAVITY_CALLBACKS,\n  sesame: SESAME_CALLBACKS,\n  here_i_am_app: APP_CALLBACKS,\n  koma: KOMA_CALLBACKS,\n});"];
const KOMA_BODY_LIMIT = ["const MAX_BODY_BYTES = 256 * 1024;\nconst MAX_PHONE_BODY_BYTES = 4 * 1024;",
  "const MAX_BODY_BYTES = 256 * 1024;\nconst MAX_KOMA_BODY_BYTES = 2 * 1024 * 1024;\nconst MAX_PHONE_BODY_BYTES = 4 * 1024;"];
const KOMA_DISPATCH = ["    } else if (auth.frontend === 'here_i_am_app') {\n      frontendHandlers = appHandlers;\n      frontendTools = appTools;\n    } else {",
  "    } else if (auth.frontend === 'here_i_am_app') {\n      frontendHandlers = appHandlers;\n      frontendTools = appTools;\n    } else if (auth.frontend === 'koma') {\n      frontendHandlers = komaHandlers;\n      frontendTools = komaTools;\n    } else {"];
const KOMA_READBODY = ["      payload = JSON.parse(await readBody(req));",
  "      payload = JSON.parse(await readBody(req, auth.frontend === 'koma' ? MAX_KOMA_BODY_BYTES : MAX_BODY_BYTES));"];
const KOMA_MAIN_IMPORT = ["import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, createHeartRateDomainTools, createLifeDigestDomainTools, createNotesDiaryDomainTools, createWatchoutDomainTools, createLangDomainTools, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\nimport { HEART_RATE_DEFAULT_PORT, createHeartRateIngestServer } from './heart_rate.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';",
  "import { createDomainClient, createDomainTools, createCoreRemember, createFoodTools, createStudyDomainTools, createHeartRateDomainTools, createLifeDigestDomainTools, createNotesDiaryDomainTools, createWatchoutDomainTools, createLangDomainTools, DomainToolInputError, WEB_DOMAIN_TOOLS } from './domain_tools.mjs';\nimport { HEART_RATE_DEFAULT_PORT, createHeartRateIngestServer } from './heart_rate.mjs';\nimport { createRequestDiagnostics, createJsonlDiagnosticWriter } from './diagnostics.mjs';\nimport { createKomaSyncTools, KomaSyncInputError } from './koma_sync_tools.mjs';\nimport { openLangStore, langMergeKomaSnapshot } from './lang_tools.mjs';"];
const KOMA_MAIN_WIRE_BEFORE = "  if (lang) {\n    const appLang = lang.forFrontend('here_i_am_app');\n    for (const tool of appLang.tools) if (!appTools.some(item => item.name === tool.name)) appTools.push(tool);\n    Object.assign(appHandlers, appLang.handlers);\n  }\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);";
const KOMA_MAIN_WIRE_AFTER = "  if (lang) {\n    const appLang = lang.forFrontend('here_i_am_app');\n    for (const tool of appLang.tools) if (!appTools.some(item => item.name === tool.name)) appTools.push(tool);\n    Object.assign(appHandlers, appLang.handlers);\n  }\n  // K1: Koma sync hub frontend (device-snapshot store + inline merge into the lang ledger).\n  const komaSync = lang ? createKomaSyncTools({\n    langDir: lang.config.lang_dir, now,\n    mapError: error => error instanceof KomaSyncInputError ? new DomainToolInputError(error.message) : error,\n    onSnapshot: snap => {\n      const store = openLangStore(lang.config.lang_dir);\n      const doc = store.load(), before = JSON.stringify(doc);\n      langMergeKomaSnapshot(doc, snap);\n      if (JSON.stringify(doc) !== before) store.save(doc);\n    },\n  }) : null;\n  const komaTools = komaSync ? [...komaSync.tools] : [];\n  const komaHandlers = komaSync ? { ...komaSync.handlers } : {};\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);";
const KOMA_LEGACY_WIRE_BEFORE = "  if (langTools) {\n    const appLang = langTools.forFrontend('here_i_am_app');\n    for (const tool of appLang.tools) if (!appTools.some(item => item.name === tool.name)) appTools.push(tool);\n    Object.assign(appHandlers, appLang.handlers);\n  }\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);";
const KOMA_LEGACY_WIRE_AFTER = "  if (langTools) {\n    const appLang = langTools.forFrontend('here_i_am_app');\n    for (const tool of appLang.tools) if (!appTools.some(item => item.name === tool.name)) appTools.push(tool);\n    Object.assign(appHandlers, appLang.handlers);\n  }\n  // K1: Koma sync hub frontend (device-snapshot store + inline merge into the lang ledger).\n  const komaSync = langTools ? createKomaSyncTools({\n    langDir: langTools.config.lang_dir, now,\n    onSnapshot: snap => {\n      const store = openLangStore(langTools.config.lang_dir);\n      const doc = store.load(), before = JSON.stringify(doc);\n      langMergeKomaSnapshot(doc, snap);\n      if (JSON.stringify(doc) !== before) store.save(doc);\n    },\n  }) : null;\n  const komaTools = komaSync ? [...komaSync.tools] : [];\n  const komaHandlers = komaSync ? { ...komaSync.handlers } : {};\n  const origins = new Set([...allowedOrigins, oauth.issuer, ...(chatgptEnabled ? [CHATGPT_ORIGIN] : [])]);";
const KOMA_PATCHES = {
  mainline: {
    server: [KOMA_MAIN_IMPORT, KOMA_BODY_LIMIT, [KOMA_MAIN_WIRE_BEFORE, KOMA_MAIN_WIRE_AFTER], KOMA_DISPATCH, KOMA_READBODY],
    oauth: [KOMA_OAUTH_CALLBACKS], mcp: [], writeback: [], diagnostics: [
      ["  if (frontend === 'here_i_am_app') return 'here_i_am_app';\n", "  if (frontend === 'here_i_am_app') return 'here_i_am_app';\n  if (frontend === 'koma') return 'koma';\n"],
      ["      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'here_i_am_app', 'google_relay_other', 'other', 'absent']\n", "      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'here_i_am_app', 'koma', 'google_relay_other', 'other', 'absent']\n"],
    ],
  },
  legacy: {
    server: [
      ["const HERE = dirname(fileURLToPath(import.meta.url));",
        KOMA_SOURCE.trimEnd()+"\n\n"+"const HERE = dirname(fileURLToPath(import.meta.url));"],
      KOMA_BODY_LIMIT,
      [KOMA_LEGACY_WIRE_BEFORE, KOMA_LEGACY_WIRE_AFTER],
      KOMA_DISPATCH,
      KOMA_READBODY,
      [" && !(error instanceof LangInputError)) throw error;",
        " && !(error instanceof LangInputError) && !(error instanceof KomaSyncInputError)) throw error;"],
      ["|lang_[a-z_]+)(?::|$)/", "|lang_[a-z_]+|koma_sync_[a-z_]+)(?::|$)/"],
      ["...WATCHOUT_TOOL_NAMES,...LANG_TOOL_NAMES].includes(name)",
        "...WATCHOUT_TOOL_NAMES,...LANG_TOOL_NAMES,...KOMA_SYNC_TOOL_NAMES].includes(name)"],
    ],
    oauth: [KOMA_OAUTH_CALLBACKS], mcp: [], writeback: [], diagnostics: [
      ["  if (frontend === 'here_i_am_app') return 'here_i_am_app';\n", "  if (frontend === 'here_i_am_app') return 'here_i_am_app';\n  if (frontend === 'koma') return 'koma';\n"],
      ["      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'here_i_am_app', 'google_relay_other', 'other', 'absent']\n", "      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'here_i_am_app', 'koma', 'google_relay_other', 'other', 'absent']\n"],
    ],
  },
};
// K1 inline (01-01): lang->Koma publish folded into the server (no scheduled bridge).
// Reuses the existing KOMA wiring constants and adds onChange/injections/publish/startup.
const KOMA_INLINE_PATCHES = {
  mainline: {
    server: [
      ["import { openLangStore, langMergeKomaSnapshot } from './lang_tools.mjs';",
       "import { openLangStore, langMergeKomaSnapshot, langBuildKomaSnapshot, langSnapshotFingerprint } from './lang_tools.mjs';"],
      ["  const lang = createLangDomainTools({ stateDir, now });",
       "  let komaPublish = () => {};\n  const lang = createLangDomainTools({ stateDir, now, onChange: () => komaPublish() });"],
      [KOMA_MAIN_WIRE_AFTER, KOMA_MAIN_WIRE_AFTER
        .replace("    langDir: lang.config.lang_dir, now,\n    mapError:", "    langDir: lang.config.lang_dir, now,\n    openStore: openLangStore, buildSnapshot: langBuildKomaSnapshot, snapshotFingerprint: langSnapshotFingerprint,\n    mapError:")
        .replace("      if (JSON.stringify(doc) !== before) store.save(doc);\n    },\n  }) : null;", "      if (JSON.stringify(doc) !== before) store.save(doc);\n      try { komaSync.publishLangSnapshot(); } catch { /* publish is best-effort */ }\n    },\n  }) : null;\n  // K1: lang→Koma inline publish (chat-origin entries → hub virtual device).\n  if (komaSync) {\n    komaPublish = () => { try { komaSync.publishLangSnapshot(); } catch { /* publish is best-effort */ } };\n    komaPublish();\n  }")],
    ],
    oauth: [], mcp: [], writeback: [], diagnostics: [],
  },
  legacy: {
    server: [
      ["  const langTools = createLangTools({ stateDir, now });",
       "  let komaPublish = () => {};\n  const langTools = createLangTools({ stateDir, now, onChange: () => komaPublish() });"],
      [KOMA_LEGACY_WIRE_AFTER, KOMA_LEGACY_WIRE_AFTER
        .replace("    langDir: langTools.config.lang_dir, now,\n    onSnapshot:", "    langDir: langTools.config.lang_dir, now,\n    openStore: openLangStore, buildSnapshot: langBuildKomaSnapshot, snapshotFingerprint: langSnapshotFingerprint,\n    onSnapshot:")
        .replace("      if (JSON.stringify(doc) !== before) store.save(doc);\n    },\n  }) : null;", "      if (JSON.stringify(doc) !== before) store.save(doc);\n      try { komaSync.publishLangSnapshot(); } catch { /* publish is best-effort */ }\n    },\n  }) : null;\n  // K1: lang→Koma inline publish (chat-origin entries → hub virtual device).\n  if (komaSync) {\n    komaPublish = () => { try { komaSync.publishLangSnapshot(); } catch { /* publish is best-effort */ } };\n    komaPublish();\n  }")],
    ],
    oauth: [], mcp: [], writeback: [], diagnostics: [],
  },
};
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const git = args => execFileSync('git', args, {cwd:REPO_ROOT, windowsHide:true, maxBuffer:1024*1024});

function textFormat(bytes) {
 assert.ok(Buffer.isBuffer(bytes), 'source must be a Buffer');
 const text=bytes.toString('utf8');assert.ok(Buffer.from(text).equals(bytes),'source must be exact UTF-8');
 const eol=text.includes('\r\n')?'\r\n':'\n';
 assert.ok(!text.replaceAll('\r\n','').includes('\r'),'unsupported source CR');
 if(eol==='\r\n')assert.ok(!text.replaceAll('\r\n','').includes('\n'),'mixed source line endings');
 return {text:text.replaceAll('\r\n','\n'),eol};
}
function applyPatches(bytes, name, reverse=false, patchSet=PATCHES) {
 const {text,eol}=textFormat(bytes);let result=text;
 const patches=reverse?[...patchSet[name]].reverse().map(([a,b])=>[b,a]):patchSet[name];
 for(const [before,after] of patches) {
  assert.equal(result.split(before).length,2,'compatibility patch must match exactly once: '+name);
  result=result.replace(before,after);
 }
 return Buffer.from(result.replaceAll('\n',eol));
}

export function readCandidateInputs() {
 const baselineFiles={};
 for(const item of SOURCE_INVENTORY) {
  const ref=BASELINE_COMMIT+':'+SOURCE_PREFIX+item.path;
  assert.equal(git(['rev-parse',ref]).toString().trim(),item.blob,'fixed source blob mismatch');
  baselineFiles[item.path]=git(['cat-file','blob',ref]);
 }
 const baselineMain={}, current={};
 for(const name of ['server','oauth','mcp','writeback','diagnostics']) {
  const path='tools/i_remote_mcp/'+name+'.mjs';
  assert.equal(git(['rev-parse',BASELINE_COMMIT+':'+path]).toString().trim(),MAIN_BLOBS[name]);
  baselineMain[name]=git(['cat-file','blob',BASELINE_COMMIT+':'+path]);
  current[name]=readFileSync(join(REPO_ROOT,path));
 }
 return {baselineCommit:BASELINE_COMMIT,baselineFiles,baselineMain,current,sourceCommit:git(['rev-parse','HEAD']).toString().trim()};
}

export function constructCandidateSources({baselineCommit,baselineFiles,baselineMain,current,sourceCommit}) {
 assert.equal(baselineCommit,BASELINE_COMMIT,'wrong baseline commit');
 assert.deepEqual(Object.keys(baselineFiles).sort(),SOURCE_INVENTORY.map(x=>x.path).sort(),'exact six-file closure required');
 const files={};
 for(const item of SOURCE_INVENTORY) {
  const bytes=baselineFiles[item.path];
  assert.ok(Buffer.isBuffer(bytes)&&bytes.length===item.bytes&&sha256(bytes)===item.sha256,'baseline byte mismatch: '+item.path);
  files[item.path]=Buffer.from(bytes);
 }
 for(const name of ['server','oauth','mcp','writeback','diagnostics']) {
  const base=baselineMain[name];
  const blob=createHash('sha1').update(Buffer.from('blob '+base.length+'\0')).update(base).digest('hex');
  assert.equal(blob,MAIN_BLOBS[name],'wrong mainline baseline blob');
  // Git stores LF while Windows checkouts may use CRLF. Preserve and explicitly
  // account for that representation, then require byte-exact current-source match.
  const format=textFormat(current[name]);
  const represented=Buffer.from(textFormat(base).text.replaceAll('\n',format.eol));
  const compatibleMain = applyPatches(represented,name);
  const frontendMain = applyPatches(compatibleMain,name,false,FRONTEND_PATCHES.mainline);
  const registryMain = applyPatches(frontendMain,name,false,REGISTRY_PATCHES.mainline);
  const geminiMain = applyPatches(registryMain,name,false,GEMINI_PATCHES.mainline);
  const antigravityMain = applyPatches(geminiMain,name,false,ANTIGRAVITY_PATCHES.mainline);
  const probeMain = applyPatches(antigravityMain,name,false,SESAME_PROBE_PATCHES.mainline);
  const sesameMain = applyPatches(probeMain,name,false,SESAME_PATCHES.mainline);
  const foodMain = applyPatches(sesameMain,name,false,FOOD_PATCHES.mainline);
  const studyMain = applyPatches(foodMain,name,false,STUDY_PATCHES.mainline);
  const heartMain = applyPatches(studyMain,name,false,HEART_RATE_PATCHES.mainline);
  const notesMain = applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(heartMain,name,false,PROTOCOL_PATCHES.mainline),name,false,GEMINI_TOOLS_PATCHES.mainline),name,false,LIFE_DIGEST_PATCHES.mainline),name,false,EXPENSE_PATCHES.mainline),name,false,NOTES_PATCHES.mainline);
  const appMain = applyPatches(notesMain,name,false,APP_PATCHES.mainline);
  const watchoutMain = applyPatches(appMain,name,false,WATCHOUT_M1_PATCHES.mainline);
  const langMain = applyPatches(watchoutMain,name,false,LANG_PATCHES.mainline);
  assert.ok(applyPatches(applyPatches(langMain,name,false,KOMA_PATCHES.mainline),name,false,KOMA_INLINE_PATCHES.mainline).equals(current[name]),'unexpected current '+name+' source delta');
  const reverseKomaInlineMain = applyPatches(current[name],name,true,KOMA_INLINE_PATCHES.mainline);
  const reverseKomaMain = applyPatches(reverseKomaInlineMain,name,true,KOMA_PATCHES.mainline);
  const reverseLangMain = applyPatches(reverseKomaMain,name,true,LANG_PATCHES.mainline);
  const reverseWatchoutMain = applyPatches(reverseLangMain,name,true,WATCHOUT_M1_PATCHES.mainline);
  const reverseAppMain = applyPatches(reverseWatchoutMain,name,true,APP_PATCHES.mainline);
  assert.ok(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(reverseAppMain,name,true,NOTES_PATCHES.mainline),name,true,EXPENSE_PATCHES.mainline),name,true,LIFE_DIGEST_PATCHES.mainline),name,true,GEMINI_TOOLS_PATCHES.mainline),name,true,PROTOCOL_PATCHES.mainline),name,true,HEART_RATE_PATCHES.mainline),name,true,STUDY_PATCHES.mainline),name,true,FOOD_PATCHES.mainline),name,true,SESAME_PATCHES.mainline),name,true,SESAME_PROBE_PATCHES.mainline),name,true,ANTIGRAVITY_PATCHES.mainline),name,true,GEMINI_PATCHES.mainline),name,true,REGISTRY_PATCHES.mainline),name,true,FRONTEND_PATCHES.mainline),name,true).equals(represented),'reverse mainline patches must restore exact baseline');
  const path='i_remote_mcp/'+name+'.mjs';
  if(name==='oauth'||name==='diagnostics')assert.equal(textFormat(base).text,textFormat(files[path]).text,'shared baseline semantic mismatch: '+name);
  files[path]=applyPatches(applyPatches(applyPatches(applyPatches(files[path],name),name,false,FRONTEND_PATCHES.legacy),name,false,REGISTRY_PATCHES.legacy),name,false,GEMINI_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,ANTIGRAVITY_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,SESAME_PROBE_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,SESAME_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,FOOD_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,STUDY_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,HEART_RATE_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,PROTOCOL_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,GEMINI_TOOLS_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,LIFE_DIGEST_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,EXPENSE_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,NOTES_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,APP_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,WATCHOUT_M1_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,LANG_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,KOMA_PATCHES.legacy);
  files[path]=applyPatches(files[path],name,false,KOMA_INLINE_PATCHES.legacy);
  const reverseKomaInlineLegacy = applyPatches(files[path],name,true,KOMA_INLINE_PATCHES.legacy);
  const reverseKomaLegacy = applyPatches(reverseKomaInlineLegacy,name,true,KOMA_PATCHES.legacy);
  const reverseLangLegacy = applyPatches(reverseKomaLegacy,name,true,LANG_PATCHES.legacy);
  const reverseWatchoutLegacy = applyPatches(reverseLangLegacy,name,true,WATCHOUT_M1_PATCHES.legacy);
  const reverseAppLegacy = applyPatches(reverseWatchoutLegacy,name,true,APP_PATCHES.legacy);
  assert.ok(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(applyPatches(reverseAppLegacy,name,true,NOTES_PATCHES.legacy),name,true,EXPENSE_PATCHES.legacy),name,true,LIFE_DIGEST_PATCHES.legacy),name,true,GEMINI_TOOLS_PATCHES.legacy),name,true,PROTOCOL_PATCHES.legacy),name,true,HEART_RATE_PATCHES.legacy),name,true,STUDY_PATCHES.legacy),name,true,FOOD_PATCHES.legacy),name,true,SESAME_PATCHES.legacy),name,true,SESAME_PROBE_PATCHES.legacy),name,true,ANTIGRAVITY_PATCHES.legacy),name,true,GEMINI_PATCHES.legacy),name,true,REGISTRY_PATCHES.legacy),name,true,FRONTEND_PATCHES.legacy),name,true).equals(baselineFiles[path]),'reverse patch must restore exact source bytes');
 }
 for(const bytes of Object.values(files))assert.ok(!/domain_tools|personal_data_domains|coreRemember|domain-config/.test(bytes.toString()),'W3 domain source forbidden');
 const manifest={schema_version:1,status:'not_deployed',baseline_commit:BASELINE_COMMIT,source_commit:sourceCommit,
  source_prefix:SOURCE_PREFIX,chatgpt_flag:{name:'I_REMOTE_MCP_CHATGPT_ENABLED',default:'0'},
  entry:'i_remote_mcp/server.mjs',changed_files:5,unchanged_files:1,
  source_sha256:Object.fromEntries(Object.entries(current).map(([name,bytes])=>[name,sha256(bytes)])),
  files:SOURCE_INVENTORY.map(item=>({path:item.path,source_blob:item.blob,base_sha256:item.sha256,
   result_sha256:sha256(files[item.path]),bytes:files[item.path].length,changed:sha256(files[item.path])!==item.sha256}))};
 assert.equal(manifest.files.filter(x=>x.changed).length,5);
 return {files,manifest};
}

export function validateOutputDirectory(outputDirectory) {
 assert.ok(typeof outputDirectory==='string'&&outputDirectory.length>0,'output directory required');
 const raw=isAbsolute(outputDirectory)?relative(REPO_ROOT,outputDirectory):outputDirectory;
 const parts=raw.split(/[\\/]/);
 assert.ok(parts.length>=2&&parts[0]==='build','output must be a new directory under checkout/build');
 for(const part of parts)assert.ok(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part)&&!/[. ]$/.test(part)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),'output path aliases forbidden');
 const root=resolve(REPO_ROOT,...parts);
 if(isAbsolute(outputDirectory))assert.equal(outputDirectory,root,'noncanonical absolute output path');
 assert.equal(realpathSync(REPO_ROOT),REPO_ROOT,'checkout alias forbidden');
 let path=REPO_ROOT;
 for(const part of parts) {
  path=join(path,part);
  if(existsSync(path)) {assert.ok(!lstatSync(path).isSymbolicLink(),'output links forbidden');assert.equal(realpathSync(path),path,'output aliases forbidden');assert.ok(lstatSync(path).isDirectory(),'output parent must be directory');}
  else {try{lstatSync(path);assert.fail('output links forbidden');}catch(error){if(error.code!=='ENOENT')throw error;}}
 }
 assert.ok(!existsSync(root),'output already exists');
 return {outputRoot:root,root:join(root,'runtime'),manifestPath:join(root,'manifest.json')};
}

export function buildChatgptCandidate({outputDirectory}={}) {
 let output=validateOutputDirectory(outputDirectory);
 const {files,manifest}=constructCandidateSources(readCandidateInputs());
 mkdirSync(dirname(output.outputRoot),{recursive:true});
 output=validateOutputDirectory(outputDirectory);
 mkdirSync(output.outputRoot); // Exclusive directory creation; never overwrite a candidate.
 mkdirSync(output.root);
 for(const folder of ['i_remote_mcp','i_memory'])mkdirSync(join(output.root,folder));
 for(const [path,bytes] of Object.entries(files))writeFileSync(join(output.root,path),bytes,{flag:'wx'});
 writeFileSync(output.manifestPath,JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
 for(const item of manifest.files)assert.equal(sha256(readFileSync(join(output.root,item.path))),item.result_sha256);
 return {...output,entryPath:join(output.root,manifest.entry),manifest};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 try {
  const args=process.argv.slice(2);if(args[0]==='build')args.shift();
  if(args[0]==='--out')args.shift();
  assert.ok(args.length===1,'usage: node chatgpt_candidate.mjs [build] --out build/<new-name>');
  const result=buildChatgptCandidate({outputDirectory:args[0]});
  process.stdout.write(JSON.stringify({status:'not_deployed',root:result.root,manifest:result.manifestPath})+'\n');
 } catch(error) {process.stderr.write(error.message+'\n');process.exitCode=1;}
}
