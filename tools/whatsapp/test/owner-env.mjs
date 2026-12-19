// The owner every test runs as (lib/owner.mjs reads it through mcp/src/owner.js): a fixed name and clock, and no
// owner file, so a test reads the same on any machine. Imported first by each test file, and by all.mjs.
process.env.MANA_OWNER_FILE = "/nonexistent/mana-test-owner.json";
process.env.MANA_OWNER_NAME = "Alex Morgan";
process.env.MANA_OWNER_FIRST_NAME = "Alex";
process.env.MANA_OWNER_TZ = "Asia/Singapore";
process.env.MANA_PUBLIC_URL = "https://mana.example.com";
