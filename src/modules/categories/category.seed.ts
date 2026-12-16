import { slugify } from '../../core/utils/slug.js';
import type { SeedContext } from '../module.types.js';

const SAMPLE_CATEGORIES = [
  'Electronics',
  'Computers',
  'Mobile Phones',
  'Home & Garden',
  'Furniture',
  'Kitchen',
  'Books',
  'Stationery',
  'Clothing',
  'Footwear',
  'Accessories',
  'Health & Beauty',
  'Sports & Outdoors',
  'Toys & Games',
  'Automotive',
  'Tools & Hardware',
  'Groceries',
  'Beverages',
  'Pet Supplies',
  'Office Supplies',
  'Music',
  'Movies',
  'Jewelry',
  'Baby Products',
  'Services',
];

/** Idempotent: upserts by slug and never overwrites edits made after the first seed. */
export async function seedSampleCategories({ db, logger }: SeedContext): Promise<void> {
  for (const [index, name] of SAMPLE_CATEGORIES.entries()) {
    const slug = slugify(name);
    await db.category.upsert({
      where: { slug },
      update: {},
      create: {
        name,
        slug,
        description: `Sample category: ${name}`,
        isActive: index % 7 !== 6, // a few inactive rows to demonstrate filtering
      },
    });
  }
  logger.info({ count: SAMPLE_CATEGORIES.length }, 'Sample categories ensured');
}
