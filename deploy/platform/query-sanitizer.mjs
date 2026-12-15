import { Buffer } from "node:buffer";

const maxInputBytes = 16_384;
const maxOutputBytes = 8_192;
const identifierPattern = /^[A-Za-z_][A-Za-z_0-9$]{0,62}$/;
const keywords = new Set(
  `all and any array as asc at between by case cast collate conflict cross cube current_date
  current_time current_timestamp default delete desc distinct do else end escape except exists
  false fetch filter first following for from full group grouping groups having ilike in inner
  insert intersect into is isnull join last lateral leading left like limit localtime
  localtimestamp matched materialized merge natural next no not nothing notnull null nulls offset on
  only or order others outer over overlaps partition preceding range recursive returning right
  rollup row rows select set similar some symmetric table tablesample then ties time to trailing
  true unbounded union unique unknown update using uescape values variadic when where window
  with within without zone`.split(/\s+/),
);
// This list contains fixed SQL/PostgREST infrastructure names only. Business objects
// and aliases must be supplied by the application from its static schema catalog.
const technicalIdentifiers = new Set(
  `public pg_catalog current_setting pgrst_source pgrst_source_count pgrst_source_count_t
  pgrst_payload pgrst_body pgrst_select pgrst_ignored_body pgrst_call pgrst_args
  pgrst_args_record pgrst_json pgrst_lateral pgrst_source_limit pgrst_t _postgrest_t json_data excluded
  total_result_set page_total body response_headers response_status response_inserted
  pgrst_inserted inserted pgrst_scalar pgrst_scalar_record
  count sum min max avg coalesce nullif greatest least bool_and bool_or every
  json_agg jsonb_agg json_build_object jsonb_build_object json_object_agg jsonb_object_agg
  row_to_json to_json to_jsonb json_array_elements jsonb_array_elements
  json_array_elements_text jsonb_array_elements_text json_object_keys jsonb_object_keys
  json_populate_record json_populate_recordset jsonb_populate_record jsonb_populate_recordset
  json_to_record jsonb_to_record json_to_recordset jsonb_to_recordset
  array_agg unnest array_length array_upper array_lower array_to_json array_to_string
  string_to_array string_agg length lower upper btrim ltrim rtrim trim replace split_part
  concat concat_ws substring regexp_replace regexp_matches regexp_match position
  abs ceil ceiling floor round trunc mod power sqrt exp ln log sign width_bucket
  date_part date_trunc extract now transaction_timestamp statement_timestamp clock_timestamp
  row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value
  nth_value generate_series generate_subscripts encode decode digest convert_from convert_to
  int int2 int4 int8 integer smallint bigint numeric decimal real float4 float8 double precision
  text varchar character varying char bpchar bool boolean json jsonb uuid date timestamp
  timestamptz time timetz interval bytea name record void citext int4range int8range
  numrange tsrange tstzrange daterange tsvector tsquery regclass regtype regproc
  regprocedure regnamespace inet cidr macaddr point geometry`.split(/\s+/),
);
const forbiddenIdentifiers = new Set(
  `auth vault pg_authid pg_auth_members pg_shadow pg_roles pg_user pg_settings pg_file_settings
  set_config pg_read_file pg_read_binary_file pg_ls_dir lo_import lo_export dblink dblink_exec
  pg_stat_activity pg_stat_statements pg_stat_statements_info pg_stat_statements_reset
  telemetry_database_snapshot telemetry_database_queries pg_get_functiondef
  tokens_firma ad_identidades ad_sesiones password passwd passphrase encrypted_password
  secret secrets decrypted_secrets access_token refresh_token api_key apikey smtp_password
  service_role_key jwt_secret private_key client_secret codigo_otp pin_hash`.split(/\s+/),
);
const initialCommands = new Set(["select", "with", "insert", "update", "delete", "merge"]);
const operators = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "^",
  "=",
  "<",
  ">",
  "<=",
  ">=",
  "<>",
  "!=",
  "||",
  "|",
  "&",
  "#",
  "~",
  "<<",
  ">>",
  "!",
  "!!",
  "@",
  "@>",
  "<@",
  "&&",
  "->",
  "->>",
  "#>",
  "#>>",
  "#-",
  "?",
  "?|",
  "?&",
  "@?",
  "@@",
  "~*",
  "!~",
  "!~*",
  "~~",
  "~~*",
  "!~~",
  "!~~*",
  "=>",
  "::",
  ":=",
]);
const isLetter = (char) => char !== undefined && /[A-Za-z_]/.test(char);
const isDigit = (char) => char !== undefined && /[0-9]/.test(char);
const isIdentifierPart = (char) => char !== undefined && /[A-Za-z_0-9$]/.test(char);
const isOperator = (char) => char !== undefined && /[+\-*/%^=<>|&#~!@?:]/.test(char);
const isWhitespace = (char) => char !== undefined && /[ \t\r\n\f]/.test(char);

function readString(input, quote, escapeBackslash, rejectBackslash) {
  for (let at = quote + 1; at < input.length; at++) {
    if (input[at] === "\\") {
      if (rejectBackslash) return;
      if (escapeBackslash) {
        if (at + 1 >= input.length) return;
        at++;
      }
    } else if (input[at] === "'") {
      if (input[at + 1] === "'") at++;
      else return at + 1;
    }
  }
}

function readNumber(input, start) {
  let at = start;
  const digits = (pattern) => {
    const beginning = at;
    while (at < input.length && pattern.test(input[at])) at++;
    const value = input.slice(beginning, at);
    return (
      value.length > 0 && !value.startsWith("_") && !value.endsWith("_") && !value.includes("__")
    );
  };
  if (input[at] === "0" && /[xob]/i.test(input[at + 1] ?? "")) {
    const base = input[at + 1].toLowerCase();
    at += 2;
    const pattern = base === "x" ? /[0-9a-fA-F_]/ : base === "o" ? /[0-7_]/ : /[01_]/;
    if (!digits(pattern)) return;
  } else {
    if (input[at] !== "." && !digits(/[0-9_]/)) return;
    if (input[at] === ".") {
      at++;
      if (isDigit(input[at])) {
        if (!digits(/[0-9_]/)) return;
      } else if (input[start] === ".") return;
    }
    if (input[at] === "e" || input[at] === "E") {
      at++;
      if (input[at] === "+" || input[at] === "-") at++;
      if (!digits(/[0-9_]/)) return;
    }
  }
  // Avoid treating a malformed number plus an arbitrary suffix as two tokens.
  if (isIdentifierPart(input[at]) || input[at] === ".") return;
  return at;
}

function permittedSettings(tokens) {
  for (let at = 0; at < tokens.length; at++) {
    if (tokens[at].identifier !== "current_setting") continue;
    const argument = tokens[at + 2];
    if (tokens[at + 1]?.text !== "(" || !(argument?.setting || argument?.parameter)) return false;
    let end = at + 3;
    if (tokens[end]?.text === ",") {
      const missingOk = tokens[++end];
      if (!missingOk?.parameter && !["true", "false"].includes(missingOk?.identifier)) return false;
      end++;
    }
    if (tokens[end]?.text !== ")") return false;
  }
  return true;
}

/**
 * Redacts one real PostgreSQL statement for telemetry; never executes SQL.
 * Only catalogued identifiers and known SQL syntax survive. Pass business object,
 * column, function and alias names using a trusted static allowedIdentifiers Set.
 * Unknown syntax/identifiers are omitted rather than guessed. This bounded lexer
 * is not a SQL parser and does not reconstruct statements from HTTP operations.
 * Plain strings containing backslashes are omitted because their interpretation
 * depends on standard_conforming_strings; explicit E/U& strings are supported.
 */
export function sanitizePostgresQuery(input, options = {}) {
  if (
    typeof input !== "string" ||
    !input.length ||
    input.length > maxInputBytes ||
    Buffer.byteLength(input, "utf8") > maxInputBytes ||
    input.includes("\0")
  )
    return;
  if (
    !options ||
    typeof options !== "object" ||
    (options.allowedIdentifiers !== undefined && !(options.allowedIdentifiers instanceof Set))
  )
    return;
  const allowed = options.allowedIdentifiers;
  const tokens = [];
  const nesting = [];
  let at = 0;
  let terminated = false;
  let outputLength = 0;
  const append = (token) => {
    outputLength += token.text.length + (tokens.length ? 1 : 0);
    if (outputLength > maxOutputBytes) return false;
    tokens.push(token);
    return true;
  };
  while (at < input.length) {
    const char = input[at];
    if (isWhitespace(char)) {
      at++;
      continue;
    }
    if (input.startsWith("--", at)) {
      at += 2;
      while (at < input.length && input[at] !== "\n" && input[at] !== "\r") at++;
      continue;
    }
    if (input.startsWith("/*", at)) {
      let depth = 1;
      at += 2;
      while (at < input.length && depth) {
        if (input.startsWith("/*", at)) {
          depth++;
          at += 2;
        } else if (input.startsWith("*/", at)) {
          depth--;
          at += 2;
        } else at++;
        if (depth > 32) return;
      }
      if (depth) return;
      continue;
    }
    if (terminated) return;
    if (char === ";") {
      if (!tokens.length || nesting.length) return;
      terminated = true;
      at++;
      continue;
    }
    let quote = at;
    let prefix = "";
    if (/[eEnNbBxX]/.test(char) && input[at + 1] === "'") {
      prefix = char.toLowerCase();
      quote++;
    } else if ((char === "u" || char === "U") && input[at + 1] === "&" && input[at + 2] === "'") {
      prefix = "u&";
      quote += 2;
    }
    if (input[quote] === "'") {
      const end = readString(input, quote, prefix === "e", prefix !== "e" && prefix !== "u&");
      if (end === undefined) return;
      const literal = input.slice(at, end);
      if (
        !append({
          text: "?",
          setting: literal === "'response.headers'" || literal === "'response.status'",
        })
      )
        return;
      at = end;
      continue;
    }
    if (char === "$" && isDigit(input[at + 1])) {
      let end = at + 1;
      while (isDigit(input[end])) end++;
      if (input[at + 1] === "0" || isIdentifierPart(input[end])) return;
      if (!append({ text: "?", parameter: true })) return;
      at = end;
      continue;
    }
    if (char === "$") {
      let end = at + 1;
      if (input[end] !== "$") {
        if (!isLetter(input[end])) return;
        end++;
        while (isLetter(input[end]) || isDigit(input[end])) end++;
      }
      if (input[end] !== "$") return;
      const delimiter = input.slice(at, end + 1);
      const close = input.indexOf(delimiter, end + 1);
      if (close < 0 || !append({ text: "?" })) return;
      at = close + delimiter.length;
      continue;
    }
    if (isDigit(char) || (char === "." && isDigit(input[at + 1]))) {
      const end = readNumber(input, at);
      if (end === undefined || !append({ text: "?" })) return;
      at = end;
      continue;
    }
    if (char === '"' || isLetter(char)) {
      const quoted = char === '"';
      let end = at + 1;
      if (quoted) {
        while (end < input.length && input[end] !== '"') end++;
        if (end === input.length || input[end + 1] === '"') return;
      } else {
        while (isIdentifierPart(input[end])) end++;
      }
      const value = input.slice(at + (quoted ? 1 : 0), end);
      if (!identifierPattern.test(value)) return;
      const lower = value.toLowerCase();
      if (forbiddenIdentifiers.has(lower)) return;
      const keyword = !quoted && keywords.has(lower);
      const catalogued =
        technicalIdentifiers.has(quoted ? value : lower) || allowed?.has(quoted ? value : lower);
      if (!keyword && !catalogued) return;
      const text = quoted ? `"${value}"` : keyword ? lower.toUpperCase() : lower;
      if (!append({ text, identifier: lower, keyword })) return;
      at = end + (quoted ? 1 : 0);
      continue;
    }
    if (char === "(" || char === "[") {
      if (nesting.length >= 64) return;
      nesting.push(char);
      if (!append({ text: char })) return;
      at++;
      continue;
    }
    if (char === ")" || char === "]") {
      if (nesting.pop() !== (char === ")" ? "(" : "[")) return;
      if (!append({ text: char })) return;
      at++;
      continue;
    }
    if (char === "," || char === ".") {
      if (!append({ text: char })) return;
      at++;
      continue;
    }
    if (isOperator(char)) {
      let end = at + 1;
      while (isOperator(input[end]) && !input.startsWith("--", end) && !input.startsWith("/*", end))
        end++;
      const operator = input.slice(at, end);
      if (!operators.has(operator) || !append({ text: operator })) return;
      at = end;
      continue;
    }
    return;
  }
  if (
    nesting.length ||
    tokens.length < 2 ||
    !tokens[0].keyword ||
    !initialCommands.has(tokens[0].identifier) ||
    ["::", ":=", ",", "."].includes(tokens.at(-1).text) ||
    !permittedSettings(tokens)
  )
    return;
  return tokens.map((token) => token.text).join(" ");
}
