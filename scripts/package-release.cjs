const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');

const repositories = {
    'scratch-blocks': 'Telemetry-Balkan-doo/scratch-blocks',
    'scratch-vm': 'Telemetry-Balkan-doo/scratch-vm',
};

function manifest(original, tag, revision) {
    const repository = repositories[original.name];
    const version = /^v(\d+\.\d+\.\d+-custom\.[0-9]+)$/.exec(tag)?.[1];
    if (!repository || !version || !/^[0-9a-f]{40}$/i.test(revision)) {
        throw new Error('Use a supported Scratch package, a vX.Y.Z-custom.N tag and a full source commit SHA');
    }
    const metadata = { ...original, version };
    for (const key of ['scripts', 'devDependencies', 'config', 'tap']) delete metadata[key];
    metadata.repository = { type: 'git', url: `https://github.com/${repository}.git`, sha: revision };
    metadata.source = { revision, tag, url: `https://github.com/${repository}` };
    metadata.files = original.name === 'scratch-blocks' ? ['dist', 'media', 'msg'] : ['dist', 'src'];
    if (original.name === 'scratch-blocks') {
        metadata.main = './dist/vertical.js';
        metadata.browser = './dist/vertical.js';
        metadata.dependencies = {};
    } else {
        // Browser builds need the package implementation of Node's events module.
        metadata.dependencies = { ...metadata.dependencies, events: metadata.dependencies?.events || '^3.3.0' };
    }
    return metadata;
}

async function pack(root, tag, revision, output) {
    const original = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const metadata = manifest(original, tag, revision);
    const required =
        original.name === 'scratch-blocks'
            ? ['dist/horizontal.js', 'dist/vertical.js']
            : ['dist/node/scratch-vm.js', 'dist/web/scratch-vm.js', 'src/index.js'];
    for (const entry of required) {
        if (!fs.statSync(path.join(root, entry), { throwIfNoEntry: false })?.isFile())
            throw new Error(`Build first: missing ${entry}`);
    }
    fs.mkdirSync(output, { recursive: true });
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-release-'));
    try {
        for (const directory of metadata.files)
            fs.cpSync(path.join(root, directory), path.join(temporary, directory), { recursive: true });
        for (const filename of fs
            .readdirSync(root)
            .filter((name) => /^(LICENSE|COPYING|NOTICE|TRADEMARK)(\..*)?$|^README\.md$/i.test(name))) {
            if (!fs.statSync(path.join(root, filename)).isFile()) continue;
            fs.copyFileSync(path.join(root, filename), path.join(temporary, filename));
            metadata.files.push(filename);
        }
        if (!metadata.files.some((name) => /^(LICENSE|COPYING)/i.test(name)))
            throw new Error('The package must include its license');
        fs.writeFileSync(path.join(temporary, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`);
        const executable = process.env.npm_execpath;
        const useNode = executable && /pnpm/.test(executable);
        const command = useNode ? process.execPath : process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
        const result = spawnSync(
            command,
            [...(useNode ? [executable] : []), '--config.ignore-scripts=true', 'pack', '--pack-destination', output],
            {
                cwd: temporary,
                stdio: 'inherit',
                env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', XDG_CACHE_HOME: path.join(temporary, '.cache') },
            },
        );
        if (result.error || result.status !== 0)
            throw new Error(`pnpm pack failed: ${result.error?.message || result.status}`);
        const archive = `${metadata.name}-${metadata.version}.tgz`;
        const sha256 = crypto
            .createHash('sha256')
            .update(fs.readFileSync(path.join(output, archive)))
            .digest('hex');
        fs.writeFileSync(
            path.join(output, `${metadata.name}-${metadata.version}.json`),
            `${JSON.stringify(
                {
                    name: metadata.name,
                    version: metadata.version,
                    archive,
                    sha256,
                    source: metadata.source,
                },
                null,
                2,
            )}\n`,
        );
    } finally {
        fs.rmSync(temporary, { recursive: true, force: true });
    }
}

function compile(root) {
    const requireFromRoot = createRequire(path.join(root, 'package.json'));
    const metadata = requireFromRoot('./package.json');
    const webpack = requireFromRoot('webpack');
    const configurations = requireFromRoot('./webpack.config.js');
    // Omit playgrounds and documentation from the distributable build.
    const selected = metadata.name === 'scratch-blocks' ? [configurations[0]] : configurations.slice(1);
    return new Promise((resolve, reject) => {
        const compiler = webpack(selected.map((configuration) => ({ ...configuration, mode: 'production' })));
        compiler.run((error, stats) => {
            const finish = (closeError) => {
                if (error || closeError || stats?.hasErrors())
                    reject(error || closeError || new Error(stats.toString({ all: false, errors: true })));
                else resolve();
            };
            if (compiler.close) compiler.close(finish);
            else finish();
        });
    });
}

async function main(args = process.argv.slice(2)) {
    args = [...args];
    let root = path.resolve(__dirname, '..');
    if (args[0] === '--root') {
        if (!args[1]) throw new Error('--root requires a library directory');
        root = path.resolve(args[1]);
        args.splice(0, 2);
    }
    const metadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (!repositories[metadata.name]) throw new Error('Run this script from its scripts/ location in a Scratch fork');
    const [command, tag, revision, destination] = args;
    if (command === 'compile') return compile(root);
    if (command === 'build' && args.length === 1) {
        const env = {
            ...process.env,
            GIT_OPTIONAL_LOCKS: '0',
            NODE_ENV: 'production',
            PATH: `${path.join(root, 'node_modules/.bin')}${path.delimiter}${process.env.PATH}`,
        };
        if (metadata.name === 'scratch-blocks') {
            const result = spawnSync(process.env.PYTHON || 'python3', ['build.py'], {
                cwd: root,
                env,
                stdio: 'inherit',
            });
            if (result.error || result.status !== 0)
                throw new Error(`Closure build failed: ${result.error?.message || result.status}`);
            env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} --openssl-legacy-provider`.trim();
        }
        const result = spawnSync(process.execPath, [__filename, '--root', root, 'compile'], {
            cwd: root,
            env,
            stdio: 'inherit',
        });
        if (result.error || result.status !== 0)
            throw new Error(`Webpack build failed: ${result.error?.message || result.status}`);
    } else if (command === 'pack' && args.length === 4) {
        await pack(root, tag, revision, path.resolve(destination));
    } else throw new Error('Use build, or pack <vX.Y.Z-custom.N> <source-sha> <output-directory>');
}

module.exports = { manifest, pack };
if (require.main === module)
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
