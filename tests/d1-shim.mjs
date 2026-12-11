// 테스트·가짜 서버용: Cloudflare D1과 같은 모양(prepare·bind·run·all·first·raw·batch·exec)으로 Node 내장 SQLite를 감싸요.
// file을 주면 그 파일에 저장하고, 없으면 메모리에만 둬요. Node 22.13 이상 (node:sqlite).
// D1과 다른 점: raw()에서 이름이 같은 열은 하나로 합쳐져요, 2^53보다 큰 정수는 오류예요.
import { DatabaseSync } from 'node:sqlite';

// 앞의 공백·주석·괄호를 건너뛴 첫 낱말
const lead = (sql) => sql.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|\()*/, '');
const isRead = (sql) => /^(select|with|pragma|values|explain)\b/i.test(lead(sql));
const returnsRows = (sql) => isRead(sql) || /\breturning\b/i.test(sql);
const plain = (row) => (row ? { ...row } : row); // node:sqlite 줄은 prototype이 없어서 보통 객체로

export function makeD1(file = ':memory:') {
  const db = new DatabaseSync(file);
  const statement = (sql, args = []) => {
    const run = () => {
      if (returnsRows(sql)) {
        const results = db.prepare(sql).all(...args).map(plain);
        return { success: true, results, meta: { changes: isRead(sql) ? 0 : results.length } };
      }
      const r = db.prepare(sql).run(...args);
      return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    return {
      bind: (...a) => statement(sql, a),
      run: async () => run(),
      all: async () => ({ success: true, results: db.prepare(sql).all(...args).map(plain), meta: { changes: 0 } }),
      first: async (col) => {
        const row = db.prepare(sql).get(...args) ?? null;
        if (col) return row ? row[col] : null;
        return plain(row);
      },
      raw: async () => db.prepare(sql).all(...args).map((row) => Object.values(row)),
      _run: run,
    };
  };
  return {
    prepare: (sql) => statement(sql),
    // D1의 batch는 한 번에(전부 되거나 전부 안 되거나) 실행돼요
    batch: async (list) => {
      db.exec('BEGIN');
      try {
        const out = list.map((s) => s._run());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    // D1의 exec처럼 한 줄에 한 문장 (여러 줄에 걸친 문장은 실제 D1에서도 안 돼요)
    exec: async (sql) => {
      const lines = sql.split('\n').map((s) => s.trim()).filter(Boolean);
      for (const line of lines) db.exec(line);
      return { count: lines.length, duration: 0 };
    },
    sqlite: db,
  };
}
