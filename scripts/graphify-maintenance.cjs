const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isDeepStrictEqual: equal } = require('node:util');

const GRAPH_DIR = 'graphify-out';
const GRAPH = `${GRAPH_DIR}/graph.json`;
const LOCAL_FILES = new Set([
    `${GRAPH_DIR}/.graphify_build_state.json`,
    `${GRAPH_DIR}/.graphify_labels.json.sig`,
    `${GRAPH_DIR}/.graphify_labels.pending.json`,
    `${GRAPH_DIR}/diagnostics.json`,
    `${GRAPH_DIR}/manifest.json`,
]);
const SHARED_JSON = new Set([
    `${GRAPH_DIR}/.graphify_build.json`,
    `${GRAPH_DIR}/.graphify_labels.json`,
    `${GRAPH_DIR}/.graphify_learning.json`,
    `${GRAPH_DIR}/coverage.json`,
    GRAPH,
]);
const REPORTS = new Set([`${GRAPH_DIR}/GRAPH_REPORT.md`, `${GRAPH_DIR}/graph.html`]);
const MANAGED = new Set([...LOCAL_FILES, ...SHARED_JSON, ...REPORTS]);
const DERIVED_FIELDS = new Set(['community', 'community_name', 'norm_label']);
const MISSING = Symbol('missing');
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const clone = (value) => (value === MISSING ? MISSING : structuredClone(value));
const keys = (...values) => [...new Set(values.flatMap((value) => Object.keys(value)))].sort();
const at = (value, key) => (Object.hasOwn(value, key) ? value[key] : MISSING);

class MaintenanceError extends Error {}

function readJson(content, label) {
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(content));
        // JSON.parse rejects malformed syntax; this pass catches keys it would silently replace.
        const containers = [];
        const tokens = /"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|[^\s{}\[\],:]+/g;
        for (const match of text.matchAll(tokens)) {
            const token = match[0];
            const current = containers.at(-1);
            if (token.startsWith('"') && current?.expectKey) {
                const key = JSON.parse(token);
                if (current.keys.has(key)) throw new Error(`Duplicate JSON key: ${key}`);
                current.keys.add(key);
                current.expectKey = false;
            } else if (token === '{' || token === '[') {
                containers.push(token === '{' ? { keys: new Set(), expectKey: true } : {});
            } else if (token === '}' || token === ']') {
                containers.pop();
            } else if (token === ',' && current?.keys) {
                current.expectKey = true;
            }
        }
        return JSON.parse(text, (_key, value) => {
            if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite JSON value');
            return value;
        });
    } catch (error) {
        throw new MaintenanceError(`Invalid JSON in ${label}: ${error.message}`);
    }
}

function sortedValue(value) {
    if (Array.isArray(value)) return value.map(sortedValue);
    if (object(value))
        return Object.fromEntries(
            Object.keys(value)
                .sort()
                .map((key) => [key, sortedValue(value[key])]),
        );
    if (typeof value === 'number' && !Number.isFinite(value)) throw new MaintenanceError('Non-finite JSON value');
    return value;
}

const jsonKey = (value) => JSON.stringify(sortedValue(value));

function graphParts(data) {
    if (!object(data) || !Array.isArray(data.nodes)) throw new MaintenanceError('Graph must contain a nodes array');
    if (Object.hasOwn(data, 'links') && Object.hasOwn(data, 'edges')) {
        throw new MaintenanceError('Graph contains both links and edges arrays');
    }
    const edges = Object.hasOwn(data, 'links') ? data.links : Object.hasOwn(data, 'edges') ? data.edges : [];
    const hyperedges = Object.hasOwn(data, 'hyperedges') ? data.hyperedges : [];
    if (!Array.isArray(edges) || !Array.isArray(hyperedges)) {
        throw new MaintenanceError('Graph edges and hyperedges must be arrays');
    }
    if (data.nodes.some((node) => !object(node) || typeof node.id !== 'string' || !node.id)) {
        throw new MaintenanceError('Graph nodes must have nonempty string IDs');
    }
    if (edges.some((edge) => !object(edge))) throw new MaintenanceError('Graph edges must be objects');
    if (hyperedges.some((edge) => !object(edge) || typeof edge.id !== 'string')) {
        throw new MaintenanceError('Hyperedges must have string IDs');
    }
    return [data.nodes, edges, hyperedges];
}

function edgeKey(item) {
    if (!Object.hasOwn(item, 'source') || !Object.hasOwn(item, 'target')) {
        throw new MaintenanceError('Graph edges must identify both endpoints');
    }
    return jsonKey(
        ['source', 'target', 'relation', 'source_file', 'source_location', 'context', '_origin'].map(
            (field) => item[field] ?? null,
        ),
    );
}

function indexedRecords(records, identity) {
    const indexed = new Map();
    for (const item of records) {
        if (!object(item)) throw new MaintenanceError('Graph records must be objects');
        const key = identity(item);
        if (indexed.has(key) && !equal(indexed.get(key), item)) {
            throw new MaintenanceError(`Duplicate graph record: ${key}`);
        }
        indexed.set(key, item);
    }
    return indexed;
}

function canonicalJson(value, name) {
    const data = clone(value);
    if (name === GRAPH) {
        const [nodes, edges, hyperedges] = graphParts(data);
        indexedRecords(nodes, (node) => node.id);
        delete data.edges;
        data.nodes = nodes.sort((left, right) => compare(left.id, right.id));
        data.links = edges.sort(
            (left, right) => compare(edgeKey(left), edgeKey(right)) || compare(jsonKey(left), jsonKey(right)),
        );
        for (const edge of hyperedges) {
            if (Array.isArray(edge.nodes)) edge.nodes.sort((left, right) => compare(jsonKey(left), jsonKey(right)));
        }
        data.hyperedges = hyperedges.sort(
            (left, right) => compare(left.id, right.id) || compare(jsonKey(left), jsonKey(right)),
        );
    }
    return `${JSON.stringify(sortedValue(data), null, 2)}\n`;
}

function mergeValue(base, ours, theirs, label) {
    if (equal(ours, theirs) || equal(theirs, base)) return clone(ours);
    if (equal(ours, base)) return clone(theirs);
    if (object(ours) && object(theirs) && (base === MISSING || object(base))) {
        const original = base === MISSING ? {} : base;
        const result = Object.create(null);
        for (const key of keys(original, ours, theirs)) {
            const value = mergeValue(at(original, key), at(ours, key), at(theirs, key), `${label}.${key}`);
            if (value !== MISSING) result[key] = value;
        }
        return { ...result };
    }
    throw new MaintenanceError(`Conflicting shared data at ${label}; resolve this value explicitly before continuing`);
}

function isGenerated(item) {
    return (
        item.external === true ||
        item.type === 'external' ||
        (item._origin != null ? item._origin === 'ast' : /^L\d/.test(item.source_location ?? ''))
    );
}

function mergeRecords(base, ours, theirs, identity, label) {
    const [original, current, incoming] = [base, ours, theirs].map((items) => indexedRecords(items, identity));
    const payload = (item) =>
        item === MISSING
            ? MISSING
            : Object.fromEntries(Object.entries(item).filter(([key]) => !DERIVED_FIELDS.has(key)));
    return [...new Set([...current.keys(), ...incoming.keys()])].sort().map((key) => {
        const left = current.has(key) ? current.get(key) : MISSING;
        const right = incoming.has(key) ? incoming.get(key) : MISSING;
        // A code-only rebuild in one branch must preserve knowledge from the other.
        if (left === MISSING || right === MISSING) return clone(left === MISSING ? right : left);
        if (isGenerated(left) && isGenerated(right)) return clone(left);
        const merged = mergeValue(
            payload(original.has(key) ? original.get(key) : MISSING),
            payload(left),
            payload(right),
            `${label}[${key}]`,
        );
        for (const field of DERIVED_FIELDS) {
            if (Object.hasOwn(left, field)) merged[field] = left[field];
            else if (Object.hasOwn(right, field)) merged[field] = right[field];
        }
        return merged;
    });
}

function remapCommunities(ours, theirs) {
    const groups = (graph) => {
        const result = new Map();
        for (const node of graphParts(graph)[0]) {
            if (!Object.hasOwn(node, 'community')) continue;
            const key = String(node.community);
            if (!result.has(key)) result.set(key, new Set());
            result.get(key).add(node.id);
        }
        return result;
    };
    const current = groups(ours);
    const incoming = groups(theirs);
    const numericIds = [...current.keys(), ...incoming.keys()].filter((key) => /^\d+$/.test(key)).map(Number);
    let nextId = numericIds.reduce((max, value) => Math.max(max, value), -1) + 1;
    const mapping = new Map();
    for (const key of [...incoming.keys()].sort()) {
        if (current.has(key) && !equal(current.get(key), incoming.get(key))) mapping.set(key, String(nextId++));
    }
    const transformed = clone(theirs);
    for (const node of transformed.nodes) {
        const key = String(node.community);
        if (mapping.has(key)) node.community = Number(mapping.get(key));
    }
    return [transformed, mapping];
}

function mergeLabels(base, ours, theirs, mapping) {
    const [original, current, other] = [base, ours, theirs].map((value) => (value === MISSING ? {} : value));
    if (![original, current, other].every(object)) throw new MaintenanceError('Community labels must be JSON objects');
    const incoming = Object.fromEntries(Object.entries(other).map(([key, value]) => [mapping.get(key) ?? key, value]));
    return Object.fromEntries(
        keys(current, incoming).map((key) => [
            key,
            !Object.hasOwn(current, key)
                ? incoming[key]
                : !Object.hasOwn(incoming, key)
                  ? current[key]
                  : mergeValue(at(original, key), current[key], incoming[key], `community label ${key}`),
        ]),
    );
}

function mergeGraphs(base, ours, other) {
    const [theirs, mapping] = remapCommunities(ours, other);
    const versions = [base, ours, theirs].map(graphParts);
    const merged = Object.create(null);
    for (const key of keys(base, ours, theirs).filter(
        (key) => !['nodes', 'links', 'edges', 'hyperedges'].includes(key),
    )) {
        const value = ['input_tokens', 'output_tokens'].includes(key)
            ? Math.max(...[base, ours, theirs].map((graph) => graph[key] ?? 0))
            : mergeValue(at(base, key), at(ours, key), at(theirs, key), key);
        if (value !== MISSING) merged[key] = value;
    }
    merged.nodes = mergeRecords(...versions.map((parts) => parts[0]), (item) => item.id, 'nodes');
    merged.links = mergeRecords(...versions.map((parts) => parts[1]), edgeKey, 'links');
    merged.hyperedges = mergeRecords(...versions.map((parts) => parts[2]), (item) => item.id, 'hyperedges');
    return [{ ...merged }, mapping];
}

function writeFile(filename, content) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    const temporary = fs.mkdtempSync(path.join(path.dirname(filename), '.graphify-write-'));
    const output = path.join(temporary, 'data');
    try {
        fs.writeFileSync(output, content, {
            mode: fs.existsSync(filename) ? fs.statSync(filename).mode & 0o777 : 0o644,
        });
        fs.renameSync(output, filename);
    } finally {
        fs.rmSync(temporary, { recursive: true, force: true });
    }
}

const names = (result) => result.stdout.toString('utf8').split('\0').filter(Boolean);
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

class Maintenance {
    constructor(root = path.resolve(__dirname, '..'), execute = spawnSync, log = console.log) {
        this.root = root;
        this.execute = execute;
        this.log = log;
    }

    git(arguments_, optional = false) {
        if (!['diff', 'show', 'rev-parse', 'merge-base', 'ls-tree', 'ls-files'].includes(arguments_[0])) {
            throw new MaintenanceError('Only read-only Git commands are allowed');
        }
        const args = [...arguments_];
        if (['diff', 'show'].includes(args[0])) args.splice(1, 0, '--no-ext-diff', '--no-textconv');
        const result = this.execute('git', ['-C', this.root, ...args], {
            env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
            maxBuffer: 128 * 1024 * 1024,
        });
        if (result.error || (result.status !== 0 && !optional)) {
            throw new MaintenanceError(result.error?.message || result.stderr?.toString().trim() || 'Git read failed');
        }
        return result;
    }

    format({ check = false, staged = false } = {}) {
        const selected = staged
            ? names(this.git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z', '--', GRAPH_DIR]))
            : [...SHARED_JSON].filter((name) => fs.existsSync(path.join(this.root, name)));
        const invalid = [];
        for (const name of selected.filter((name) => SHARED_JSON.has(name)).sort()) {
            const content = staged
                ? this.git(['show', `:${name}`]).stdout
                : fs.readFileSync(path.join(this.root, name));
            const formatted = canonicalJson(readJson(content, name), name);
            if (Buffer.from(content).equals(Buffer.from(formatted))) continue;
            if (check || staged) invalid.push(name);
            else {
                writeFile(path.join(this.root, name), formatted);
                this.log(`Formatted ${name}`);
            }
        }
        if (invalid.length)
            throw new MaintenanceError(
                `Graphify JSON needs canonical formatting: ${invalid.join(', ')}. Run pnpm run graphify:format, then stage the formatted files.`,
            );
    }

    readRevision(revision, name) {
        const result = this.git(['show', `${revision}:${name}`], true);
        if (result.status === 0) return readJson(result.stdout, `${revision}:${name}`);
        if (this.git(['ls-tree', '-z', revision, '--', name]).stdout.length) {
            throw new MaintenanceError(`Cannot read ${revision}:${name}`);
        }
        return MISSING;
    }

    readIndex(name) {
        const result = this.git(['show', `:${name}`], true);
        if (result.status === 0) return readJson(result.stdout, `index:${name}`);
        if (this.git(['ls-files', '-z', '--', name]).stdout.length)
            throw new MaintenanceError(`Cannot read staged ${name}`);
        return MISSING;
    }

    rebuild({ reports = false } = {}) {
        const scratch = path.join(this.root, 'tmp', 'graphify-maintenance');
        fs.mkdirSync(scratch, { recursive: true });
        const args = ['update', this.root, ...(reports ? [] : ['--no-cluster'])];
        const result = this.execute('graphify', args, {
            cwd: this.root,
            stdio: 'inherit',
            timeout: 300000,
            env: {
                ...process.env,
                GIT_OPTIONAL_LOCKS: '0',
                PYTHONDONTWRITEBYTECODE: '1',
                GRAPHIFY_NO_TIPS: '1',
                GRAPHIFY_FORCE: '0',
                TMPDIR: scratch,
                XDG_CACHE_HOME: path.join(scratch, 'cache'),
            },
        });
        if (result.error?.code === 'ENOENT')
            throw new MaintenanceError('graphify is not in PATH; install it before updating the graph');
        if (result.error || result.status !== 0)
            throw new MaintenanceError(`Graphify rebuild failed: ${result.error?.message || result.status}`);
        this.format();
    }

    resolve({ reports = false } = {}) {
        if (this.git(['rev-parse', '--verify', '-q', 'MERGE_HEAD'], true).status !== 0) {
            throw new MaintenanceError(
                'No merge is in progress. Start the merge yourself, resolve source conflicts, then run resolve',
            );
        }
        const lines = (result) => result.stdout.toString().trim().split(/\r?\n/).filter(Boolean);
        const heads = lines(this.git(['rev-parse', 'MERGE_HEAD']));
        if (heads.length !== 1) throw new MaintenanceError('Only a two-parent merge is supported');
        const bases = lines(this.git(['merge-base', '--all', 'HEAD', heads[0]]));
        if (bases.length !== 1) throw new MaintenanceError('Multiple merge bases require manual preparation');
        const conflicted = new Set(names(this.git(['diff', '--name-only', '--diff-filter=U', '-z'])));
        const other = [...conflicted].filter((name) => !MANAGED.has(name));
        if (other.length)
            throw new MaintenanceError(
                `Resolve and stage source or knowledge-file conflicts first: ${other.sort().join(', ')}`,
            );
        if (!reports && [...conflicted].some((name) => REPORTS.has(name))) {
            throw new MaintenanceError(
                'Generated reports also conflict. Use resolve --reports to explicitly authorize regenerating GRAPH_REPORT.md and graph.html',
            );
        }
        const unstaged = names(this.git(['diff', '--name-only', '-z', '--', GRAPH_DIR]));
        if (unstaged.some((name) => !conflicted.has(name) && (SHARED_JSON.has(name) || REPORTS.has(name)))) {
            throw new MaintenanceError('Preserve or stage additional graph edits before resolving the merge');
        }
        const plan = new Map();
        let mapping = new Map();
        for (const name of [GRAPH, ...[...SHARED_JSON].filter((name) => name !== GRAPH).sort()]) {
            const labelsWithGraph = name === `${GRAPH_DIR}/.graphify_labels.json` && conflicted.has(GRAPH);
            let merged;
            if (conflicted.has(name) || labelsWithGraph) {
                const versions = [bases[0], 'HEAD', heads[0]].map((revision) => this.readRevision(revision, name));
                if (name === GRAPH) {
                    [merged, mapping] = mergeGraphs(
                        ...versions.map((item) => (item === MISSING ? { nodes: [], links: [], hyperedges: [] } : item)),
                    );
                } else if (labelsWithGraph) merged = mergeLabels(...versions, mapping);
                else merged = mergeValue(...versions, name);
            } else merged = this.readIndex(name);
            if (merged !== MISSING) plan.set(name, canonicalJson(merged, name));
            else if (conflicted.has(name)) throw new MaintenanceError(`Resolve deletion of ${name} explicitly`);
        }
        const scratch = path.join(this.root, 'tmp');
        fs.mkdirSync(scratch, { recursive: true });
        const backup = fs.mkdtempSync(path.join(scratch, 'graphify-merge-'));
        for (const name of MANAGED) {
            const source = path.join(this.root, name);
            if (fs.existsSync(source)) {
                const target = path.join(backup, name);
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.copyFileSync(source, target);
                fs.chmodSync(target, fs.statSync(source).mode & 0o777);
            }
        }
        this.log(`Worktree backup: ${backup}`);
        try {
            for (const [name, content] of plan) writeFile(path.join(this.root, name), content);
            for (const name of LOCAL_FILES) {
                if (conflicted.has(name)) fs.rmSync(path.join(this.root, name), { force: true });
            }
            this.rebuild({ reports });
        } catch (error) {
            for (const name of MANAGED) {
                const saved = path.join(backup, name);
                const target = path.join(this.root, name);
                if (fs.existsSync(saved)) {
                    fs.copyFileSync(saved, target);
                    fs.chmodSync(target, fs.statSync(saved).mode & 0o777);
                } else fs.rmSync(target, { force: true });
            }
            this.log(`Rebuild did not finish; worktree artifacts restored from ${backup}`);
            throw error;
        }
        this.log('Graphify worktree files are ready. The Git index and merge state were not changed.');
        this.log('Review the files, then run:');
        const prepared = new Set([...plan.keys(), ...(reports ? REPORTS : [])]);
        this.log(
            `git add -- ${[...prepared]
                .filter((name) => fs.existsSync(path.join(this.root, name)))
                .sort()
                .map(shellQuote)
                .join(' ')}`,
        );
        this.log(`git rm --cached --force --ignore-unmatch -- ${[...LOCAL_FILES].sort().map(shellQuote).join(' ')}`);
    }
}

function main(args = process.argv.slice(2)) {
    const [command, ...flags] = args;
    if (['--help', '-h'].includes(command)) {
        console.log(
            'Usage: node scripts/graphify-maintenance.cjs format [--check] [--staged] | update [--reports] | resolve [--reports]',
        );
        return 0;
    }
    try {
        const allowed = command === 'format' ? ['--check', '--staged'] : ['--reports'];
        if (!['format', 'update', 'resolve'].includes(command) || flags.some((flag) => !allowed.includes(flag))) {
            throw new MaintenanceError('Use format [--check] [--staged], update [--reports], or resolve [--reports]');
        }
        const maintenance = new Maintenance();
        if (command === 'format')
            maintenance.format({ check: flags.includes('--check'), staged: flags.includes('--staged') });
        else if (command === 'update') maintenance.rebuild({ reports: flags.includes('--reports') });
        else maintenance.resolve({ reports: flags.includes('--reports') });
        return 0;
    } catch (error) {
        console.error(`ERROR: ${error.message}`);
        return 1;
    }
}

module.exports = {
    Maintenance,
    MaintenanceError,
    GRAPH,
    LOCAL_FILES,
    MISSING,
    canonicalJson,
    mergeGraphs,
    mergeLabels,
    readJson,
    main,
};
if (require.main === module) process.exitCode = main();
