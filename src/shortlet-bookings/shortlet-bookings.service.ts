import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  EscrowStatus,
  ListingStatus,
  ListingType,
  Prisma,
  ShortletBookingStatus,
} from '../../generated/prisma/client';
import { CreateShortletBookingDto } from './dto/create-shortlet-booking.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification-types';
import { HouseEnquiryService } from '../stock-alerts/house-enquiry.service';
import { MailService } from '../mail/mail.service';
import { nightsBetween, stayDay, stayLabel } from './stay-dates';

const MAX_NIGHTS = 90;
/** The money columns are 32-bit. */
const MAX_TOTAL = 2_147_483_647;

/** Bookings that hold their dates. A request does not, until it is accepted. */
const HOLDS_DATES = [
  ShortletBookingStatus.CONFIRMED,
  ShortletBookingStatus.CHECKED_IN,
];

const LISTING_CARD = {
  select: {
    id: true,
    title: true,
    coverImage: true,
    location: true,
    address: true,
    priceLabel: true,
  },
} as const;

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );

/**
 * Stays that share at least one night. Leaving on the 5th frees the 5th.
 * The hour covers older rows, saved at Lagos midnight (23:00 UTC the day before).
 */
const overlapping = (stay: { checkIn: Date; checkOut: Date }) => ({
  checkIn: { lt: new Date(stay.checkOut.getTime() - 60 * 60 * 1000) },
  checkOut: { gt: stay.checkIn },
});

/**
 * A guest asks for dates and the host accepts or declines. No money moves
 * through PropertyLoop: guest and host settle it between themselves, so a
 * booking never claims to hold a payment.
 */
@Injectable()
export class ShortletBookingsService {
  private readonly logger = new Logger(ShortletBookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    @Optional() private readonly houseEnquiry?: HouseEnquiryService,
  ) {}

  async create(dto: CreateShortletBookingDto, buyerUserId?: string) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: dto.listingId },
      include: { agent: { select: { id: true, email: true } } },
    });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.type !== ListingType.SHORTLET) {
      throw new BadRequestException('This listing is not a shortlet');
    }
    if (listing.status !== ListingStatus.ACTIVE) {
      throw new BadRequestException('This shortlet is not taking bookings');
    }
    if (buyerUserId && buyerUserId === listing.agentId) {
      throw new BadRequestException('You cannot book your own shortlet');
    }

    const checkIn = stayDay(new Date(dto.checkIn));
    const checkOut = stayDay(new Date(dto.checkOut));
    const nights = nightsBetween(checkIn, checkOut);
    if (nights < 1) {
      throw new BadRequestException('Check-out must be after check-in');
    }
    if (nights > MAX_NIGHTS) {
      throw new BadRequestException(
        `A stay can be up to ${MAX_NIGHTS} nights. Message the host for longer`,
      );
    }
    if (checkIn < stayDay(new Date())) {
      throw new BadRequestException('Check-in cannot be in the past');
    }

    // Signed-in guests fall back to their profile for contact details.
    let guestName = dto.guestName?.trim();
    let guestPhone = dto.guestPhone?.trim();
    let guestEmail = dto.guestEmail?.trim();
    if (buyerUserId) {
      const user = await this.prisma.user.findUnique({
        where: { id: buyerUserId },
        select: { name: true, phone: true, email: true },
      });
      guestName = guestName || user?.name || undefined;
      guestPhone = guestPhone || user?.phone || undefined;
      guestEmail = guestEmail || user?.email || undefined;
    }
    if (!guestName) throw new BadRequestException('A name is required to book');
    if (!guestPhone) {
      throw new BadRequestException('A phone number is required to book');
    }

    await this.assertFree(this.prisma, listing.id, { checkIn, checkOut });

    if (buyerUserId) {
      const asked = await this.prisma.shortletBooking.findFirst({
        where: {
          listingId: listing.id,
          buyerUserId,
          status: ShortletBookingStatus.PENDING,
          ...overlapping({ checkIn, checkOut }),
        },
        select: { id: true },
      });
      if (asked) {
        throw new ConflictException(
          'You already asked for these dates. The host has your request',
        );
      }
    }

    // listing.priceNaira is BigInt; coerce to Number before multiplying
    // by `nights` (a plain JS Number). Naira values fit safely.
    const subtotal = Number(listing.priceNaira) * nights;
    const serviceFee = Math.round(subtotal * 0.1);
    const total = subtotal + serviceFee;
    if (total > MAX_TOTAL) {
      throw new BadRequestException(
        'This stay is too large to request here. Message the host instead',
      );
    }

    const booking = await this.prisma.shortletBooking.create({
      data: {
        listingId: listing.id,
        buyerUserId,
        guestName,
        guestPhone,
        guestEmail,
        guests: dto.guests,
        checkIn,
        checkOut,
        nights,
        subtotal,
        serviceFee,
        total,
        escrowStatus: EscrowStatus.NONE,
        status: ShortletBookingStatus.PENDING,
      },
      include: { listing: LISTING_CARD },
    });

    const when = stayLabel(checkIn, checkOut);
    const people = `${dto.guests} guest${dto.guests === 1 ? '' : 's'}`;
    const length = `${nights} night${nights === 1 ? '' : 's'}`;
    void this.notifications.notify({
      userId: listing.agentId,
      type: NotificationType.STAY_REQUESTED,
      title: 'New booking request',
      body: `${guestName} (${guestPhone}) wants to stay at ${listing.title}, ${when}. ${length}, ${people}`,
      data: { bookingId: booking.id, listingId: listing.id },
    });
    this.houseEnquiry?.record({
      listingId: listing.id,
      kind: 'STAY',
      name: guestName,
      phone: guestPhone,
      email: guestEmail,
      message: `${when}, ${people}`,
      buyerUserId,
    });
    this.email(listing.agent?.email, `Booking request: ${when}`, [
      `${guestName} would like to stay at ${listing.title}.`,
      `${when} (${length}, ${people})`,
      `Phone: ${guestPhone}`,
      `Total: ₦${total.toLocaleString('en-NG')} including the service fee`,
      'Accept or decline it under Viewings in your PropertyLoop dashboard. The dates stay open to other guests until you accept.',
    ]);

    return booking;
  }

  /** Nights already promised to someone, so a calendar can grey them out. */
  async takenDates(listingId: string) {
    const stays = await this.prisma.shortletBooking.findMany({
      where: {
        listingId,
        status: { in: HOLDS_DATES },
        checkOut: { gt: stayDay(new Date()) },
      },
      orderBy: { checkIn: 'asc' },
      select: { checkIn: true, checkOut: true },
    });
    return stays.map((s) => ({
      checkIn: stayDay(s.checkIn),
      checkOut: stayDay(s.checkOut),
    }));
  }

  async listForBuyer(buyerUserId: string, page = 1, limit = 24) {
    return this.page({ buyerUserId }, page, limit, {
      listing: {
        select: {
          ...LISTING_CARD.select,
          agent: { select: { id: true, name: true, phone: true } },
        },
      },
    });
  }

  async listForHost(hostId: string, page = 1, limit = 50) {
    return this.page({ listing: { agentId: hostId } }, page, limit, {
      listing: LISTING_CARD,
    });
  }

  private async page(
    where: Prisma.ShortletBookingWhereInput,
    page: number,
    limit: number,
    include: Prisma.ShortletBookingInclude,
  ) {
    const take = Math.min(Math.max(limit, 1), 100);
    const [items, total] = await Promise.all([
      this.prisma.shortletBooking.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (Math.max(page, 1) - 1) * take,
        take,
        include,
      }),
      this.prisma.shortletBooking.count({ where }),
    ]);
    return { items, total, page, limit: take, pages: Math.ceil(total / take) };
  }

  async getById(bookingId: string, userId: string) {
    const booking = await this.prisma.shortletBooking.findUnique({
      where: { id: bookingId },
      include: { listing: true },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (booking.buyerUserId !== userId && booking.listing.agentId !== userId) {
      throw new ForbiddenException('You can only view your own bookings');
    }
    return booking;
  }

  /** The host says yes. Any other request for those nights is turned down. */
  async accept(bookingId: string, hostId: string) {
    const booking = await this.forHost(bookingId, hostId);

    const rivals = await this.prisma.$transaction(async (tx) => {
      // One decision at a time per home, so two overlapping requests cannot
      // both be accepted.
      await tx.$queryRaw`SELECT "id" FROM "Listing" WHERE "id" = ${booking.listingId} FOR UPDATE`;
      if (booking.checkOut <= stayDay(new Date())) {
        throw new BadRequestException('These dates have passed');
      }
      await this.assertFree(tx, booking.listingId, booking, booking.id);
      const { count } = await tx.shortletBooking.updateMany({
        where: { id: booking.id, status: ShortletBookingStatus.PENDING },
        data: { status: ShortletBookingStatus.CONFIRMED },
      });
      if (!count) {
        throw new BadRequestException('This request has already been answered');
      }
      const others = await tx.shortletBooking.findMany({
        where: {
          listingId: booking.listingId,
          id: { not: booking.id },
          status: ShortletBookingStatus.PENDING,
          ...overlapping(booking),
        },
      });
      await tx.shortletBooking.updateMany({
        where: { id: { in: others.map((o) => o.id) } },
        data: { status: ShortletBookingStatus.CANCELLED },
      });
      return others;
    });

    this.tellGuest(booking, booking.listing.title, true);
    for (const rival of rivals) {
      this.tellGuest(rival, booking.listing.title, false);
    }
    return this.forHost(bookingId, hostId);
  }

  /** The host says no, or can no longer keep a stay they accepted. */
  async decline(bookingId: string, hostId: string) {
    const booking = await this.forHost(bookingId, hostId);
    await this.close(booking.id, 'This booking can no longer be declined');
    this.tellGuest(booking, booking.listing.title, false);
    return this.forHost(bookingId, hostId);
  }

  async cancel(bookingId: string, userId: string) {
    const booking = await this.prisma.shortletBooking.findUnique({
      where: { id: bookingId },
      include: { listing: { select: { title: true, agentId: true } } },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (booking.buyerUserId !== userId) {
      throw new ForbiddenException('You can only cancel your own bookings');
    }
    await this.close(booking.id, 'This booking cannot be cancelled');

    const when = stayLabel(booking.checkIn, booking.checkOut);
    void this.notifications.notify({
      userId: booking.listing.agentId,
      type: NotificationType.STAY_CANCELLED,
      title: 'Stay cancelled',
      body: `${booking.guestName} cancelled their stay at ${booking.listing.title}, ${when}`,
      data: { bookingId: booking.id, listingId: booking.listingId },
    });
    return this.prisma.shortletBooking.findUnique({
      where: { id: bookingId },
      include: { listing: LISTING_CARD },
    });
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private async forHost(bookingId: string, hostId: string) {
    const booking = await this.prisma.shortletBooking.findUnique({
      where: { id: bookingId },
      include: {
        listing: { select: { ...LISTING_CARD.select, agentId: true } },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (booking.listing.agentId !== hostId) {
      throw new ForbiddenException(
        'You can only answer requests for your own shortlets',
      );
    }
    return booking;
  }

  private async close(bookingId: string, refusal: string) {
    const { count } = await this.prisma.shortletBooking.updateMany({
      where: {
        id: bookingId,
        status: {
          in: [ShortletBookingStatus.PENDING, ShortletBookingStatus.CONFIRMED],
        },
      },
      data: {
        status: ShortletBookingStatus.CANCELLED,
        escrowStatus: EscrowStatus.NONE,
      },
    });
    if (!count) throw new BadRequestException(refusal);
  }

  private async assertFree(
    db: Prisma.TransactionClient,
    listingId: string,
    stay: { checkIn: Date; checkOut: Date },
    except?: string,
  ) {
    const clash = await db.shortletBooking.findFirst({
      where: {
        listingId,
        status: { in: HOLDS_DATES },
        ...(except && { id: { not: except } }),
        ...overlapping(stay),
      },
      orderBy: { checkIn: 'asc' },
      select: { checkIn: true, checkOut: true },
    });
    if (clash) {
      throw new ConflictException(
        `Already booked ${stayLabel(clash.checkIn, clash.checkOut)}. Pick other dates`,
      );
    }
  }

  private tellGuest(
    booking: {
      id: string;
      listingId: string;
      buyerUserId: string | null;
      guestEmail: string | null;
      checkIn: Date;
      checkOut: Date;
    },
    title: string,
    accepted: boolean,
  ) {
    const when = stayLabel(booking.checkIn, booking.checkOut);
    const heading = accepted ? 'Your stay is confirmed' : 'Stay not available';
    const body = accepted
      ? `The host accepted your stay at ${title}, ${when}`
      : `The host can't take your stay at ${title}, ${when}`;
    if (booking.buyerUserId) {
      void this.notifications.notify({
        userId: booking.buyerUserId,
        type: accepted
          ? NotificationType.STAY_CONFIRMED
          : NotificationType.STAY_DECLINED,
        title: heading,
        body,
        data: { bookingId: booking.id, listingId: booking.listingId },
      });
    }
    this.email(booking.guestEmail, heading, [
      `${body}.`,
      accepted
        ? 'Payment and arrival are arranged directly with the host. PropertyLoop has not taken any money for this stay.'
        : 'You have not been charged. Other dates may still be free.',
    ]);
  }

  /** Best effort: the booking is already saved. */
  private email(
    to: string | null | undefined,
    subject: string,
    lines: string[],
  ) {
    if (!to) return;
    void Promise.resolve()
      .then(() =>
        this.mail.sendEmail({
          to,
          subject,
          text: lines.join('\n\n'),
          html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(''),
        }),
      )
      .catch((err: unknown) =>
        this.logger.warn(`Stay email not sent: ${(err as Error).message}`),
      );
  }
}
