/**
 * Publish the supplied Atlantic Layout Estate terrace duplex as house stock.
 * Default: preview only. Use --confirm to upload images and publish.
 * No email or community-feed broadcast is sent by this script.
 *
 * npx ts-node scripts/post-atlantic-layout-terrace.ts --images-dir=/local/photos
 * npx ts-node scripts/post-atlantic-layout-terrace.ts --images-dir=/local/photos --confirm
 */
import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  Chapter,
  ListingOwnership,
  ListingStatus,
  ListingType,
} from '../generated/prisma/client';
import * as sharp from 'sharp';

const OWNER_USER_ID = 'cmtz9y96f0004zcuaoqxdtbva';
const SOURCED_BY_STAFF_ID = 'cmtz9y9aw0005zcuaxsswg8ed';
const TITLE = '4-Bedroom Terrace Duplex, Atlantic Layout Estate, Ajah';
const SLUG = '4-bedroom-terrace-duplex-atlantic-layout-estate-ajah';
const ADDRESS =
  'Atlantic Layout Estate, General Paint Bus Stop, After Abraham Adesanya, Ajah, Lagos';
const PRICE = 200_000_000;
const FILES = [
  'WhatsApp Image 2026-11-14 at 10.35.09 AM (2).jpeg', // Exterior and ₦200M flyer.
  'WhatsApp Image 2026-11-14 at 10.35.08 AM.jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.09 AM (1).jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.10 AM.jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.09 AM.jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.10 AM (1).jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.11 AM.jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.09 AM (3).jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.10 AM (2).jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.10 AM (3).jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.10 AM (4).jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.11 AM (1).jpeg',
  'WhatsApp Image 2026-11-14 at 10.35.11 AM (2).jpeg', // Payment-plan flyer.
];
const DESCRIPTION = [
  '4-BEDROOM TERRACE DUPLEX!',
  '',
  'More than just four bedrooms, this is an opportunity to own a home that gives your family room to grow, room to connect and room to enjoy the finer things in everyday living.',
  '',
  'With its spacious layout, well-considered design and impressive finishing, this property brings together the comfort, functionality and elegance that make a house worth calling home.',
  '',
  `Location: ${ADDRESS}.`,
  '',
  'ASKING PRICE',
  '₦200,000,000.',
  '',
  'PAYMENT PLANS (as shown on the supplied flyer)',
  'Initial deposit: 40%.',
  '6-month plan: ₦210,000,000 total.',
  '9-month plan: ₦215,000,000 total.',
  '12-month plan: ₦220,000,000 total.',
  '',
  'ESTATE FEATURES',
  'Good road · 24/7 security · swimming pool · 18–24 hours power supply · children’s playground · treated water.',
  '',
  'For enquiries and inspection arrangements, kindly reach out through PropertyLoop.',
].join('\n');

async function main() {
  const confirm = process.argv.includes('--confirm');
  const imagesArg = process.argv.find((arg) => arg.startsWith('--images-dir='));
  if (!imagesArg) throw new Error('Pass --images-dir=/local/photos');
  const directory = path.resolve(imagesArg.slice('--images-dir='.length));
  const publicBase = process.env.R2_PUBLIC_URL?.replace(/\/$/, '');
  if (!publicBase) throw new Error('R2_PUBLIC_URL is not configured');
  const uploads = await Promise.all(
    FILES.map(async (filename) => {
      const buffer = fs.readFileSync(path.join(directory, filename));
      const metadata = await sharp(buffer).metadata();
      if (metadata.format !== 'jpeg' || !metadata.width || !metadata.height)
        throw new Error(`Invalid JPEG: ${filename}`);
      const digest = createHash('sha256').update(buffer).digest('hex');
      const key = `listings/atlantic-layout-terrace-${digest.slice(0, 24)}.jpg`;
      return { filename, buffer, key, url: `${publicBase}/${key}` };
    }),
  );
  console.log(
    JSON.stringify(
      {
        mode: confirm ? 'publish' : 'preview',
        title: TITLE,
        priceNaira: PRICE,
        address: ADDRESS,
        bedrooms: 4,
        bathrooms: 'Not supplied; left unspecified',
        ownership: 'HOUSE',
        imageCount: uploads.length,
        cover: FILES[0],
        paymentPlans: {
          depositPercent: 40,
          sixMonths: 210000000,
          nineMonths: 215000000,
          twelveMonths: 220000000,
        },
        verified: false,
        description: DESCRIPTION,
      },
      null,
      2,
    ),
  );
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL,
      max: 1,
    }),
  });
  try {
    const existing = await prisma.listing.findUnique({
      where: { slug: SLUG },
      select: {
        id: true,
        title: true,
        priceNaira: true,
        ownership: true,
        images: true,
        status: true,
      },
    });
    if (existing) {
      if (
        existing.ownership !== ListingOwnership.HOUSE ||
        existing.priceNaira !== BigInt(PRICE) ||
        existing.images.length !== uploads.length
      ) {
        throw new Error(
          'A listing already uses this slug with different details; inspect before updating',
        );
      }
      console.log(
        JSON.stringify({
          alreadyExists: true,
          id: existing.id,
          url: `https://propertyloop.ng/property/${existing.id}`,
          status: existing.status,
        }),
      );
      return;
    }
    const [owner, staff, similar] = await Promise.all([
      prisma.user.findUnique({
        where: { id: OWNER_USER_ID },
        select: { id: true, isActive: true, deletedAt: true },
      }),
      prisma.staffProfile.findUnique({
        where: { id: SOURCED_BY_STAFF_ID },
        select: { id: true },
      }),
      prisma.listing.findMany({
        where: {
          ownership: ListingOwnership.HOUSE,
          address: { contains: 'Atlantic Layout', mode: 'insensitive' },
        },
        select: { id: true, title: true, status: true },
      }),
    ]);
    if (!owner?.isActive || owner.deletedAt)
      throw new Error('PropertyLoop stock owner is unavailable');
    if (!staff)
      throw new Error('Expected stock attribution profile is unavailable');
    if (similar.length)
      throw new Error(
        'Existing Atlantic Layout stock needs duplicate review before publishing',
      );
    if (!confirm) {
      console.log('Preview complete. No images uploaded or records written.');
      return;
    }
    for (const key of [
      'R2_ENDPOINT',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_BUCKET_NAME',
    ]) {
      if (!process.env[key])
        throw new Error(`Missing storage configuration: ${key}`);
    }
    const s3 = new S3Client({
      region: 'auto',
      endpoint: process.env.R2_ENDPOINT,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID!,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
    for (const [index, upload] of uploads.entries()) {
      await s3.send(
        new PutObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: upload.key,
          Body: upload.buffer,
          ContentType: 'image/jpeg',
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      );
      const stored = await s3.send(
        new HeadObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: upload.key,
        }),
      );
      if (stored.ContentLength !== upload.buffer.length)
        throw new Error('Uploaded image size verification failed');
      console.log(`Uploaded and verified photo ${index + 1}/${uploads.length}`);
    }
    const listing = await prisma.listing.create({
      data: {
        agentId: owner.id,
        sourcedByStaffId: staff.id,
        ownership: ListingOwnership.HOUSE,
        chapter: Chapter.LAGOS,
        title: TITLE,
        slug: SLUG,
        type: ListingType.SALE,
        propertyType: 'House',
        priceNaira: BigInt(PRICE),
        priceLabel: '₦200,000,000',
        address: ADDRESS,
        location: 'Ajah, Lagos',
        beds: 4,
        baths: 0,
        sqft: '',
        description: DESCRIPTION,
        features: [
          '4 Bedrooms',
          'Terrace Duplex',
          'Good Road',
          '24/7 Security',
          'Swimming Pool',
          '18–24 Hours Power Supply',
          'Children’s Playground',
          'Treated Water',
          'Payment Plan Available',
        ],
        coverImage: uploads[0].url,
        images: uploads.map((upload) => upload.url),
        status: ListingStatus.ACTIVE,
        verified: false,
        publishedAt: new Date(),
        units: 1,
      },
      select: {
        id: true,
        title: true,
        status: true,
        ownership: true,
        priceNaira: true,
        images: true,
      },
    });
    const summary = {
      id: listing.id,
      title: listing.title,
      status: listing.status,
      ownership: listing.ownership,
      priceNaira: Number(listing.priceNaira),
      images: listing.images.length,
      url: `https://propertyloop.ng/property/${listing.id}`,
    };
    fs.writeFileSync(
      path.join(directory, 'published.json'),
      JSON.stringify(summary, null, 2),
    );
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Publication failed');
  process.exitCode = 1;
});
