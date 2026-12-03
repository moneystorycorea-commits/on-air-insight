// 테스트 전용 D1 에뮬레이터(node:sqlite). Cloudflare D1의 실제 동작을 대체하지 않는다.
// 의도: batch() = 단일 트랜잭션(하나라도 실패하면 전부 롤백) — D1 문서의 의미를 그대로 흉내 낸다.
// 실제 D1(로컬 Miniflare/원격)에서의 재검증은 docs/b2b/release-gates.md의 미완료 항목이다.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

const norm = (sql) => sql.replace(/\?(\d+)/g, '?$1');

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = norm(sql); this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args); }
  _p() { return this.db.raw.prepare(this.sql); }
  _check() { if (this.db.failNext && this.db.failNext(this.sql)) throw new Error('injected failure'); }
  async first(col) { this._check(); const r = this._p().get(...this.args); return r ? (col ? r[col] : { ...r }) : null; }
  async all() { this._check(); return { results: this._p().all(...this.args).map((r) => ({ ...r })), success: true }; }
  async run() { this._check(); const r = this._p().run(...this.args); return { success: true, meta: { changes: r.changes } }; }
  _runSync() { this._check(); return this._p().run(...this.args); }
}

export function createD1(migrationsDir) {
  const raw = new DatabaseSync(':memory:');
  const db = {
    raw, failNext: null,
    prepare(sql) { return new Stmt(db, sql); },
    async batch(stmts) {
      raw.exec('BEGIN');
      try {
        const out = stmts.map((s) => { s._runSync(); return { success: true }; });
        raw.exec('COMMIT');
        return out;
      } catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
    async exec(sql) { raw.exec(sql); }
  };
  if (migrationsDir) for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) raw.exec(fs.readFileSync(`${migrationsDir}/${f}`, 'utf8'));
  return db;
}
