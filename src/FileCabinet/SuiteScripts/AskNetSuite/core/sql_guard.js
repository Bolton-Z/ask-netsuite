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

  function transformOutsideStrings(sql, transformChunk) {
    let out = '';
    let i = 0;
    let buf = '';
    while (i < sql.length) {
      if (sql[i] === "'") {
        if (buf) {
          out += transformChunk(buf);
          buf = '';
        }
        let lit = sql[i++];
        while (i < sql.length) {
          if (sql[i] === "'" && sql[i + 1] === "'") {
            lit += "''";
            i += 2;
            continue;
          }
          lit += sql[i];
          if (sql[i++] === "'") break;
        }
        out += lit;
        continue;
      }
      buf += sql[i++];
    }
    if (buf) out += transformChunk(buf);
    return out;
  }

  function rewriteSuiteQlCompatibility(sql, maxRows = 200) {
    const cap = Math.min(500, Math.max(1, Number(maxRows || 200)));
    let rewritten = transformOutsideStrings(String(sql || ''), (chunk) => chunk
      .replace(/\bIS\s+NOT\s+FALSE\b/gi, "!= 'F'")
      .replace(/\bIS\s+NOT\s+TRUE\b/gi, "!= 'T'")
      .replace(/\bIS\s+FALSE\b/gi, "= 'F'")
      .replace(/\bIS\s+TRUE\b/gi, "= 'T'")
      .replace(/(=|!=|<>)\s*FALSE\b/gi, "$1 'F'")
      .replace(/(=|!=|<>)\s*TRUE\b/gi, "$1 'T'")
      .replace(/\bNOW\s*\(\s*\)/gi, 'SYSDATE')
      .replace(/\bCURRENT_DATE\b/gi, 'SYSDATE')
      .replace(/\bGETDATE\s*\(\s*\)/gi, 'SYSDATE')
      .replace(/\b(?:IFNULL|ISNULL)\s*\(/gi, 'NVL(')
      .replace(/\bILIKE\b/gi, 'LIKE')
      .replace(/(!=|<>)\s*NULL\b/gi, 'IS NOT NULL')
      .replace(/(?<![!<>])=\s*NULL\b/gi, 'IS NULL'));

    const trailingScan = stripCommentsAndStrings(rewritten);
    const limitMatch = trailingScan.match(/\s+LIMIT\s+(\d+)(?:\s+OFFSET\s+\d+)?\s*$/i);
    if (limitMatch) {
      const requested = Math.min(cap, Math.max(1, Number(limitMatch[1])));
      rewritten = rewritten.replace(/\s+LIMIT\s+\d+(?:\s+OFFSET\s+\d+)?\s*$/i, ` FETCH FIRST ${requested} ROWS ONLY`);
    }
    return rewritten.trim();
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

    let normalized = rewriteSuiteQlCompatibility(withoutTrailingSemi, maxRows);
    const normalizedScan = stripCommentsAndStrings(normalized);
    if (
      !/\bFETCH\s+(?:FIRST|NEXT)\s+\d+\s+ROWS?\s+ONLY\b/i.test(normalizedScan)
      && !/\bROWNUM\b/i.test(normalizedScan)
      && !/\bSELECT\s+TOP\s+\d+\b/i.test(normalizedScan)
    ) {
      normalized = `${normalized} FETCH FIRST ${maxRows} ROWS ONLY`;
    }
    return { ok: true, sql: normalized, maxRows };
  }

  return { validateAndNormalizeSql, rewriteSuiteQlCompatibility };
});
