import { Type } from 'class-transformer';
import {
  IsDate,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateRentalApplicationDto {
  @IsString() @IsNotEmpty() listingId: string;
  // Optional for signed-in buyers — filled from the profile by the service.
  @IsString() @MaxLength(120) @IsOptional() applicantName?: string;
  @IsString() @MaxLength(40) @IsOptional() applicantPhone?: string;
  @IsEmail() @IsOptional() applicantEmail?: string;

  // Sent by older copies of the app and ignored: the rent comes from the
  // listing, and the agent sets any other fee.
  @IsOptional() deposit?: unknown;
  @IsOptional() agencyFee?: unknown;
  @IsOptional() legalFee?: unknown;
  @IsOptional() paymentMethod?: unknown;

  @IsString() @IsNotEmpty() @MaxLength(40) leaseDuration: string;
  @Type(() => Date) @IsDate() startDate: Date;
}
