// Runs the API server (with reload) and the Vite dev server together.
import { spawn } from 'node:child_process';

const children = ['dev:server', 'dev:client'].map((script) =>
  spawn('npm', ['run', script], { stdio: 'inherit', shell: true }),
);
const stop = () => {
  for (const child of children) child.kill();
  process.exit();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', (code) => code && stop());
