/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define([], () => {
  const FORBIDDEN_RE = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|MERGE|GRANT|REVOKE|EXEC|EXECUTE|CALL|DECLARE|REPLACE|COPY|UPSERT|INTO)\b/i;

  function stripCommentsAndStrings(sql) {
    let out = '';
    let i = 0;
    while (i < sql.length) {
      if (sql[i] === '-' && sql[i + 1] === '-') {
        while (i < sql.length && sql[i] !== '\n') i++;
        out += ' ';
        continue;
      }
      if (sql[i] === '/' && sql[i + 1] === '*') {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        i += 2;
        out += ' ';
        continue;
      }
      if (sql[i] === "'") {
        i++;
        while (i < sql.length) {
          if (sql[i] === "'" && sql[i + 1] === "'") { i += 2; continue; }
          if (sql[i] === "'") { i++; break; }
          i++;
        }
        out += "''";
        continue;
      }
      out += sql[i++];
    }
    return out;
  }

  function validateAndNormalizeSql(rawSql, options = {}) {
    const maxRows = Math.min(500, Math.max(1, Number(options.maxRows || 200)));
    const original = String(rawSql || '').trim();
    if (!original) return { ok: false, error: 'SQL query is empty' };

    // Remove comments before checking structure so /*...*/ DELETE cannot hide DML
    const strippedRaw = original
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/--[^\r\n]*/g, ' ')
      .trim();

    // Allow a single trailing semicolon only; reject multi-statement semicolons
    const withoutTrailingSemi = strippedRaw.replace(/;\s*$/, '').trim();
    const scanText = stripCommentsAndStrings(withoutTrailingSemi);
    if (scanText.includes(';')) {
      return { ok: false, code: 'MULTI_STATEMENT_BLOCKED', error: 'Multi-statement SQL is forbidden' };
    }
    if (!/^(SELECT|WITH)\b/i.test(scanText)) {
      return { ok: false, code: 'READ_ONLY_VIOLATION', error: 'Only SELECT or WITH read-only SuiteQL queries are allowed' };
    }
    if (FORBIDDEN_RE.test(scanText)) {
      return { ok: false, code: 'FORBIDDEN_SQL_KEYWORD', error: 'Forbidden write/DDL keyword detected in SuiteQL query' };
    }

    let normalized = withoutTrailingSemi;
    if (!/\bFETCH\s+FIRST\s+\d+\s+ROWS?\s+ONLY\b/i.test(scanText) && !/\bROWNUM\b/i.test(scanText)) {
      normalized = `${normalized} FETCH FIRST ${maxRows} ROWS ONLY`;
    }
    return { ok: true, sql: normalized, maxRows };
  }

  return { validateAndNormalizeSql };
});
