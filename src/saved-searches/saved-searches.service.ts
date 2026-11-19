import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SavedSearch } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSavedSearchDto } from './dto/create-saved-search.dto';

@Injectable()
export class SavedSearchesService {
  constructor(private readonly prisma: PrismaService) {}

  private serialize(row: SavedSearch) {
    return {
      id: row.id,
      location: row.location,
      search: row.search,
      type: row.type,
      propertyType: row.propertyType,
      minBeds: row.minBeds,
      minBaths: row.minBaths,
      sort: row.sort,
      createdAt: row.createdAt,
      minPrice: row.minPrice == null ? null : Number(row.minPrice),
      maxPrice: row.maxPrice == null ? null : Number(row.maxPrice),
    };
  }

  async list(userId: string) {
    const rows = await this.prisma.savedSearch.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => this.serialize(row));
  }

  async create(userId: string, dto: CreateSavedSearchDto) {
    if (
      dto.minPrice != null &&
      dto.maxPrice != null &&
      dto.minPrice > dto.maxPrice
    ) {
      throw new BadRequestException(
        'Minimum budget cannot exceed maximum budget',
      );
    }
    const text = (value?: string) => value?.trim().replace(/\s+/g, ' ') || null;
    const criteria = {
      location: text(dto.location),
      search: text(dto.search),
      type: dto.type ?? null,
      propertyType: text(dto.propertyType),
      minPrice: dto.minPrice ?? null,
      maxPrice: dto.maxPrice ?? null,
      minBeds: dto.minBeds || null,
      minBaths: dto.minBaths || null,
      sort: dto.sort ?? 'newest',
    };
    if (
      !Object.entries(criteria).some(
        ([key, value]) => key !== 'sort' && value !== null,
      )
    ) {
      throw new BadRequestException(
        'Choose a location or property filter before saving a search',
      );
    }
    const canonical = Object.fromEntries(
      Object.entries(criteria).map(([key, value]) => [
        key,
        typeof value === 'string' ? value.toLowerCase() : value,
      ]),
    );
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(canonical))
      .digest('hex');
    const row = await this.prisma.savedSearch.upsert({
      where: { userId_fingerprint: { userId, fingerprint } },
      create: {
        ...criteria,
        userId,
        fingerprint,
        minPrice: criteria.minPrice == null ? null : BigInt(criteria.minPrice),
        maxPrice: criteria.maxPrice == null ? null : BigInt(criteria.maxPrice),
      },
      update: {},
    });
    return this.serialize(row);
  }

  async remove(userId: string, id: string) {
    const result = await this.prisma.savedSearch.deleteMany({
      where: { id, userId },
    });
    if (!result.count) throw new NotFoundException('Saved search not found');
    return { success: true };
  }
}
