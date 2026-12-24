import { execFileSync, spawn } from 'node:child_process';
import type { FullConfig } from '@playwright/test';
import { readCorpusFile } from '../lib/corpus';
import { postgresDb } from '../lib/db';
import { fakeEmbedder } from '../lib/fake-embedder';
import { ingestDocument } from '../lib/ingest';
import { migrate } from '../scripts/migrate';
import { cited } from './cited';
import { startStubModel } from './stub-model';

const IMAGE = 'pgvector/pgvector:0.8.6-pg18@sha256:2ba9ca5f2e7daa0f0e7723cba1ee9167bab54efd3640516a44ac1a928dd67e7a';

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

const until = async (what: string, ready: () => Promise<unknown>) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ready();
    } catch (error) {
      if (attempt === 60) throw new Error(`${what} did not start in 30 s`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
};

export default async function setup(config: FullConfig) {
  const { baseURL } = config.projects[0].use;
  const stops: (() => unknown)[] = [];
  const stop = () => {
    for (const each of stops.splice(0).reverse()) each();
  };
  if (
    await fetch(baseURL!).then(
      () => true,
      () => false,
    )
  )
    throw new Error(`another server already answers on ${baseURL}`);
  try {
    const container = docker('run', '--rm', '-d', '-e', 'POSTGRES_PASSWORD=postgres', '-p', '127.0.0.1::5432', IMAGE);
    stops.push(() => docker('rm', '-f', container));
    const databaseUrl = `postgres://postgres:postgres@${docker('port', container, '5432/tcp')}/postgres`;
    const db = postgresDb(databaseUrl);
    await until('Postgres', () => db.query('select 1'));
    await migrate(db);
    for (const { file } of cited) await ingestDocument(db, fakeEmbedder, { collection: 'corpus', filename: file, kind: 'pdf', data: await readCorpusFile(file) });

    const model = await startStubModel();
    stops.push(model.stop);

    const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', new URL(baseURL!).port], {
      cwd: config.rootDir.replace(/e2e$/, ''),
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        ANTHROPIC_BASE_URL: model.url,
        ANTHROPIC_API_KEY: 'stub',
        ANTHROPIC_MODEL: 'claude-sonnet-5-6',
        VOYAGE_API_KEY: 'stub',
        DAILY_ANTHROPIC_BUDGET_USD: '1',
        IP_HASH_SECRET: 'stub',
        CRON_SECRET: 'stub',
        APP_ENV: 'local',
      },
    });
    stops.push(() => app.kill());
    await until('The app', async () => {
      const response = await fetch(`${baseURL}/api/health`);
      if (app.exitCode !== null || !response.ok) throw new Error(`the app exited with ${app.exitCode}, health answered ${response.status}`);
    });
    return stop;
  } catch (error) {
    stop();
    throw error;
  }
}
