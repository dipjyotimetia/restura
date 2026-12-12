import { spawn } from 'node:child_process';
import { once } from 'node:events';

const TIMEOUT_MS = 60_000;

/** @param {string} binary @param {string} label @param {string[]} appArgs @param {NodeJS.ProcessEnv} env */
export async function smokeElectron(binary, label, appArgs = [], env = {}) {
  const linux = process.platform === 'linux';
  const headless = linux && !process.env.DISPLAY;
  const command = headless ? 'xvfb-run' : binary;
  const args = [
    ...(headless ? ['-a', binary] : []),
    ...appArgs,
    '--disable-gpu',
    ...(linux ? ['--no-sandbox'] : []),
  ];
  const child = spawn(command, args, {
    env: { ...process.env, ...env, RESTURA_SMOKE: '1' },
    detached: headless,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  const collect = (chunk) => {
    output = (output + chunk.toString()).slice(-200_000);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  let failure = '';
  function stop(reason) {
    failure = reason;
    // Descendants can inherit the pipes and keep the close event pending.
    child.stdout.destroy();
    child.stderr.destroy();
    // Stop the wrapper, virtual display and Electron together on headless Linux.
    if (headless && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    } else {
      child.kill('SIGKILL');
    }
  }

  const interrupt = () => stop('interrupted by SIGINT');
  const terminate = () => stop('interrupted by SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  const timer = setTimeout(() => stop(`did not become ready within ${TIMEOUT_MS}ms`), TIMEOUT_MS);

  try {
    const [code] = await once(child, 'close');
    if (failure) throw new Error(`${label} app ${failure}\n${output}`);
    if (
      code !== 0 ||
      !output.includes('restura-smoke-ready') ||
      /restura-smoke-failed|uncaughtException|Uncaught Exception/i.test(output)
    ) {
      throw new Error(`${label} app failed smoke (exit ${code})\n${output || '(no output)'}`);
    }
    console.log(`OK: ${label} app reached a window (${binary})`);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
}
