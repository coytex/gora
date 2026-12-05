import {ApiError} from '../src/gora/contracts/errors';

/**
 * Fixture data of the second part of Настройки: sign-ins, endpoints, ACP agents, limits, skills, agents, plugins, MCP rules and OAuth.
 * The screen id picks the situation (`*-empty`, `*-viewer`, `login-error`, …). Everything is fictional; addresses are `.invalid`.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
type Handler = (input: Row) => unknown;
const params = new URLSearchParams(globalThis.location?.search ?? '');
const screen = params.get('screen') || 'home';
const viewer = params.get('role') === 'viewer' || /viewer/.test(screen);
const forbid = (area: string) => new ApiError('DEVICE_ROLE_FORBIDDEN', undefined, `area=${area};reason=area;role=${viewer ? 'viewer' : 'custom'}`);
const need = (area: 'settings') => {if (viewer) throw forbid(area);};
const now = () => Date.now();
const minutes = (n: number) => now() - n * 60000;
const ahead = (n: number) => now() + n * 60000;
const P1 = '/srv/files/workspaces/app';

// ---------- sign-in sessions (C16) ----------
const LONG = 'Opening browser to sign in…\nIf it does not open, visit the link\nWaiting for the code…';
const session = (kind: string, extra: Row = {}): Row => ({id: 'sess-1', kind, providerKey: kind.split('-')[0], title: 'Sign in', command: 'login', state: 'running', output: LONG, urls: [], deviceCode: null, error: null, startedAt: minutes(1), finishedAt: null, ...extra});
let polls = 0;
const claudeSession = () => session('claude-login', {urls: ['https://claude.ai/oauth/authorize?code=true&client_id=fixture']});
const codexSession = () => session('codex-device', {providerKey: 'codex', urls: ['https://auth.openai.com/codex/device'], deviceCode: 'ABCD-1234', output: 'Open the link and enter the code'});
const startSession = (make: () => Row) => () => {
  need('settings'); polls = 0;
  if (/login-error/.test(screen)) return session('claude-login', {state: 'error', error: 'The sign-in did not finish: exit code 1', finishedAt: now()});
  return make();
};
const getSession = () => {
  if (/login-success/.test(screen)) return session('claude-login', {state: 'success', finishedAt: now()});
  polls++;
  return /codex/.test(screen) ? codexSession() : /install/.test(screen) ? session('install', {providerKey: 'kimi', output: 'Downloading kimi-cli…\nInstalling…'}) : claudeSession();
};

// ---------- endpoints (C17) ----------
const endpoints: Row[] = [
  {id: 'openai:qwen', name: 'Qwen', baseUrl: 'http://127.0.0.1:8000/v1', models: ['qwen3-coder-30b', 'qwen3-8b', 'qwen3-embedding'], defaultModel: 'qwen3-coder-30b', enabled: true, hasApiKey: false},
  {id: 'openai:cloud', name: 'Облачный шлюз', baseUrl: 'https://llm.example.invalid/v1', models: Array.from({length: 12}, (_, i) => `model-${i + 1}`), defaultModel: 'model-1', enabled: true, hasApiKey: true},
  {id: 'openai:old', name: 'Старый стенд', baseUrl: 'http://10.0.0.7:9000/v1', models: [], defaultModel: null, enabled: false, hasApiKey: false},
];
const NEW_MODELS = [{id: 'qwen3-coder-30b', name: 'qwen3-coder-30b'}, {id: 'qwen3-8b', name: 'qwen3-8b'}, {id: 'llama-3.3-70b', name: 'llama-3.3-70b'}];

// ---------- ACP agents (C18, C19) ----------
const acp: Row[] = [
  {id: 'kimi', providerId: 'acp:kimi', label: 'Kimi', command: 'kimi', args: ['acp'], envKeys: ['KIMI_API_KEY', 'KIMI_BASE_URL'], model: null, template: 'kimi', enabled: true, installed: true, available: true, detail: null},
  {id: 'gemini', providerId: 'acp:gemini', label: 'Gemini CLI', command: 'gemini', args: ['--experimental-acp'], envKeys: ['GEMINI_API_KEY'], model: null, template: 'gemini', enabled: true, installed: true, available: false, detail: null},
  {id: 'goose', providerId: 'acp:goose', label: 'Goose', command: 'goose', args: ['acp'], envKeys: [], model: null, template: 'goose', enabled: true, installed: false, available: false, detail: null},
];
const TEMPLATES = [
  {id: 'gemini', label: 'Gemini CLI', command: 'gemini', args: ['--experimental-acp'], envKeys: ['GEMINI_API_KEY'], install: 'npm install -g @google/gemini-cli', note: 'Агент Google с ключом из AI Studio'},
  {id: 'goose', label: 'Goose', command: 'goose', args: ['acp'], envKeys: [], install: 'brew install block-goose-cli', note: 'Агент Block, работает с разными моделями'},
  {id: 'claude-acp', label: 'Claude (ACP)', command: 'claude-code-acp', args: [], envKeys: [], install: 'npm install -g claude-code-acp', note: 'Claude Code по протоколу ACP'},
];

// ---------- limits (C20) ----------
const limits = () => ({at: minutes(2), providers: [
  {key: 'claude:a', family: 'claude', label: 'Claude', account: 'demo@example.invalid', plan: 'max', providerIds: ['claude-code'], windows: [
    ...(/limits-honest/.test(screen) ? [
      {id: 'five_hour', kind: 'session', minutes: 300, usedPercent: null, resetsAt: ahead(130)},
      {id: 'seven_day', kind: 'week', minutes: 10080, usedPercent: 84, resetsAt: -60 * 50 * 60_000 + Date.now()},
      {id: 'seven_day_opus', kind: 'week', minutes: 10080, usedPercent: null, resetsAt: null, scope: 'Opus'}] : [
    {id: 'five_hour', kind: 'session', minutes: 300, usedPercent: 62, resetsAt: ahead(130)},
    {id: 'seven_day', kind: 'week', minutes: 10080, usedPercent: 84, resetsAt: ahead(60 * 52)},
    {id: 'seven_day_opus', kind: 'week', minutes: 10080, usedPercent: 100, resetsAt: ahead(60 * 30), scope: 'Opus', exhausted: true}])], credits: null, updatedAt: minutes(2), source: 'poll', note: null, blockedUntil: /limits-blocked/.test(screen) ? ahead(90) : null, estimate: null},
  {key: 'codex', family: 'codex', label: 'Codex', account: 'ChatGPT', plan: 'plus', windows: [{id: 'codex:primary', kind: 'session', minutes: 300, usedPercent: 96, resetsAt: ahead(25)}], credits: null, updatedAt: minutes(3), note: null, blockedUntil: null, estimate: null},
  {key: 'openrouter:custom', family: 'openrouter', label: 'OpenRouter', account: null, plan: null, windows: [], credits: {unit: 'usd', remaining: 12.4, limit: 50, used: 37.6}, updatedAt: minutes(5), note: null, blockedUntil: null, estimate: null},
  {key: 'kimi', family: 'kimi', label: 'Kimi', account: null, plan: null, windows: [], credits: null, updatedAt: null, note: 'unsupported', blockedUntil: null, estimate: {tokens5h: 1, tokensDay: 2, tokensWeek: 1_240_000, costUsdWeek: null, runsWeek: 340}},
  {key: 'claude:b', family: 'claude', label: 'Claude', account: 'work@example.invalid', plan: 'pro', windows: [], credits: null, updatedAt: null, note: 'token-expired', blockedUntil: null, estimate: null},
  {key: 'openai:qwen', family: 'local', label: 'Qwen', account: null, plan: null, windows: [], credits: null, updatedAt: null, note: 'local', blockedUntil: null, estimate: null},
]});

// ---------- skills, commands, agents, plugins (C29–C35) ----------
const SKILLS: Row[] = [
  {name: 'code-review', description: 'Проверяет изменения: ошибки, тесты, стиль. Применяй перед слиянием ветки', source: 'user', path: '/home/gora/.claude/skills/code-review/SKILL.md', content: '# Проверка изменений\n\nПрочитай diff, найди ошибки, предложи правки.'},
  {name: 'release-notes', description: 'Собирает заметки о выпуске из коммитов', source: 'user', path: '/home/gora/.claude/skills/release-notes/SKILL.md', content: '# Заметки о выпуске\n\nСгруппируй коммиты по темам.'},
  {name: 'project-style', description: 'Правила оформления кода этого проекта', source: 'project', path: `${P1}/.claude/skills/project-style/SKILL.md`, content: '# Стиль\n\nОтступы по два пробела.'},
  {name: 'brainstorming', description: 'Помогает прийти к решению через вопросы, пока нет плана', source: 'plugin', pluginName: 'superpowers:market', path: '/plugins/superpowers/skills/brainstorming/SKILL.md', content: '# Мозговой штурм\n\nЗадавай по одному вопросу.'},
  ...Array.from({length: 8}, (_, i) => ({name: `helper-${i + 1}`, description: `Вспомогательный навык номер ${i + 1}`, source: 'user', path: `/home/gora/.claude/skills/helper-${i + 1}/SKILL.md`, content: 'text'})),
];
const COMMANDS: Row[] = [
  {name: 'deploy-check', description: 'Проверить готовность к выпуску', argumentHint: '[ветка]', source: 'user', path: '/home/gora/.claude/commands/deploy-check.md', content: 'Проверь ветку $ARGUMENTS перед выпуском.'},
  {name: 'summarize', description: 'Коротко пересказать файл', source: 'user', path: '/home/gora/.claude/commands/summarize.md', content: 'Перескажи файл в пяти строках.'},
  {name: 'plan', description: 'Составить план работ', source: 'plugin', pluginName: 'superpowers:market', path: '/plugins/superpowers/commands/plan.md', content: 'Составь план.'},
  {name: 'lint-all', description: 'Прогнать линтеры', source: 'project', path: `${P1}/.claude/commands/lint-all.md`, content: 'Запусти все линтеры.'},
];
const AGENTS: Row[] = [
  {name: 'reviewer', description: 'Ревьюер: читает изменения и пишет замечания, ничего не правит', prompt: 'Ты ревьюер. Читай diff и пиши замечания по пунктам.', tools: ['Read', 'Grep', 'Glob'], disallowedTools: ['Bash'], model: 'sonnet', source: 'user', path: '/home/gora/.claude/agents/reviewer.md'},
  {name: 'researcher', description: 'Исследователь: ищет в документации и сводит факты', prompt: 'Ты исследователь.', model: 'inherit', source: 'user', path: '/home/gora/.claude/agents/researcher.md'},
  {name: 'ui-checker', description: 'Проверяет экраны проекта по макетам', prompt: 'Проверь экраны.', model: 'haiku', source: 'project', path: `${P1}/.claude/agents/ui-checker.md`},
  {name: 'code-architect', description: 'Проектирует архитектуру перед правкой', prompt: 'Ты архитектор.', model: 'opus', source: 'plugin', pluginName: 'superpowers:market', path: '/plugins/superpowers/agents/code-architect.md'},
  {name: 'explore', description: 'Быстро исследует кодовую базу и возвращает краткую сводку', prompt: 'Explore.', source: 'user', builtin: true, path: '(built-in) explore'},
];
// ---------- plugin catalog and local models (P9) ----------
const sha = (n: number) => String(n).repeat(40).slice(0, 40);
const CATALOG_ENTRIES: Row[] = [
  {id: 'curated:github', name: 'github', descriptionRu: 'Работа с GitHub: репозитории, задачи и pull request-ы прямо из чата', descriptionEn: 'GitHub for agents', repo: 'github/github-mcp-server', version: '1.0.2', commit: sha(1), category: 'development', needsKey: true, homepage: 'https://example.invalid/github', author: 'GitHub', license: 'MIT',
    contents: {skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1, variables: ['GITHUB_PERSONAL_ACCESS_TOKEN']}, recipes: [{kind: 'mcp', name: 'github', transport: 'stdio', command: 'npx', args: ['-y', '@github/mcp-server@1.0.2'], env: ['GITHUB_PERSONAL_ACCESS_TOKEN']}]},
  {id: 'claude:code-review', name: 'code-review', descriptionRu: 'Ревью кода несколькими агентами: ищет ошибки и спорные места, пишет сводку', descriptionEn: 'Code review', repo: 'anthropics/claude-plugins-official', version: '2.1.0', commit: sha(2), category: 'development', needsKey: false, author: 'Anthropic',
    contents: {skills: 2, commands: 1, agents: 3, hooks: 0, mcp: 0}, recipes: [{kind: 'claude-plugin', marketplace: 'claude-plugins-official', plugin: 'code-review'}]},
  {id: 'curated:frontend-design', name: 'frontend-design', descriptionRu: 'Подсказывает агенту, как делать аккуратные интерфейсы: сетка, отступы, типографика', descriptionEn: 'Frontend design skill', repo: 'anthropics/skills', commit: sha(3), category: 'design', needsKey: false, license: 'Apache-2.0',
    recipes: [{kind: 'skill', repo: 'anthropics/skills', commit: sha(3), path: 'skills/frontend-design', name: 'frontend-design'}]},
  {id: 'claude:security-guidance', name: 'security-guidance', descriptionRu: 'Предупреждает, когда агент пишет небезопасный код', descriptionEn: 'Security reminders', repo: 'anthropics/claude-plugins-official', version: '1.0.0', commit: sha(4), category: 'security', needsKey: false, author: 'Anthropic',
    contents: {skills: 0, commands: 0, agents: 0, hooks: 2, mcp: 0, hooksSkipped: 1}, recipes: [{kind: 'claude-plugin', marketplace: 'claude-plugins-official', plugin: 'security-guidance'}]},
  {id: 'claude:typescript-lsp', name: 'typescript-lsp', descriptionRu: 'Подсказки и переходы по коду TypeScript для агента', descriptionEn: 'TypeScript language server', repo: 'example/typescript-lsp', version: '0.4.0', commit: sha(5), category: 'development', needsKey: false,
    recipes: [{kind: 'claude-plugin', marketplace: 'claude-plugins-official', plugin: 'typescript-lsp'}]},
  {id: 'curated:playwright', name: 'playwright', descriptionRu: 'Управляет браузером: открывает страницы, нажимает, делает снимки экрана', descriptionEn: 'Browser automation', repo: 'microsoft/playwright-mcp', version: '0.0.30', commit: sha(6), category: 'testing', needsKey: false,
    contents: {skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1}, recipes: [{kind: 'mcp', name: 'playwright', transport: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@0.0.30']}]},
  {id: 'claude:pr-review-toolkit', name: 'pr-review-toolkit', descriptionRu: 'Набор агентов для разбора pull request-ов', descriptionEn: 'PR review agents', repo: 'anthropics/claude-plugins-official', version: '1.3.0', commit: sha(7), category: 'development', needsKey: false,
    contents: {skills: 0, commands: 1, agents: 6, hooks: 0, mcp: 0}, recipes: [{kind: 'claude-plugin', marketplace: 'claude-plugins-official', plugin: 'pr-review-toolkit'}]},
  {id: 'curated:sentry', name: 'sentry', descriptionRu: 'Читает ошибки из Sentry и помогает их разобрать', descriptionEn: 'Sentry errors', repo: 'getsentry/sentry-mcp', version: '0.9.0', commit: sha(8), category: 'monitoring', needsKey: true,
    contents: {skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1, variables: ['SENTRY_ACCESS_TOKEN']}, recipes: [{kind: 'mcp', name: 'sentry', transport: 'http', url: 'https://mcp.example.invalid/sentry', bearerTokenEnvVar: 'SENTRY_ACCESS_TOKEN'}]},
  {id: 'curated:context7', name: 'context7', descriptionRu: 'Свежая документация библиотек для агента', descriptionEn: 'Library docs', repo: 'upstash/context7', commit: sha(9), category: 'learning', needsKey: false,
    recipes: [{kind: 'skill', repo: 'upstash/context7', commit: sha(9), path: 'skills/context7', name: 'context7'}]},
];
const catalogStatus = () => ({
  'claude:code-review': {state: 'installed'}, 'claude:pr-review-toolkit': {state: 'outdated'},
  'curated:github': /plugin-catalog-setup/.test(screen) ? {state: 'installed', missingVariables: ['GITHUB_PERSONAL_ACCESS_TOKEN']} : {state: 'absent'},
  'curated:playwright': /plugin-catalog-busy/.test(screen) ? {state: 'installing'} : {state: 'absent'},
  'curated:sentry': {state: 'error', error: {code: 'network', detail: 'getaddrinfo ENOTFOUND api.github.com'}},
  'curated:context7': {state: 'conflict'},
});
const LOCAL_MODELS = (): Row[] => /local-models-empty/.test(screen) ? [] : [
  {id: 'qwen3-coder-30b', name: 'Qwen3 Coder 30B', repo: 'unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF', quant: 'Q4_K_M', sizeBytes: 18.6 * 1024 ** 3, contextSize: 32768, status: 'running', error: null, toolCalls: 'works', progress: null},
  {id: 'lfm2-8b', name: 'LFM2 8B', repo: 'LiquidAI/LFM2-8B-A1B-GGUF', quant: 'Q4_K_M', sizeBytes: 5.1 * 1024 ** 3, contextSize: 16384, status: 'stopped', error: null, toolCalls: 'unknown', progress: null},
  {id: 'gpt-oss-20b', name: 'GPT-OSS 20B', repo: 'unsloth/gpt-oss-20b-GGUF', quant: 'Q4_K_M', sizeBytes: 11.7 * 1024 ** 3, contextSize: 32768, status: 'downloading', error: null, toolCalls: 'unknown', progress: {phase: 'downloading', bytes: 4.9 * 1024 ** 3, total: 11.7 * 1024 ** 3, bytesPerSec: 18_000_000, etaSec: 380, file: 'gpt-oss-20b-Q4_K_M.gguf'}},
  {id: 'glm-4-7-flash', name: 'GLM 4.7 Flash', repo: 'unsloth/GLM-4.7-Flash-GGUF', quant: 'Q4_K_M', sizeBytes: 17.2 * 1024 ** 3, contextSize: 32768, status: 'error', error: 'Не хватает памяти: нужно около 22 ГБ, доступно 14 ГБ.', toolCalls: 'unknown', progress: null},
];
let pluginOff = false;
const PLUGINS = (): Row[] => [
  {name: 'superpowers', version: '5.1.0', description: 'Набор навыков для планирования, отладки и ревью. Подсказывает агенту порядок работы: сначала вопросы и план, потом код, затем проверка. Включает мозговой штурм, разбор ошибок, запросы на ревью и работу с ветками. Длинное описание нужно, чтобы проверить сворачивание текста в шесть строк и кнопку «Показать полностью» на узком экране.', path: '/plugins/superpowers', source: 'superpowers:market', marketplace: 'market', homepage: 'https://example.invalid/superpowers', isDisabled: pluginOff,
    variables: [{name: 'GITHUB_TOKEN', set: true}, {name: 'LINEAR_API_KEY', set: false}],
    components: {commands: [{name: 'plan', description: 'Составить план работ'}], skills: [{name: 'brainstorming', description: 'Помогает прийти к решению через вопросы'}, {name: 'debugging', description: 'Разбор ошибок по шагам'}, {name: 'review', description: 'Запрос на ревью'}], agents: [{name: 'code-architect', description: 'Проектирует архитектуру'}], mcpServers: ['superpowers', 'extra-tools']}},
  {name: 'docs-kit', version: '1.2.0', description: 'Шаблоны документов', path: '/plugins/docs', source: 'docs-kit:market', marketplace: 'market', isDisabled: false, components: {commands: [{name: 'doc'}], skills: [], agents: [], mcpServers: []}},
  {name: 'git-tools', version: '0.9.3', description: 'Команды для работы с ветками', path: '/plugins/git', source: 'git-tools:market', marketplace: 'market', isDisabled: true, components: {commands: [{name: 'branch'}, {name: 'merge'}], skills: [{name: 'git-flow'}], agents: [], mcpServers: []}},
  {name: 'empty-pack', version: '0.1.0', path: '/plugins/empty', source: 'empty-pack:market', marketplace: 'market', isDisabled: false, components: {commands: [], skills: [], agents: [], mcpServers: []}},
];
let installExists = /exists/.test(screen);
let rules: Row = {scope: /projects/.test(screen) ? 'projects' : 'global', projects: /projects/.test(screen) ? [P1] : [], auth: /projects/.test(screen) ? 'per-project' : 'shared'};
const credentials = () => /projects/.test(screen) ? [{projectPath: P1, oauth: false, keys: {Authorization: '••••1a2b'}}] : [];
const oauthState = () => /oauth-error/.test(screen) ? {status: 'error', error: 'Сервер входа отклонил запрос'} : {status: 'pending'};
let approved = false;

export const extensionHandlers: Record<string, Handler> = {
  'providerConnect.overview': () => {
    need('settings');
    const none = /models-none/.test(screen), kimiMissing = /install/.test(screen);
    return {claude: {connected: !none, via: 'subscription', accountName: 'Max', accountCount: 2, hasSubscription: true, customModel: null},
      cursor: {connected: false, cliInstalled: false, installRecipes: [{id: 'curl', label: 'Скрипт установки', shell: 'curl https://cursor.example.invalid/install | bash', via: 'script'}], manualInstall: null},
      kimi: {installed: !kimiMissing, loggedIn: false, available: false, apiKey: null, defaults: {model: 'kimi-k2', baseUrl: 'https://api.example.invalid/v1'}, installRecipes: [{id: 'uv', label: 'uv tool install', shell: 'uv tool install kimi-cli', via: 'uv'}], manualInstall: null},
      openRouter: {connected: false, model: null}, sharedCustomModelSlot: null,
      customAgents: acp.map(agent => ({...agent, installRecipes: agent.installed ? [] : [{id: 'brew', label: 'brew install', shell: 'brew install block-goose-cli', via: 'brew'}], manualInstall: null}))};
  },
  'providerConnect.startClaudeLogin': startSession(claudeSession), 'providerConnect.startCodexDeviceLogin': startSession(codexSession),
  'providerConnect.startKimiLogin': startSession(() => session('kimi-login', {providerKey: 'kimi', urls: ['https://auth.example.invalid/kimi'], deviceCode: 'KIMI-5821'})),
  'providerConnect.startInstall': startSession(() => session('install', {providerKey: 'kimi', output: 'Downloading kimi-cli…'})),
  'providerConnect.startAgentTerminalLogin': startSession(() => session('agent-login', {providerKey: 'acp:gemini', urls: ['https://accounts.example.invalid/device'], deviceCode: 'GEM-4417'})),
  'providerConnect.getSession': getSession, 'providerConnect.latestSession': () => /login-resume/.test(screen) ? claudeSession() : null,
  'providerConnect.sendInput': () => ({sent: true}), 'providerConnect.cancelSession': () => ({cancelled: true}),
  'providerConnect.probeAgent': () => ({ok: true, authenticated: /acp-gemini/.test(screen) ? false : true, agentName: 'Kimi', agentVersion: '1.4', authMethods: [{id: 'login', name: 'Вход в браузере', description: null, terminal: {command: 'kimi', args: ['login']}}], models: [{modelId: 'a', name: 'K2'}, {modelId: 'b', name: 'K2 Turbo'}, {modelId: 'c', name: 'K1.5'}, {modelId: 'd', name: 'Mini'}], error: null}),
  'providerConnect.authenticateAgent': () => ({ok: true}),
  'models.catalog': () => ({providers: [{id: 'claude-code', label: 'Claude Code', available: true, reason: null, purposes: ['hub', 'tasks'], models: [{id: 'claude-opus-4-1', name: 'Claude Opus 4.1', blurb: '', variants: {}}, {id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', blurb: '', variants: {}}]}, {id: 'codex', label: 'Codex', available: true, reason: null, purposes: ['hub'], models: [{id: 'gpt-5-codex', name: 'GPT-5 Codex', blurb: '', variants: {}}]}, {id: 'kimi', label: 'Kimi', available: false, reason: 'Нужен вход', purposes: ['hub'], models: []}, {id: 'cursor', label: 'Cursor', available: false, reason: 'Не установлен', purposes: ['hub'], models: []}]}),
  'openaiCompatible.list': () => /endpoint-empty/.test(screen) ? [] : endpoints,
  'openaiCompatible.models': () => ({models: /endpoint-none/.test(screen) ? [] : NEW_MODELS, source: 'remote', ...(/endpoint-warning/.test(screen) ? {warning: 'Сервер не отдал список моделей, показаны сохранённые'} : {})}),
  'openaiCompatible.save': i => {need('settings'); const found = endpoints.find(item => item.id === i.id); const next = {...(found ?? {id: `openai:${String(i.name).toLowerCase().replace(/\W+/g, '-')}`, hasApiKey: false, models: [], defaultModel: null}), ...i, hasApiKey: !!i.apiKey || !!found?.hasApiKey}; if (!found) endpoints.push(next); else Object.assign(found, next); return next;},
  'openaiCompatible.remove': i => {need('settings'); const at = endpoints.findIndex(item => item.id === i.id); if (at >= 0) endpoints.splice(at, 1); return {success: true};},
  'acpAgents.list': () => {need('settings'); return /acp-empty/.test(screen) ? [] : acp;},
  'acpAgents.templates': () => TEMPLATES,
  'acpAgents.capabilities': () => [{id: 'kimi', toolCalling: 'tools'}, {id: 'gemini', toolCalling: 'unknown'}],
  'acpAgents.create': i => {need('settings'); const row = {id: String(i.label).toLowerCase().replace(/\W+/g, '-'), providerId: `acp:${String(i.label).toLowerCase()}`, ...i, envKeys: Object.keys(i.env ?? {}), installed: true, available: false, detail: null}; acp.push(row); return row;},
  'acpAgents.update': i => {need('settings'); return {...i.agent, id: i.id};}, 'acpAgents.delete': i => {need('settings'); const at = acp.findIndex(item => item.id === i.id); if (at >= 0) acp.splice(at, 1); return {deleted: true};},
  'limits.overview': () => {if (/limits-error/.test(screen)) throw new ApiError('RPC_ERROR'); return /limits-empty/.test(screen) ? {at: now(), providers: []} : limits();},
  'limits.refresh': () => limits(),
  'skills.list': i => {need('settings'); const list = /skills-empty/.test(screen) ? [] : SKILLS; return i?.cwd ? list : list.filter(item => item.source !== 'project');},
  'commands.list': i => /skills-empty/.test(screen) ? [] : i?.projectPath ? COMMANDS : COMMANDS.filter(item => item.source !== 'project'),
  'superpowers.status': () => ({installed: true, path: '/home/gora/.claude/skills/superpowers', updatedAt: '2026-11-12T10:00:00+00:00'}), 'superpowers.update': () => ({success: true, action: 'updated', message: 'ok'}),
  'skills.create': i => {need('settings'); SKILLS.push({...i, source: i.source, path: `/home/gora/.claude/skills/${i.name}/SKILL.md`}); return {name: i.name, path: `/home/gora/.claude/skills/${i.name}/SKILL.md`, source: i.source};},
  'skills.update': () => {need('settings'); return {success: true};}, 'skills.delete': () => {need('settings'); return {success: true};},
  'skills.installFromUrl': i => {need('settings'); if (installExists && !i.replace) return {status: 'exists', name: 'review', path: '/x'}; return {status: 'installed', name: i.name || 'review', description: '', path: '/home/gora/.claude/skills/review/SKILL.md'};},
  'commands.create': () => ({}), 'commands.update': () => ({}), 'commands.delete': () => ({}),
  'agents.list': i => /agents-empty/.test(screen) ? [] : i?.cwd ? AGENTS : AGENTS.filter(item => item.source !== 'project'),
  'agents.create': () => ({}), 'agents.update': () => ({}), 'agents.delete': () => ({}),
  'plugins.catalog': () => {need('settings'); if (/plugins-nocatalog/.test(screen)) throw new ApiError('PROCEDURE_MISSING'); return {generatedAt: '2026-11-20', marketplaceCommit: sha(7), items: CATALOG_ENTRIES.map(entry => ({entry}))};},
  'plugins.catalogStatus': () => {need('settings'); if (/plugins-nocatalog/.test(screen)) throw new ApiError('PROCEDURE_MISSING'); return catalogStatus();},
  'plugins.catalogInstall': () => {need('settings'); return {started: true};}, 'plugins.catalogRemove': () => {need('settings'); return {started: true};},
  'plugins.setVariable': () => {need('settings'); return {ok: true};}, 'plugins.clearVariable': () => {need('settings'); return {ok: true};},
  'localModels.list': () => {need('settings'); if (/local-models-old/.test(screen)) throw new ApiError('PROCEDURE_MISSING'); return {models: LOCAL_MODELS(), manual: []};},
  'localModels.installing': () => [{id: 'gpt-oss-20b', name: 'GPT-OSS 20B', progress: {phase: 'downloading', bytes: 4.9 * 1024 ** 3, total: 11.7 * 1024 ** 3, bytesPerSec: 18_000_000, etaSec: 380}}],
  'localModels.resources': () => ({ramTotalBytes: 64 * 1024 ** 3, ramAvailableBytes: 31.4 * 1024 ** 3, diskFreeBytes: 412 * 1024 ** 3, modelsDiskBytes: 52.6 * 1024 ** 3, cpuCount: 16, defaultThreads: 12, bandwidthGBps: 40, modelsDir: '/srv/models'}),
  'localModels.start': () => {need('settings'); return {ok: true};}, 'localModels.stop': () => {need('settings'); return {ok: true};},
  'plugins.list': () => {need('settings'); return /plugins-empty/.test(screen) ? [] : PLUGINS();},
  'claudeSettings.setPluginEnabled': i => {need('settings'); if (/plugins-fail/.test(screen)) throw new ApiError('RPC_ERROR'); pluginOff = !i.enabled; return {ok: true};},
  'claudeSettings.approvePluginMcpServer': () => {need('settings'); approved = true; return {success: true};}, 'claudeSettings.revokePluginMcpServer': () => ({success: true}), 'claudeSettings.revokeAllPluginMcpServers': () => ({success: true}),
  'mcpPolicy.get': () => {need('settings'); return {policy: rules, stored: true, credentials: credentials()};},
  'mcpPolicy.setPolicy': i => {need('settings'); rules = i.policy; return {policy: rules, stored: true, credentials: credentials()};},
  'mcpPolicy.setProjectKeys': () => ({policy: rules, stored: true, credentials: credentials()}), 'mcpPolicy.clearProjectCredential': () => ({policy: rules, stored: true, credentials: []}),
  'claude.beginMcpOAuth': () => {need('settings'); if (/oauth-begin-fail/.test(screen)) return {success: false, error: 'Адрес сервера не задан'}; return {success: true, authUrl: 'https://mcp.example.invalid/linear/authorize?client=gora', state: 'state-1'};},
  'claude.completeMcpOAuth': () => ({accepted: true}), 'claude.getMcpOAuthFlow': oauthState,
};
void installExists; void approved;
