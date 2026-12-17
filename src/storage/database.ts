import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { digest, ensure } from '../identity.js';
import { bindIdentity, checkLedgerFile, verifyIdentity } from './identity.js';

export type Scalar = string | number | null;
export type Row = Record<string, unknown>;
export interface Connection {
  readonly dialect?: 'sqlite' | 'postgres';
  rows(sql: string, ...params: Scalar[]): Promise<Row[]>;
  run(sql: string, ...params: Scalar[]): Promise<number>;
}
export type WriteScope = { work: string; requests: string[] };
export interface Database {
  transact<T>(
    project: string,
    write: boolean,
    fn: (tx: Connection) => Promise<T>,
    scope?: WriteScope,
  ): Promise<T>;
  close(): Promise<void>;
}
export function privateDirectory(path: string) {
  const absolute = resolve(path);
  mkdirSync(absolute, { recursive: true, mode: 0o700 });
  ensure(
    !lstatSync(join(absolute, '.clinx-recovery'), { throwIfNoEntry: false }),
    'RECOVERY',
    'Complete recovery review before opening this workspace',
  );
  const stat = lstatSync(absolute);
  ensure(
    stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      (process.getuid === undefined ||
        (stat.uid === process.getuid() && (stat.mode & 0o077) === 0)),
    'UNSAFE_HOME',
    'Select a private state directory owned by the current user (0700)',
  );
  return realpathSync(absolute);
}
const schema = `
CREATE TABLE IF NOT EXISTS cx_evaluation(project TEXT NOT NULL, topic TEXT NOT NULL, id TEXT NOT NULL, actor TEXT NOT NULL, hash TEXT NOT NULL, body TEXT NOT NULL, recorded TEXT NOT NULL, PRIMARY KEY(project,topic,id));CREATE TABLE IF NOT EXISTS cx_projects(project TEXT PRIMARY KEY,generation INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cx_members(project TEXT NOT NULL,actor TEXT NOT NULL,roles TEXT NOT NULL,
 epoch INTEGER NOT NULL, token TEXT, active INTEGER NOT NULL, limited_work TEXT, expires TEXT, CHECK (limited_work IS NULL OR expires IS NOT NULL), PRIMARY KEY(project,actor), UNIQUE(project,token));
CREATE TABLE IF NOT EXISTS cx_works(project TEXT NOT NULL,work TEXT NOT NULL,seq INTEGER NOT NULL,
 updated TEXT NOT NULL,assigned TEXT,archived INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project,work));
CREATE INDEX IF NOT EXISTS cx_worklist ON cx_works(project,archived,updated DESC,work);
CREATE INDEX IF NOT EXISTS cx_inbox ON cx_works(project,assigned,archived,updated DESC,work);
CREATE TABLE IF NOT EXISTS cx_log(project TEXT NOT NULL,work TEXT NOT NULL,seq INTEGER NOT NULL,
 actor TEXT NOT NULL,request TEXT NOT NULL,reserved TEXT,hash TEXT NOT NULL,receipt TEXT NOT NULL,body TEXT NOT NULL,
 PRIMARY KEY(project,work,seq),UNIQUE(project,actor,request),UNIQUE(project,actor,reserved));
CREATE TABLE IF NOT EXISTS cx_candidates(project TEXT NOT NULL,work TEXT NOT NULL,rev INTEGER NOT NULL,
 id TEXT NOT NULL,author TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project,work,rev,id));
CREATE TABLE IF NOT EXISTS cx_files(project TEXT NOT NULL,work TEXT NOT NULL,component TEXT NOT NULL,seq INTEGER NOT NULL,content TEXT NOT NULL,
 PRIMARY KEY(project,work,component),UNIQUE(project,work,seq));
CREATE TABLE IF NOT EXISTS cx_observations(project TEXT NOT NULL,work TEXT NOT NULL,rev INTEGER NOT NULL,
 candidate TEXT NOT NULL,window_id INTEGER NOT NULL,seq INTEGER NOT NULL,slot INTEGER NOT NULL,
 producer TEXT NOT NULL,epoch INTEGER NOT NULL,body TEXT NOT NULL,
 PRIMARY KEY(project,work,rev,candidate,window_id,seq,slot));
CREATE TABLE IF NOT EXISTS cx_issues(project TEXT NOT NULL,work TEXT NOT NULL,id TEXT NOT NULL,
 seq INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project,work,id));
CREATE TABLE IF NOT EXISTS cx_reviews(project TEXT NOT NULL,work TEXT NOT NULL,rev INTEGER NOT NULL,
 candidate TEXT NOT NULL,window_id INTEGER NOT NULL,seq INTEGER NOT NULL,slot INTEGER NOT NULL,
 actor TEXT NOT NULL,epoch INTEGER NOT NULL,body TEXT NOT NULL,
 PRIMARY KEY(project,work,rev,candidate,window_id,seq,slot));
`;
function sqliteConnection(db: DatabaseSync): Connection {
  const bind = (params: Scalar[]): Record<string, SQLInputValue> =>
    Object.fromEntries(params.map((p, i) => [String(i + 1), p]));
  return {
    dialect: 'sqlite',
    rows: async (sql, ...params) => db.prepare(sql).all(bind(params)),
    run: async (sql, ...params) => Number(db.prepare(sql).run(bind(params)).changes),
  };
}

// A trial runs through the same commands, schema and verifier as delivery,
// without introducing any task, receipt or acceptance into a real workspace.
export function observationDatabase(): Database {
  const db = new DatabaseSync(':memory:', { allowExtension: false });
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;');
  db.exec(schema);
  let queue = Promise.resolve(),
    closed = false;
  return {
    async transact(_project, write, fn) {
      ensure(!closed, 'CLOSED', 'The observation has ended');
      const previous = queue;
      let release!: () => void;
      queue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
        try {
          const value = await fn(sqliteConnection(db));
          db.exec('COMMIT');
          return value;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      } finally {
        release();
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await queue;
      db.close();
    },
  };
}

function databaseLocation(root: string) {
  const directory = lstatSync(root, { bigint: true });
  const file = lstatSync(join(root, 'workspace.sqlite'), { bigint: true });
  ensure(
    directory.isDirectory() &&
      file.isFile() &&
      file.nlink === 1n &&
      !(directory.mode & 0o077n) &&
      !(file.mode & 0o077n) &&
      !lstatSync(join(root, '.clinx-recovery'), { throwIfNoEntry: false }),
    'STATE_CHANGED',
    'Check the original private workspace before resuming',
    409,
  );
  return [root, directory.dev, directory.ino, file.dev, file.ino].join(':');
}
export class LocalDatabase implements Database {
  private readonly location: string;
  assertLocation(scope: string) {
    let same = false;
    try {
      same = databaseLocation(realpathSync(scope)) === this.location;
    } catch {
      /* Removed or replaced. */
    }
    ensure(
      same,
      'STATE_CHANGED',
      'The local workspace was moved, restored or replaced. Check the original state.',
      409,
    );
  }
  private sql: DatabaseSync;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly directory: string;
  constructor(directory: string) {
    this.directory = resolve(directory);
    const root = privateDirectory(directory);
    checkLedgerFile(root, 'root');
    const file = join(root, 'workspace.sqlite');
    const old = lstatSync(file, { throwIfNoEntry: false });
    ensure(
      !old || (old.isFile() && old.nlink === 1 && !old.isSymbolicLink()),
      'INVALID_STATE',
      'Expected a regular database file',
    );
    this.sql = new DatabaseSync(file, { allowExtension: false });
    try {
      if (!old) chmodSync(file, 0o600);
      this.location = databaseLocation(realpathSync(directory));
      this.sql.exec(
        'PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;',
      );
      bindIdentity(this.sql, root, 'root');
      this.sql.exec('PRAGMA journal_mode=WAL');
      this.sql.exec(schema);
    } catch (e) {
      this.sql.close();
      throw e;
    }
  }
  async transact<T>(
    _project: string,
    write: boolean,
    fn: (tx: Connection) => Promise<T>,
  ): Promise<T> {
    ensure(!this.closed, 'CLOSED', 'Database closed');
    const prior = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>((r) => {
      release = r;
    });
    await prior;
    try {
      this.assertLocation(this.directory);
      this.sql.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      try {
        const value = await fn(sqliteConnection(this.sql));
        this.assertLocation(this.directory);
        if (write) verifyIdentity(this.sql, this.directory, 'root');
        this.sql.exec('COMMIT');
        return value;
      } catch (e) {
        this.sql.exec('ROLLBACK');
        throw e;
      }
    } finally {
      release();
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.queue;
    this.sql.close();
  }
}

function pgConnection(client: PoolClient): Connection {
  return {
    dialect: 'postgres',
    rows: async (sql, ...params) => (await client.query(sql, params)).rows as Row[],
    run: async (sql, ...params) => (await client.query(sql, params)).rowCount ?? 0,
  };
}
export class TeamDatabase implements Database {
  private constructor(private pool: Pool) {}
  static async open(connectionString: string, initialize = false) {
    const pool = new Pool({
      connectionString,
      max: 12,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 15000,
    });
    pool.on('error', () => {
      /* The next operation reacquires a connection. */
    });
    try {
      if (initialize) await pool.query('BEGIN;' + schema + 'COMMIT;');
      await pool.query('SELECT project FROM cx_projects LIMIT 0');
      return new TeamDatabase(pool);
    } catch (e) {
      await pool.end();
      throw e;
    }
  }
  async destination() {
    const client = await this.pool.connect();
    try {
      // Use the resolved endpoint. Never expose the connection string or hash its password.
      const { rows } = await client.query(
        'SELECT current_database() AS name, current_user AS role',
      );
      return (
        'operator/' +
        digest({ host: client.host, port: client.port, database: rows[0].name, role: rows[0].role })
      );
    } finally {
      client.release();
    }
  }
  async transact<T>(
    project: string,
    write: boolean,
    fn: (tx: Connection) => Promise<T>,
    scope?: WriteScope,
  ): Promise<T> {
    const client = await this.pool.connect();
    let destroy = false;
    try {
      await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if (write && scope) {
        // Project membership changes need an exclusive lock. Work writes share it,
        // then serialize on the work and all request identities in a fixed order.
        await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))', [
          project,
        ]);
        const keys = ['work/' + scope.work, ...scope.requests.map((id) => 'request/' + id)];
        await client.query(
          `SELECT pg_advisory_xact_lock(k) FROM
          (SELECT DISTINCT hashtextextended($1 || '/' || item, 1) AS k
           FROM unnest($2::text[]) AS t(item) ORDER BY k) AS locks`,
          [project, keys],
        );
      } else if (write)
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [project]);
      const result = await fn(pgConnection(client));
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch {
        destroy = true;
      }
      throw e;
    } finally {
      client.release(destroy);
    }
  }
  async close() {
    await this.pool.end();
  }
}
