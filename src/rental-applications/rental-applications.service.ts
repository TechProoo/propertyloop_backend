import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  EscrowStatus,
  ListingStatus,
  ListingType,
  Prisma,
  RentalApplicationStatus,
} from '../../generated/prisma/client';
import { CreateRentalApplicationDto } from './dto/create-rental-application.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification-types';
import { HouseEnquiryService } from '../stock-alerts/house-enquiry.service';
import { MailService } from '../mail/mail.service';
import { sendPlainEmail } from '../mail/plain-email';
import { stayDay } from '../shortlet-bookings/stay-dates';
import { honest, UNANSWERED } from './application-status';

/** The money columns are 32-bit. */
const MAX_RENT = 2_147_483_647;

const LISTING_CARD = {
  select: {
    id: true,
    title: true,
    coverImage: true,
    location: true,
    address: true,
    priceLabel: true,
    period: true,
    agentId: true,
    agent: { select: { id: true, name: true, phone: true } },
  },
} as const;

const moveInLabel = (date: Date) =>
  date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

/**
 * Someone asks to rent a home and its agent accepts or declines. PropertyLoop
 * takes no payment and holds no lease, so an application never claims either.
 */
@Injectable()
export class RentalApplicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    @Optional() private readonly houseEnquiry?: HouseEnquiryService,
  ) {}

  async create(dto: CreateRentalApplicationDto, buyerUserId?: string) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: dto.listingId },
      include: { agent: { select: { id: true, email: true } } },
    });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.type !== ListingType.RENT) {
      throw new BadRequestException('This listing is not for rent');
    }
    if (listing.status !== ListingStatus.ACTIVE) {
      throw new BadRequestException('This home is not taking applications');
    }
    if (buyerUserId && buyerUserId === listing.agentId) {
      throw new BadRequestException('You cannot apply for your own listing');
    }
    const startDate = stayDay(new Date(dto.startDate));
    if (startDate < stayDay(new Date())) {
      throw new BadRequestException('Move-in cannot be in the past');
    }

    // Signed-in applicants fall back to their profile for contact details.
    let applicantName = dto.applicantName?.trim();
    let applicantPhone = dto.applicantPhone?.trim();
    let applicantEmail = dto.applicantEmail?.trim();
    if (buyerUserId) {
      const user = await this.prisma.user.findUnique({
        where: { id: buyerUserId },
        select: { name: true, phone: true, email: true },
      });
      applicantName = applicantName || user?.name || undefined;
      applicantPhone = applicantPhone || user?.phone || undefined;
      applicantEmail = applicantEmail || user?.email || undefined;
    }
    if (!applicantName) {
      throw new BadRequestException('A name is required to apply');
    }
    if (!applicantPhone) {
      throw new BadRequestException('A phone number is required to apply');
    }

    if (buyerUserId) {
      const asked = await this.prisma.rentalApplication.findFirst({
        where: { listingId: listing.id, buyerUserId, ...UNANSWERED },
        select: { id: true },
      });
      if (asked) {
        throw new ConflictException(
          'You already applied for this home. The agent has your application',
        );
      }
    }

    const rent = Number(listing.priceNaira);
    if (rent > MAX_RENT) {
      throw new BadRequestException(
        'This home cannot be applied for here. Message the agent instead',
      );
    }

    const leaseDuration = dto.leaseDuration.trim();
    const application = await this.prisma.rentalApplication.create({
      data: {
        listingId: listing.id,
        buyerUserId,
        applicantName,
        applicantPhone,
        applicantEmail,
        deposit: rent,
        // Set by the agent, outside PropertyLoop.
        agencyFee: 0,
        legalFee: 0,
        serviceFee: 0,
        total: rent,
        leaseDuration,
        startDate,
        escrowStatus: EscrowStatus.NONE,
        status: RentalApplicationStatus.PENDING,
      },
      include: { listing: LISTING_CARD },
    });

    const wish = `${leaseDuration}, moving in ${moveInLabel(startDate)}`;
    void this.notifications.notify({
      userId: listing.agentId,
      type: NotificationType.RENTAL_APPLIED,
      title: 'New rental application',
      body: `${applicantName} (${applicantPhone}) applied to rent ${listing.title}. ${wish}`,
      data: { applicationId: application.id, listingId: listing.id },
    });
    this.houseEnquiry?.record({
      listingId: listing.id,
      kind: 'APPLICATION',
      name: applicantName,
      phone: applicantPhone,
      email: applicantEmail,
      message: wish,
      buyerUserId,
    });
    sendPlainEmail(
      this.mail,
      listing.agent?.email,
      `Rental application from ${applicantName}`,
      [
        `${applicantName} applied to rent ${listing.title}.`,
        wish,
        `Phone: ${applicantPhone}`,
        'Accept or decline it under Viewings in your PropertyLoop dashboard.',
      ],
    );
    return application;
  }

  listForBuyer(buyerUserId: string, page = 1, limit = 24) {
    return this.page({ buyerUserId }, page, limit);
  }

  listReceived(agentId: string, page = 1, limit = 50) {
    return this.page({ listing: { agentId } }, page, limit);
  }

  async getById(id: string, userId: string) {
    const application = await this.find(id);
    if (
      application.buyerUserId !== userId &&
      application.listing.agentId !== userId
    ) {
      throw new ForbiddenException('You can only view your own applications');
    }
    return honest(application);
  }

  /**
   * The agent's answer. Accepting leaves other applications open: the home is
   * only gone once the agent marks the listing as rented. An accepted
   * application can still be declined if it falls through.
   */
  async answer(id: string, agentId: string, accept: boolean) {
    const application = await this.find(id);
    if (application.listing.agentId !== agentId) {
      throw new ForbiddenException(
        'You can only answer applications for your own listings',
      );
    }
    await this.move(
      id,
      accept ? UNANSWERED : this.open,
      accept
        ? RentalApplicationStatus.ACTIVE
        : RentalApplicationStatus.CANCELLED,
      'This application has already been answered',
    );

    const { title } = application.listing;
    const heading = accept
      ? 'Your rental application was accepted'
      : 'Rental application declined';
    const body = accept
      ? `The agent accepted your application for ${title}`
      : `The agent can't take your application for ${title}`;
    if (application.buyerUserId) {
      void this.notifications.notify({
        userId: application.buyerUserId,
        type: accept
          ? NotificationType.RENTAL_ACCEPTED
          : NotificationType.RENTAL_DECLINED,
        title: heading,
        body,
        data: { applicationId: id, listingId: application.listingId },
      });
    }
    sendPlainEmail(this.mail, application.applicantEmail, heading, [
      `${body}.`,
      accept
        ? 'Agree the lease, fees and payment directly with the agent. See the home before you pay anyone. PropertyLoop has not taken any money for this.'
        : 'You have not been charged. Other homes to rent are on PropertyLoop.',
    ]);
    return honest(await this.find(id));
  }

  async cancel(id: string, userId: string) {
    const application = await this.find(id);
    if (application.buyerUserId !== userId) {
      throw new ForbiddenException('Not your application');
    }
    await this.move(
      id,
      this.open,
      RentalApplicationStatus.CANCELLED,
      'This application cannot be withdrawn',
    );
    void this.notifications.notify({
      userId: application.listing.agentId,
      type: NotificationType.RENTAL_WITHDRAWN,
      title: 'Rental application withdrawn',
      body: `${application.applicantName} withdrew their application for ${application.listing.title}`,
      data: { applicationId: id, listingId: application.listingId },
    });
    return honest(await this.find(id));
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  /** Waiting or accepted. */
  private readonly open = {
    status: {
      notIn: [
        RentalApplicationStatus.CANCELLED,
        RentalApplicationStatus.COMPLETED,
      ],
    },
  } satisfies Prisma.RentalApplicationWhereInput;

  private async find(id: string) {
    const application = await this.prisma.rentalApplication.findUnique({
      where: { id },
      include: { listing: LISTING_CARD },
    });
    if (!application) throw new NotFoundException('Application not found');
    return application;
  }

  private async move(
    id: string,
    from: Prisma.RentalApplicationWhereInput,
    status: RentalApplicationStatus,
    refusal: string,
  ) {
    const { count } = await this.prisma.rentalApplication.updateMany({
      where: { id, ...from },
      data: { status, signedAt: null, escrowStatus: EscrowStatus.NONE },
    });
    if (!count) throw new BadRequestException(refusal);
  }

  private async page(
    where: Prisma.RentalApplicationWhereInput,
    page: number,
    limit: number,
  ) {
    const take = Math.min(Math.max(limit, 1), 100);
    const [items, total] = await Promise.all([
      this.prisma.rentalApplication.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (Math.max(page, 1) - 1) * take,
        take,
        include: { listing: LISTING_CARD },
      }),
      this.prisma.rentalApplication.count({ where }),
    ]);
    return {
      items: items.map(honest),
      total,
      page,
      limit: take,
      pages: Math.ceil(total / take),
    };
  }
}
