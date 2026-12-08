const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');

const nodeVersion = '22.15.0';
const pnpmVersion = '10.34.9';

function requireDevelopmentEnvironment() {
    const release =
        process.platform === 'linux' && existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : '';
    if (!/^ID=(?:ubuntu|"ubuntu")$/m.test(release) || !/^VERSION_ID=(?:24\.04|"24\.04")$/m.test(release)) {
        throw new Error(
            'Development requires Ubuntu 24.04. Use an Ubuntu 24.04 host or run docker compose up --build.',
        );
    }
    if (process.versions.node !== nodeVersion) {
        throw new Error(`Development requires Node.js ${nodeVersion}. Current version: ${process.versions.node}.`);
    }

    const packageManager = process.env.npm_config_user_agent?.split(' ', 1)[0];
    const installedVersion = packageManager
        ? packageManager.startsWith('pnpm/') && packageManager.slice('pnpm/'.length)
        : spawnSync('pnpm', ['--version'], { encoding: 'utf8', timeout: 5000 }).stdout?.trim();
    if (installedVersion !== pnpmVersion) {
        throw new Error(
            `Development requires pnpm ${pnpmVersion}. Run the development command with that version of pnpm.`,
        );
    }
}

module.exports = { requireDevelopmentEnvironment };

if (require.main === module) {
    try {
        requireDevelopmentEnvironment();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
