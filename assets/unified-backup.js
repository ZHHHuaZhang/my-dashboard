/**
 * 统一备份中心（Gitee 单仓库多文件）
 * ------------------------------------------------------------
 * 所有控制台共用一个 Gitee 私有仓库，每个控制台对应一个独立 JSON 文件：
 *   investment.json          智投精算看板
 *   dividend.json            股息自由之路
 *   finance.json             个人资金统计
 *   ledger.json              日常记账工作台（交易 / 分类 / 账户 / 预算）
 *   items.json               物品管理系统
 *   compass.json             日照罗盘（无持久化数据，仅占位）
 *
 * 文件统一格式：
 * {
 *   "app": "my-dashboard",
 *   "schemaVersion": 1,
 *   "console": "dividend",
 *   "name": "股息自由之路",
 *   "exportedAt": "2027-01-01T00:00:00.000Z",
 *   "data": { ... }
 * }
 *
 * 说明：
 * - 令牌只保存在本机 localStorage 的共享配置中，绝不写入备份文件。
 * - 股息状态中的 giteeToken / giteeUser / giteeRepo 在导出时会被剔除。
 * - 恢复列表类数据时按 id 合并（新记录加入，同 id 保留本机），与 CloudSync.mergeExternal 行为一致。
 */
(function (global) {
    'use strict';

    var CONFIG_KEY = '__unified_backup_config_v1';
    var META_KEY = '__unified_backup_meta_v1';
    var DEFAULT_REPO = 'my-dashboard-data';
    var APP_ID = 'my-dashboard';
    var SCHEMA_VERSION = 1;
    var GITEE_API = 'https://gitee.com/api/v5';
    var ONLINE_URL = 'https://zhhhuazhang.github.io/my-dashboard/';

    /**
     * 是否为本地测试地址（file://、localhost、127.0.0.1、局域网私有 IP、*.local 等）。
     * 本地地址只允许从总仓库恢复，禁止备份/创建仓库，避免本地测试数据覆盖线上真实数据。
     */
    function isLocalEnvironment() {
        try {
            var loc = null;
            try { loc = global.location; } catch (e) { }
            if (!loc && typeof location !== 'undefined') loc = location;
            if (!loc) return true;
            var protocol = String(loc.protocol || '').toLowerCase();
            if (protocol === 'file:' || protocol === 'blob:' || protocol === 'data:') return true;
            var host = String(loc.hostname || '').toLowerCase();
            if (!host) return true;
            if (host === 'localhost' || /^127\./.test(host) || host === '::1' || host === '[::1]' ||
                host === '0.0.0.0' || host === 'host.docker.internal') return true;
            if (host.slice(-10) === '.localhost' || host.slice(-6) === '.local') return true;
            if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
            if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return true;
            return false;
        } catch (e) {
            return true;
        }
    }
    function backupBlockedError() {
        return new Error('本地地址禁止备份到 Gitee 总仓库（仅允许从总仓库恢复）。请使用线上地址 ' + ONLINE_URL + ' 进行备份。');
    }
    function assertBackupAllowed() {
        if (isLocalEnvironment()) throw backupBlockedError();
    }

    var CONSOLES = {
        investment: { key: 'investment', label: '智投精算看板', file: 'investment.json', module: 'portfolio' },
        dividend: { key: 'dividend', label: '股息自由之路', file: 'dividend.json', module: 'dividend' },
        finance: { key: 'finance', label: '个人资金统计', file: 'finance.json', module: 'finance' },
        ledger: { key: 'ledger', label: '日常记账工作台', file: 'ledger.json', module: 'ledger' },
        items: { key: 'items', label: '物品管理系统', file: 'items.json', module: 'items' },
        compass: { key: 'compass', label: '日照罗盘', file: 'compass.json', module: null, note: '无持久化数据' }
    };
    var ORDER = ['investment', 'dividend', 'finance', 'ledger', 'items', 'compass'];
    var LEGACY_CONFIG_KEYS = [
        'gitee_config',
        'fund_tracker_gitee_config',
        'ledger_workbench_gitee_config',
        'item_management_gitee_config'
    ];
    var DIVIDEND_STATE_KEY = 'dividend_freedom_state_v5_gitee';

    function safeParse(str) {
        try { return JSON.parse(str); } catch (e) { return null; }
    }
    function readJSON(key) {
        try { return safeParse(localStorage.getItem(key)); } catch (e) { return null; }
    }
    function hasKey(key) {
        try { return localStorage.getItem(key) !== null; } catch (e) { return false; }
    }
    function normalizeConfig(cfg) {
        cfg = cfg || {};
        return {
            provider: 'gitee',
            token: String(cfg.token || '').trim(),
            user: String(cfg.user || '').trim(),
            repo: String(cfg.repo || '').trim() || DEFAULT_REPO
        };
    }
    function readLegacyConfig() {
        var out = { token: '', user: '' };
        for (var i = 0; i < LEGACY_CONFIG_KEYS.length; i++) {
            var cfg = readJSON(LEGACY_CONFIG_KEYS[i]);
            if (cfg && cfg.token && cfg.user) {
                out.token = String(cfg.token).trim();
                out.user = String(cfg.user).trim();
                return out;
            }
            if (cfg && !out.user && cfg.user) out.user = String(cfg.user).trim();
        }
        var st = readJSON(DIVIDEND_STATE_KEY);
        if (st && st.giteeToken && !out.token) out.token = String(st.giteeToken).trim();
        if (st && st.giteeUser && !out.user) out.user = String(st.giteeUser).trim();
        return out;
    }
    function getConfig() {
        var saved = readJSON(CONFIG_KEY) || {};
        var cfg = normalizeConfig(saved);
        if (!saved.token || !saved.user) {
            var legacy = readLegacyConfig();
            if (!cfg.token && legacy.token) cfg.token = legacy.token;
            if (!cfg.user && legacy.user) cfg.user = legacy.user;
        }
        return cfg;
    }
    function saveConfig(cfg) {
        var next = normalizeConfig(cfg);
        try { localStorage.setItem(CONFIG_KEY, JSON.stringify(next)); } catch (e) { }
        return next;
    }
    function getMeta() {
        var m = readJSON(META_KEY) || {};
        if (!m.lastUpload) m.lastUpload = {};
        if (!m.lastRestore) m.lastRestore = {};
        return m;
    }
    function saveMeta(meta) {
        try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch (e) { }
    }

    // ---------- 各控制台数据读写 ----------
    function stripDividendSecrets(state) {
        var copy = JSON.parse(JSON.stringify(state || {}));
        delete copy.giteeToken;
        delete copy.giteeUser;
        delete copy.giteeRepo;
        return copy;
    }

    function getData(key) {
        var raw, arr, catsRaw, cats, accounts, tx, budgetRaw;
        switch (key) {
            case 'investment':
                arr = readJSON('portfolio_items_v2');
                if (!Array.isArray(arr)) return null;
                return { items: arr };
            case 'dividend':
                raw = readJSON(DIVIDEND_STATE_KEY);
                if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
                return stripDividendSecrets(raw);
            case 'finance':
                arr = readJSON('fund_tracker_records_v1');
                if (!Array.isArray(arr)) return null;
                return { records: arr };
            case 'ledger':
                tx = readJSON('ledger_workbench_transactions_v1');
                catsRaw = readJSON('ledger_workbench_categories_v1');
                if (!Array.isArray(tx) && !catsRaw) return null;
                cats = {};
                accounts = [];
                if (catsRaw && typeof catsRaw === 'object') {
                    cats = Object.assign({}, catsRaw);
                    accounts = Array.isArray(cats.accounts) ? cats.accounts : [];
                    delete cats.accounts;
                }
                try { budgetRaw = localStorage.getItem('__ledger_monthly_budget'); } catch (e) { budgetRaw = null; }
                return {
                    transactions: Array.isArray(tx) ? tx : [],
                    categories: cats,
                    accounts: accounts,
                    monthlyBudget: Number(budgetRaw) || 0
                };
            case 'items':
                arr = readJSON('item_management_data_v1');
                if (!Array.isArray(arr)) return null;
                return { items: arr };
            case 'compass':
                return {};
            default:
                return null;
        }
    }

    function mergeList(localList, incomingList) {
        var out = [], seen = {}, added = 0;
        (Array.isArray(localList) ? localList : []).forEach(function (it) {
            if (!it) return;
            if (it.id !== undefined && it.id !== null) {
                var id = String(it.id);
                if (seen[id]) return;
                seen[id] = true;
            }
            out.push(it);
        });
        (Array.isArray(incomingList) ? incomingList : []).forEach(function (it) {
            if (!it || it.id === undefined || it.id === null) return;
            var id2 = String(it.id);
            if (!seen[id2]) {
                seen[id2] = true;
                out.push(it);
                added++;
            }
        });
        return { list: out, added: added };
    }

    function mergeData(key, incoming) {
        var local = getData(key);
        switch (key) {
            case 'investment':
            case 'items': {
                var m1 = mergeList(local && local.items, incoming && incoming.items);
                return { data: { items: m1.list }, added: m1.added };
            }
            case 'finance': {
                var m2 = mergeList(local && local.records, incoming && incoming.records);
                return { data: { records: m2.list }, added: m2.added };
            }
            case 'ledger': {
                var m3 = mergeList(local && local.transactions, incoming && incoming.transactions);
                var cats = (incoming && incoming.categories && typeof incoming.categories === 'object')
                    ? incoming.categories
                    : ((local && local.categories) || {});
                var accs = (incoming && Array.isArray(incoming.accounts))
                    ? incoming.accounts
                    : ((local && local.accounts) || []);
                var budget = (incoming && typeof incoming.monthlyBudget === 'number')
                    ? incoming.monthlyBudget
                    : ((local && typeof local.monthlyBudget === 'number') ? local.monthlyBudget : 0);
                return {
                    data: { transactions: m3.list, categories: cats, accounts: accs, monthlyBudget: budget },
                    added: m3.added
                };
            }
            case 'dividend':
                return { data: stripDividendSecrets(incoming || {}), added: 0 };
            case 'compass':
                return { data: {}, added: 0 };
            default:
                throw new Error('未知控制台：' + key);
        }
    }

    function writeData(key, data) {
        data = data || {};
        switch (key) {
            case 'investment':
                if (!Array.isArray(data.items)) throw new Error('智投精算备份格式异常：缺少 items 数组');
                localStorage.setItem('portfolio_items_v2', JSON.stringify(data.items));
                return;
            case 'dividend':
                if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('股息自由之路备份格式异常');
                localStorage.setItem(DIVIDEND_STATE_KEY, JSON.stringify(stripDividendSecrets(data)));
                return;
            case 'finance':
                if (!Array.isArray(data.records)) throw new Error('个人资金统计备份格式异常：缺少 records 数组');
                localStorage.setItem('fund_tracker_records_v1', JSON.stringify(data.records));
                return;
            case 'ledger':
                if (!Array.isArray(data.transactions)) throw new Error('日常记账备份格式异常：缺少 transactions 数组');
                localStorage.setItem('ledger_workbench_transactions_v1', JSON.stringify(data.transactions));
                var cats = Object.assign({}, data.categories || {});
                cats.accounts = Array.isArray(data.accounts) ? data.accounts : [];
                localStorage.setItem('ledger_workbench_categories_v1', JSON.stringify(cats));
                try { localStorage.setItem('__ledger_monthly_budget', String(Number(data.monthlyBudget) || 0)); } catch (e) { }
                return;
            case 'items':
                if (!Array.isArray(data.items)) throw new Error('物品管理备份格式异常：缺少 items 数组');
                localStorage.setItem('item_management_data_v1', JSON.stringify(data.items));
                return;
            case 'compass':
                return;
            default:
                throw new Error('未知控制台：' + key);
        }
    }

    // ---------- 备份文件格式 ----------
    function buildEnvelope(key, data) {
        var def = CONSOLES[key];
        if (!def) throw new Error('未知控制台：' + key);
        var cleanData = key === 'dividend' ? stripDividendSecrets(data) : data;
        return {
            app: APP_ID,
            schemaVersion: SCHEMA_VERSION,
            console: key,
            name: def.label,
            exportedAt: new Date().toISOString(),
            data: cleanData
        };
    }

    function parseEnvelope(key, parsed) {
        if (parsed && parsed.app === APP_ID && parsed.data !== undefined) {
            return { data: parsed.data, exportedAt: parsed.exportedAt || null, legacy: false };
        }
        // 兼容各控制台旧版 Gitee 备份格式
        var legacyData = null;
        switch (key) {
            case 'investment':
                if (Array.isArray(parsed)) legacyData = { items: parsed };
                else if (parsed && Array.isArray(parsed.items)) legacyData = { items: parsed.items };
                break;
            case 'finance':
                if (parsed && Array.isArray(parsed.records)) legacyData = { records: parsed.records };
                break;
            case 'items':
                if (Array.isArray(parsed)) legacyData = { items: parsed };
                else if (parsed && Array.isArray(parsed.items)) legacyData = { items: parsed.items };
                break;
            case 'ledger':
                if (parsed && Array.isArray(parsed.transactions)) {
                    legacyData = {
                        transactions: parsed.transactions,
                        categories: parsed.categories || {},
                        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
                        monthlyBudget: typeof parsed.monthlyBudget === 'number' ? parsed.monthlyBudget : 0
                    };
                }
                break;
            case 'dividend':
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) legacyData = parsed;
                break;
            case 'compass':
                if (parsed && typeof parsed === 'object') legacyData = {};
                break;
        }
        if (legacyData === null) throw new Error('备份文件格式不正确，无法解析');
        return { data: legacyData, exportedAt: parsed && parsed.exportedAt || null, legacy: true };
    }

    // ---------- Gitee API ----------
    function assertConfig(cfg) {
        if (!cfg.token || !cfg.user || !cfg.repo) {
            throw new Error('请填写完整的 Gitee 令牌、用户名和总仓库名');
        }
    }
    function repoUrl(cfg) {
        return GITEE_API + '/repos/' + encodeURIComponent(cfg.user) + '/' + encodeURIComponent(cfg.repo);
    }
    function contentUrl(cfg, path) {
        return repoUrl(cfg) + '/contents/' + String(path).split('/').map(encodeURIComponent).join('/');
    }
    async function readJsonResponse(res) {
        try { return await res.json(); } catch (e) { return null; }
    }
    function errorMessage(body, res, fallback) {
        return (body && (body.message || body.error || body.error_description)) || (fallback + '（HTTP ' + res.status + '）');
    }
    async function getRemoteFileInfo(cfg, path) {
        var res;
        try {
            res = await fetch(contentUrl(cfg, path) + '?access_token=' + encodeURIComponent(cfg.token));
        } catch (e) {
            throw new Error('连接 Gitee 失败，请检查网络');
        }
        if (res.status === 404) return null;
        var body = await readJsonResponse(res);
        if (!res.ok) throw new Error(errorMessage(body, res, '读取云端文件失败'));
        return body;
    }
    function encodeUnicodeBase64(str) {
        return btoa(encodeURIComponent(str).replace(/%([0-9A-F]{2})/g, function (m, p1) {
            return String.fromCharCode('0x' + p1);
        }));
    }
    function decodeUnicodeBase64(content) {
        var bin = atob(String(content || '').replace(/\s/g, ''));
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
        return decodeURIComponent(Array.prototype.map.call(bin, function (c) {
            return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
        }).join(''));
    }
    async function putConsoleFile(cfg, def, envelope) {
        var info = await getRemoteFileInfo(cfg, def.file);
        var method = info && info.sha ? 'PUT' : 'POST';
        var bodyData = {
            access_token: cfg.token,
            content: encodeUnicodeBase64(JSON.stringify(envelope, null, 2)),
            message: 'Backup ' + def.key + ' data from my-dashboard (' + envelope.exportedAt + ')'
        };
        if (info && info.sha) bodyData.sha = info.sha;
        var res;
        try {
            res = await fetch(contentUrl(cfg, def.file), {
                method: method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(bodyData)
            });
        } catch (e) {
            throw new Error('连接 Gitee 失败，请检查网络');
        }
        var body = await readJsonResponse(res);
        if (!res.ok) throw new Error(errorMessage(body, res, '上传备份失败'));
        return body;
    }

    async function ensureRepo(cfg) {
        assertBackupAllowed();
        cfg = normalizeConfig(cfg || getConfig());
        assertConfig(cfg);
        var res;
        try {
            res = await fetch(repoUrl(cfg) + '?access_token=' + encodeURIComponent(cfg.token));
        } catch (e) {
            throw new Error('连接 Gitee 失败，请检查网络');
        }
        if (res.ok) return { created: false, repo: cfg.repo };
        if (res.status !== 404) {
            var body = await readJsonResponse(res);
            throw new Error(errorMessage(body, res, '检查仓库失败'));
        }
        var createRes;
        try {
            createRes = await fetch(GITEE_API + '/user/repos', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    access_token: cfg.token,
                    name: cfg.repo,
                    description: 'my-dashboard 统一数据备份仓库',
                    private: true,
                    auto_init: true,
                    has_issues: false,
                    has_wiki: false,
                    has_downloads: true
                })
            });
        } catch (e) {
            throw new Error('连接 Gitee 失败，请检查网络');
        }
        var createBody = await readJsonResponse(createRes);
        if (!createRes.ok) throw new Error(errorMessage(createBody, createRes, '创建仓库失败'));
        return { created: true, repo: cfg.repo };
    }

    // ---------- 对外操作 ----------
    async function fetchConsole(key, cfg) {
        var def = CONSOLES[key];
        if (!def) throw new Error('未知控制台：' + key);
        cfg = normalizeConfig(cfg || getConfig());
        assertConfig(cfg);
        var info = await getRemoteFileInfo(cfg, def.file);
        if (!info) throw new Error('云端未找到 ' + def.file);
        var parsed = JSON.parse(decodeUnicodeBase64(info.content));
        var env = parseEnvelope(key, parsed);
        return {
            consoleKey: key,
            file: def.file,
            data: env.data,
            exportedAt: env.exportedAt,
            legacy: env.legacy
        };
    }

    async function pushConsole(key, cfg, dataOverride) {
        assertBackupAllowed();
        var def = CONSOLES[key];
        if (!def) throw new Error('未知控制台：' + key);
        cfg = normalizeConfig(cfg || getConfig());
        assertConfig(cfg);
        var data = arguments.length >= 3 && dataOverride !== undefined ? dataOverride : getData(key);
        if (data === null || data === undefined) throw new Error('本机暂无可备份的「' + def.label + '」数据');
        var envelope = buildEnvelope(key, data);
        await putConsoleFile(cfg, def, envelope);
        var meta = getMeta();
        meta.lastUpload[key] = envelope.exportedAt;
        saveMeta(meta);
        return { consoleKey: key, file: def.file, exportedAt: envelope.exportedAt };
    }

    async function restoreConsole(key, cfg, opts) {
        opts = opts || {};
        var fetched = await fetchConsole(key, cfg);
        var result = opts.merge === false
            ? { data: fetched.data, added: 0 }
            : mergeData(key, fetched.data);
        writeData(key, result.data);
        var meta = getMeta();
        meta.lastRestore[key] = new Date().toISOString();
        saveMeta(meta);
        return {
            consoleKey: key,
            file: fetched.file,
            exportedAt: fetched.exportedAt,
            added: result.added,
            data: result.data
        };
    }

    async function backupAll(cfg) {
        assertBackupAllowed();
        cfg = normalizeConfig(cfg || getConfig());
        assertConfig(cfg);
        var results = [], skipped = [], errors = [];
        for (var i = 0; i < ORDER.length; i++) {
            var key = ORDER[i];
            var data = getData(key);
            if (data === null) { skipped.push(key); continue; }
            try {
                var r = await pushConsole(key, cfg, data);
                results.push(r);
            } catch (e) {
                errors.push({ consoleKey: key, file: CONSOLES[key].file, message: e.message || String(e) });
            }
        }
        return { results: results, skipped: skipped, errors: errors };
    }

    async function restoreAll(cfg, opts) {
        cfg = normalizeConfig(cfg || getConfig());
        assertConfig(cfg);
        var results = [], errors = [];
        for (var i = 0; i < ORDER.length; i++) {
            var key = ORDER[i];
            try {
                var r = await restoreConsole(key, cfg, opts);
                results.push(r);
            } catch (e) {
                errors.push({ consoleKey: key, file: CONSOLES[key].file, message: e.message || String(e) });
            }
        }
        return { results: results, errors: errors };
    }

    global.UnifiedBackup = {
        APP_ID: APP_ID,
        SCHEMA_VERSION: SCHEMA_VERSION,
        DEFAULT_REPO: DEFAULT_REPO,
        ONLINE_URL: ONLINE_URL,
        isLocalEnvironment: isLocalEnvironment,
        isBackupAllowed: function () { return !isLocalEnvironment(); },
        consoles: CONSOLES,
        order: ORDER.slice(),
        consoleList: function () {
            return ORDER.map(function (k) {
                return {
                    key: CONSOLES[k].key,
                    label: CONSOLES[k].label,
                    file: CONSOLES[k].file,
                    module: CONSOLES[k].module,
                    note: CONSOLES[k].note || ''
                };
            });
        },
        getConfig: getConfig,
        saveConfig: saveConfig,
        getMeta: getMeta,
        getData: getData,
        writeData: writeData,
        mergeData: mergeData,
        buildEnvelope: buildEnvelope,
        parseEnvelope: parseEnvelope,
        ensureRepo: ensureRepo,
        fetchConsole: fetchConsole,
        pushConsole: pushConsole,
        restoreConsole: restoreConsole,
        backupAll: backupAll,
        restoreAll: restoreAll,
        hasLocalData: function (key) { return getData(key) !== null; }
    };
})(window);
