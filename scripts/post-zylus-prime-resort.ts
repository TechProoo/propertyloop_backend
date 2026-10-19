/**
 * Post Zylus Prime Resort (Sangotedo) as PropertyLoop stock.
 *
 * A single land listing: 500SQM at ₦85M inside Hopeville Estate, Sangotedo.
 * Uploads the two marketing flyers as photos and the WhatsApp walkthrough as
 * the listing video.
 *
 * ⚠  This writes to the LIVE database and LIVE storage. It is a DRY RUN by
 *    default: it validates, uploads nothing, inserts nothing, prints the plan.
 *
 *    npx ts-node scripts/post-zylus-prime-resort.ts
 *    npx ts-node scripts/post-zylus-prime-resort.ts --confirm
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  Chapter,
  ListingOwnership,
  ListingStatus,
  ListingType,
} from '../generated/prisma/client';

const OWNER_USER_ID = 'cmtz9y96f0004zcuaoqxdtbva'; // ola@propertyloop.ng
const SOURCED_BY_STAFF_ID = 'cmtz9y9aw0005zcuaxsswg8ed';
const CHAPTER = Chapter.LAGOS;

const TITLE = 'Zylus Prime Resort — 500SQM Land, Hopeville Estate Sangotedo';
const PROPERTY_TYPE = 'Land';
const LOCATION = 'Sangotedo, Lagos';
const ADDRESS = 'Inside Hopeville Estate, Sangotedo, Lagos';
const PRICE_NAIRA = 85_000_000;
const SQM = '500';

const FEATURES = [
  'Certificate of Occupancy',
  '12 Months Interest-Free Payment Plan',
  '500 SQM Plot',
  'Initial Deposit ₦10M',
  'Resort Lifestyle',
  'Premium Location',
  'Rapid Appreciation',
  'Gated Estate',
];

const DESCRIPTION = [
  'Own a piece of paradise at Zylus Prime Resort — an exclusive investment opportunity designed for discerning investors and homeowners who desire premium living in one of Lagos\' fastest-growing locations.',
  '',
  'Strategically located inside Hopeville Estate, Sangotedo, Zylus Prime Resort offers more than just land — it offers a lifestyle.',
  '',
  'INVESTMENT DETAILS',
  'Plot Size: 500 SQM',
  'Price: ₦85,000,000',
  'Initial Deposit: ₦10,000,000',
  '',
  'PAYMENT PLAN',
  'Outright Payment: ₦85M (initial deposit ₦10M)',
  '0–12 Months: ₦85M (initial deposit ₦10M, monthly ₦6,250,000)',
  '',
  'Title: Certificate of Occupancy',
  '',
  'Whether you are looking to build your dream home, develop luxury short-let apartments, or secure a high-yield real estate investment, this is an opportunity you do not want to miss.',
  '',
  'A development by Zylus Homes.',
].join('\n');

const priceLabel = (naira: number) =>
  `₦${Math.round(naira).toLocaleString('en-NG')}`;

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
};

async function main() {
  const args = process.argv.slice(2);
  const confirm = args.includes('--confirm');

  const IMAGE_FILES = [
    String.raw`C:\Users\HP\AppData\Local\Temp\claude\c--Users-HP-Desktop-propertyloop\e15b4b63-3eb3-4db7-831d-bb9f7ec57f76\images\3.png`,
    String.raw`C:\Users\HP\AppData\Local\Temp\claude\c--Users-HP-Desktop-propertyloop\e15b4b63-3eb3-4db7-831d-bb9f7ec57f76\images\4.png`,
  ];
  const VIDEO_FILE = String.raw`C:\Users\HP\Downloads\WhatsApp Video 2026-10-18 at 8.05.18 PM.mp4`;

  for (const f of IMAGE_FILES) {
    if (!fs.existsSync(f)) throw new Error(`No such image: ${f}`);
  }
  if (!fs.existsSync(VIDEO_FILE)) throw new Error(`No such video: ${VIDEO_FILE}`);

  const imageBuffers = IMAGE_FILES.map((f) => ({
    path: f,
    buffer: fs.readFileSync(f),
    ext: path.extname(f).toLowerCase(),
    contentType: CONTENT_TYPES[path.extname(f).toLowerCase()]!,
  }));
  const videoBuffer = fs.readFileSync(VIDEO_FILE);
  const videoExt = path.extname(VIDEO_FILE).toLowerCase();
  const videoContentType = CONTENT_TYPES[videoExt] || 'video/mp4';
  const videoMb = (videoBuffer.length / 1024 / 1024).toFixed(1);

  const publicBase = (process.env.R2_PUBLIC_URL || '').replace(/\/$/, '');

  const imageKeys = imageBuffers.map((img) => {
    const key = `listings/${Date.now()}-${crypto.randomBytes(4).toString('hex')}${img.ext}`;
    return { ...img, key, url: `${publicBase}/${key}` };
  });
  const videoKey = `listings-videos/${Date.now()}-${crypto.randomBytes(4).toString('hex')}${videoExt}`;
  const videoUrl = `${publicBase}/${videoKey}`;

  console.log('Zylus Prime Resort — PropertyLoop stock\n');
  console.log(`Title:    ${TITLE}`);
  console.log(`Price:    ${priceLabel(PRICE_NAIRA)}`);
  console.log(`Location: ${LOCATION}`);
  console.log(`Address:  ${ADDRESS}`);
  console.log(`Type:     ${PROPERTY_TYPE} (SALE)`);
  console.log(`Chapter:  ${CHAPTER}  ·  Ownership: HOUSE`);
  console.log(`\nImages (${imageKeys.length}):`);
  for (const img of imageKeys) {
    console.log(`  ${path.basename(img.path)} (${(img.buffer.length / 1024).toFixed(0)} KB) → ${img.url}`);
  }
  console.log(`\nVideo: ${path.basename(VIDEO_FILE)} (${videoMb} MB) → ${videoUrl}`);

  if (!confirm) {
    console.log(
      '\nDry run. Nothing uploaded, nothing written. Re-run with --confirm to publish.',
    );
    return;
  }

  if (!publicBase) throw new Error('R2_PUBLIC_URL is not set');
  for (const v of [
    'R2_ENDPOINT',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET_NAME',
  ]) {
    if (!process.env[v]) throw new Error(`${v} is not set`);
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: (process.env.DIRECT_URL || process.env.DATABASE_URL)!,
    }),
  } as any);

  try {
    const owner = await prisma.user.findUnique({
      where: { id: OWNER_USER_ID },
      select: { id: true, email: true, isActive: true },
    });
    if (!owner) throw new Error(`Owner account ${OWNER_USER_ID} not found`);
    if (!owner.isActive) throw new Error(`Owner ${owner.email} is not active`);
    console.log(`\nOwner: ${owner.email}`);

    const s3 = new S3Client({
      region: 'auto',
      endpoint: process.env.R2_ENDPOINT!,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID!,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });

    // Upload images
    console.log('\nUploading images to R2...');
    for (const img of imageKeys) {
      await s3.send(
        new PutObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: img.key,
          Body: img.buffer,
          ContentType: img.contentType,
        }),
      );
      console.log(`  Uploaded ${path.basename(img.path)} → ${img.url}`);
    }

    // Upload video
    console.log(`\nUploading video (${videoMb} MB) to R2...`);
    await s3.send(
      new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME!,
        Key: videoKey,
        Body: videoBuffer,
        ContentType: videoContentType,
      }),
    );
    console.log(`  Uploaded → ${videoUrl}`);

    // Create listing
    const imageUrls = imageKeys.map((i) => i.url);
    const slug = await uniqueSlug(prisma, TITLE);
    const now = new Date();

    const listing = await prisma.listing.create({
      data: {
        agentId: owner.id,
        sourcedByStaffId: SOURCED_BY_STAFF_ID,
        ownership: ListingOwnership.HOUSE,
        chapter: CHAPTER,
        title: TITLE,
        slug,
        type: ListingType.SALE,
        propertyType: PROPERTY_TYPE,
        priceNaira: BigInt(PRICE_NAIRA),
        priceLabel: priceLabel(PRICE_NAIRA),
        address: ADDRESS,
        location: LOCATION,
        beds: 0,
        baths: 0,
        sqft: SQM,
        description: DESCRIPTION,
        features: FEATURES,
        coverImage: imageUrls[0],
        images: imageUrls,
        videoUrl,
        videoUrls: [videoUrl],
        status: ListingStatus.ACTIVE,
        publishedAt: now,
        units: 1,
      },
      select: { id: true, slug: true, title: true },
    });

    console.log(`\n✓ ${listing.title}`);
    console.log(`    id ${listing.id}  ·  /property/${listing.id}`);
    console.log('\nDone. Live on the website, the app, and under PL stock.');
  } finally {
    await prisma.$disconnect();
  }
}

async function uniqueSlug(prisma: any, title: string): Promise<string> {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'property';
  for (let n = 0; n < 50; n += 1) {
    const slug = n === 0 ? base : `${base}-${n + 1}`;
    const taken = await prisma.listing.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!taken) return slug;
  }
  return `${base}-${Date.now()}`;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
