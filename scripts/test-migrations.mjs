import { readdir, readFile } from 'node:fs/promises';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';

// Use the same SQL splitter as Wrangler, including semicolons inside trigger bodies.
export async function migrate(DB) {
  for (const migration of (await readdir('migrations')).filter(f => f.endsWith('.sql')).sort()) {
    const source = await readFile('migrations/' + migration, 'utf8');
    const statements = splitSql(source);
    if (statements.length) await DB.batch(statements.map(sql => DB.prepare(sql)));
  }
}
