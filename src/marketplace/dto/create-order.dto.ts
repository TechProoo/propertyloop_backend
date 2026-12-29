import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateMarketplaceOrderItemDto {
  @IsString() @IsNotEmpty() productId: string;
  @Type(() => Number) @IsInt() @Min(1) quantity: number;

  // Selected variant, e.g. { "Colour": "Olive" }. Free-form but capped by the
  // controller's global validation pipe (whitelist strips unknown top-level keys).
  @IsObject() @IsOptional() options?: Record<string, string>;

  // The code from the agent link that brought the buyer to this store. An
  // unknown code is ignored, so a mistyped link can never block a purchase.
  @IsString() @IsOptional() @MaxLength(40) referralCode?: string;
}

/** A cart to price: what the buyer would pay, without ordering anything. */
export class QuoteMarketplaceOrderDto {
  @IsString() @IsOptional() @MaxLength(40) discountCode?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateMarketplaceOrderItemDto)
  items: CreateMarketplaceOrderItemDto[];
}

export class CreateMarketplaceOrderDto {
  @IsString() @IsNotEmpty() @MaxLength(120) buyerName: string;
  @IsEmail() @MaxLength(160) buyerEmail: string;
  @IsString() @IsNotEmpty() @MaxLength(40) buyerPhone: string;

  @IsString() @IsNotEmpty() @MaxLength(240) address: string;
  @IsString() @IsNotEmpty() @MaxLength(80) city: string;
  @IsString() @IsNotEmpty() @MaxLength(80) state: string;
  @IsString() @IsOptional() @MaxLength(500) notes?: string;

  // A store's code. Takes that store's percentage off its own items.
  @IsString() @IsOptional() @MaxLength(40) discountCode?: string;

  // The total the buyer was shown. If prices or delivery have changed since,
  // the order is refused instead of charging something they did not see.
  @IsInt() @IsOptional() expectedTotal?: number;

  // Mobile/web callers can pass their own return URL (deep link or page). The
  // service wraps a mobile scheme in the https bounce; web callers get the
  // default marketplace confirmation page.
  @IsString() @IsOptional() @MaxLength(400) returnUrl?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateMarketplaceOrderItemDto)
  items: CreateMarketplaceOrderItemDto[];
}
