import { resetTestDatabase } from '../../scripts/db-test-reset.js';

/** Runs once before the integration suite: guarded reset + migrate + seed of the TEST database. */
export default async function setup() {
  await resetTestDatabase();
}
