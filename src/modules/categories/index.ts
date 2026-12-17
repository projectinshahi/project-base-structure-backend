// ★ SAMPLE MODULE — reference implementation of the recommended module pattern.
// Remove: delete this folder + its line in src/modules/registry.ts + the Category model
// (docs/NEW_PROJECT.md → "Removing the sample module").
import type { AppModule } from '../module.types.js';
import { CATEGORY_PERMISSIONS } from './category.permissions.js';
import { seedSampleCategories } from './category.seed.js';

// Routes (CRUD) arrive in Phase 7.
export const categoriesModule: AppModule = {
  name: 'categories',
  permissions: CATEGORY_PERMISSIONS.definitions,
  seedSampleData: seedSampleCategories,
};
