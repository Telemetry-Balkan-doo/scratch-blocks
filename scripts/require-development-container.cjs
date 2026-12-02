const { existsSync } = require('node:fs');

if (!existsSync('/.dockerenv') || !existsSync('/etc/development-container')) {
    console.error('Development requires the Ubuntu 24.04 Docker container. Run docker compose up --build.');
    process.exitCode = 1;
}
