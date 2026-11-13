const { accessSync, readdirSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { spawnSync } = require('node:child_process');

const app = process.argv[2];
if (!['api', 'worker'].includes(app)) {
  throw new Error('Pass either "api" or "worker" as the app name.');
}

if (app === 'api') {
  const migration = spawnSync(
    resolve(__dirname, '../../node_modules/.bin/prisma'),
    ['migrate', 'deploy'],
    { cwd: resolve(__dirname, '../..'), stdio: 'inherit' },
  );
  if (migration.error) throw migration.error;
  if (migration.status !== 0) process.exit(migration.status ?? 1);
}

const appDist = resolve(__dirname, `../../dist/apps/${app}`);
const expected = [
  join(appDist, 'main.js'),
  join(appDist, 'src/main.js'),
  join(appDist, `apps/${app}/src/main.js`),
];

function findMainFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? findMainFiles(path)
      : entry.name === 'main.js'
        ? [path]
        : [];
  });
}

const entry = expected.find((path) => {
  try {
    accessSync(path);
    return true;
  } catch {
    return false;
  }
}) ?? findMainFiles(appDist)[0];

if (!entry) {
  throw new Error(`No compiled entry point found for ${app} under ${appDist}.`);
}

require(entry);
