/**
 * Give service vendors who really sell products a marketplace store, so they
 * stay visible while service providers are hidden (src/common/service-vendors.ts).
 *
 * Every word shown comes from the vendor's own profile. Their account, service
 * profile and jobs are left as they are, and anyone who already has a store is
 * skipped, so running it twice is safe.
 *
 * ⚠  Writes to the LIVE database. DRY RUN by default.
 *
 *    npx ts-node scripts/move-sellers-to-marketplace.ts
 *    npx ts-node scripts/move-sellers-to-marketplace.ts --confirm
 *
 * If the database host is not found: add -r ./scripts/_dns-fallback.js
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL!,
  }),
} as any);

type Seller = { id: string; category: string; tagline: string };

const SELLERS: Seller[] = [
  {
    id: 'cmpb3xubu001i1cp9yszzh1aj', // Winnyz furniture and interiors
    category: 'Furniture & Interiors',
    tagline: 'Kitchen cabinets, wardrobes, TV wall panels, bed frames and doors',
  },
  {
    id: 'cmpgww5v8000s1cmkycjxx4r3', // A1 plus Furniture and Interior
    category: 'Furniture & Interiors',
    tagline: 'Furniture and interiors',
  },
  {
    id: 'cmolohel5000128bhuha8b4yf', // Paul Ubah
    category: 'Lighting & Decor',
    tagline: 'Chandeliers, wall brackets, switches, sockets and cables',
  },
  {
    id: 'cmp3tgb7f000z1cmr0m1ldbyi', // Kachi tiles resources
    category: 'Building Materials',
    tagline: 'Tiles',
  },
  {
    id: 'cmv1ejo9q002t2kqqtkrf6b31', // Aregbesola Micheal Ayorinde
    category: 'Building Materials',
    tagline: 'Blocks, cement and rings',
  },
  {
    id: 'cmux5805k00032kqqyi832cb6', // Adejinmi Jelili Oladimeji
    category: 'Furniture & Interiors',
    tagline: 'Furniture equipment',
  },
  {
    id: 'cmtgxixwn001j2kob2icb19v4', // Olaoluwa ("We sell various type of goods")
    category: 'Lighting & Decor',
    tagline: 'We sell various types of goods',
  },
];

const clean = (s?: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();
const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') ||
  'store';

async function main() {
  const confirm = process.argv.includes('--confirm');
  for (const seller of SELLERS) {
    const user = await prisma.user.findFirst({
      where: { id: seller.id, role: 'VENDOR', isActive: true, deletedAt: null },
      include: { vendorProfile: true, ownedStores: true },
    });
    if (!user) {
      console.log(`– ${seller.id}: no active vendor, skipped`);
      continue;
    }
    if (user.ownedStores.length) {
      const has = user.ownedStores.map((s) => `${s.slug}${s.active ? '' : ' (hidden)'}`);
      console.log(`– ${clean(user.name)}: already has ${has.join(', ')}, skipped`);
      continue;
    }
    const profile = user.vendorProfile;
    const photos = profile?.portfolioImages ?? [];
    const name = clean(user.name).slice(0, 80);
    let slug = slugify(name);
    for (let i = 2; await prisma.marketplaceStore.findUnique({ where: { slug } }); i++) {
      slug = `${slugify(name)}-${i}`;
    }
    const area = clean(profile?.serviceArea) || clean(user.location);
    const data = {
      ownerUserId: user.id,
      slug,
      name,
      tagline: seller.tagline,
      bio:
        clean(user.bio) ||
        `${seller.tagline}.${area ? ` Based in ${area.replace(/[.,\s]+$/, '')}.` : ''}`,
      // Blank is fine: the storefront shows the store's initials instead.
      logo: user.avatarUrl || photos[0] || '',
      banner: profile?.bannerImage || photos[1] || photos[0] || '',
      category: seller.category,
      location: (area || 'Nigeria').slice(0, 120),
      phone: user.phone ?? '',
      email: user.email,
      deliveryAreas: [],
    };
    if (confirm) await prisma.marketplaceStore.create({ data });
    console.log(
      `${confirm ? '✓ created' : '• would create'} /store/${slug}\n    ${name} | ${data.category} | ${data.tagline}\n    ${data.location} | logo ${data.logo ? 'yes' : 'NO'} | banner ${data.banner ? 'yes' : 'NO'} | phone ${data.phone ? 'yes' : 'NO'}`,
    );
  }
  if (!confirm) console.log('\nDry run. Nothing was written.');
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
