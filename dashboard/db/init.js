#!/usr/bin/env node
// Apply schema.sql to the cockpit's DB (mcp/src/paths.js finds it), idempotent.
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { manaPaths } from "../../mcp/src/paths.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = manaPaths().db;
const SCHEMA_PATH = join(__dirname, "schema.sql");

function main() {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const db = new Database(DB_PATH);
  db.exec(schema);
  console.log(`Applied schema to ${DB_PATH}`);
  db.close();
}

main();
