import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

it("migra enlaces emitidos a huellas conservando ID, vencimiento y uso", async () => {
  const db = new PGlite();
  const token = "c".repeat(64);
  try {
    await db.exec(
      "create table public.tokens_firma(id integer primary key,token text unique not null,expires_at timestamptz,used_at timestamptz)",
    );
    await db.query(
      "insert into tokens_firma values(1,$1,'2030-01-01',null),(2,$2,'2020-01-01','2020-01-02')",
      [token, "d".repeat(64)],
    );
    const migration = readFileSync(
      new URL("../../supabase/migrations/20261214220000_tokens_firma_hash.sql", import.meta.url),
      "utf8",
    );
    await db.exec(migration.slice(0, migration.indexOf("create or replace function")));
    const rows = (
      await db.query<{ id: number; token_hash: string; used_at: unknown }>(
        "select * from tokens_firma order by id",
      )
    ).rows;
    expect(rows[0]?.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(rows[0]?.id).toBe(1);
    expect(rows[0]?.used_at).toBeNull();
    expect(rows[1]?.used_at).not.toBeNull();
    expect(
      (
        await db.query(
          "select column_name from information_schema.columns where table_name='tokens_firma' and column_name='token'",
        )
      ).rows,
    ).toHaveLength(0);
  } finally {
    await db.close();
  }
});
