import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ListingType } from '../../../generated/prisma/client';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

export class CreateSavedSearchDto {
  @Transform(trimmed)
  @IsString()
  @MaxLength(200)
  @IsOptional()
  location?: string;

  @Transform(trimmed)
  @IsString()
  @MaxLength(200)
  @IsOptional()
  search?: string;

  @IsEnum(ListingType)
  @IsOptional()
  type?: ListingType;

  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  @IsOptional()
  propertyType?: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  @IsOptional()
  minPrice?: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  @IsOptional()
  maxPrice?: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  @IsOptional()
  minBeds?: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  @IsOptional()
  minBaths?: number;

  @IsIn(['newest', 'price_asc', 'price_desc', 'top_rated'])
  @IsOptional()
  sort?: string;
}
