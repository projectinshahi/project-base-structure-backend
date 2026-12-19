// ★ SAMPLE MODULE — the reference for new modules (NEW_MODULE_GUIDE.md).
// To remove it, follow NEW_PROJECT_SETUP.md → "Remove the sample module".
import type { AppModule } from '../module.types.js';
import { CATEGORY_PERMISSIONS } from './category.permissions.js';
import { categoriesRouter } from './category.routes.js';
import { seedSampleCategories } from './category.seed.js';

export const categoriesModule: AppModule = {
  name: 'categories',
  router: categoriesRouter,
  permissions: CATEGORY_PERMISSIONS.definitions,
  seedSampleData: seedSampleCategories,
};
