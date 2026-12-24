import { beforeEach, describe, expect, it } from 'vitest';
import { pgliteDb, type Db } from '../lib/db';
import { migrate } from './migrate';

let db: Db;

beforeEach(async () => {
  db = await pgliteDb();
});

describe('migrate', () => {
  it('applies every file in order through Db and records it in schema_migrations', async () => {
    expect(await migrate(db)).toEqual(['0001_init.sql', '0002_sections.sql']);
    expect(await db.query('select name from schema_migrations order by name')).toEqual([{ name: '0001_init.sql' }, { name: '0002_sections.sql' }]);
    expect(
      await db.query("select table_name from information_schema.tables where table_schema = 'public' order by table_name"),
    ).toEqual([
      { table_name: 'chunks' },
      { table_name: 'documents' },
      { table_name: 'schema_migrations' },
      { table_name: 'usage_windows' },
    ]);
  });

  it('applies nothing on a second run', async () => {
    await migrate(db);
    expect(await migrate(db)).toEqual([]);
    expect(await db.query('select name from schema_migrations order by name')).toEqual([{ name: '0001_init.sql' }, { name: '0002_sections.sql' }]);
  });

  it('applies each file once when two runs start together', async () => {
    const runs = await Promise.all([migrate(db), migrate(db)]);
    expect(runs.flat()).toEqual(['0001_init.sql', '0002_sections.sql']);
    expect(await db.query('select name from schema_migrations order by name')).toEqual([{ name: '0001_init.sql' }, { name: '0002_sections.sql' }]);
  });
});
