import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** A buyer rating one product from a delivered order. */
export class CreateReviewDto {
  @IsString() @IsNotEmpty() productId: string;
  @IsInt() @Min(1) @Max(5) rating: number;
  @IsString() @IsOptional() @MaxLength(1000) comment?: string;
}
