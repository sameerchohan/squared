// Runs before any test file imports @/db, so the app's pool connects to the
// test database rather than whatever DATABASE_URL happens to be set.
import { checkResetTarget } from "../../scripts/deploy-target.mjs";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at a throwaway database: these tests delete every row."
  );
}

// The same guard as seed.mjs --reset: a local database is fine, anything else
// has to be shown not to be production.
const verdict = checkResetTarget(url, process.env);
if (!verdict.ok) {
  throw new Error(`Refusing to run database tests: ${verdict.reason}`);
}

process.env.DATABASE_URL = url;
