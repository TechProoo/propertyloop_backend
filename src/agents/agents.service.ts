import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { UNANSWERED } from '../rental-applications/application-status';
import { assertNotObjectionable } from '../common/content-filter';
import {
  ListingStatus,
  Role,
  SubscriptionTier,
  SubscriptionStatus,
} from '../../generated/prisma/client';
import { ListAgentsDto } from './dto/list-agents.dto';
import { UpdateAgentProfileDto } from './dto/update-agent-profile.dto';
import { CreateAgentReviewDto } from './dto/create-review.dto';
import { PaystackService } from '../payments/paystack.service';
import {
  agentAccessUntil,
  AGENT_MONTHLY_AMOUNT_KOBO,
  AGENT_MONTHLY_PLAN_KEY,
  AGENT_CHECKOUT_CHANNELS,
  AGENT_CHECKOUT_KEY,
  canPayAhead,
} from './agent-subscription';

@Injectable()
export class AgentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paystackService: PaystackService,
    private readonly configService: ConfigService,
  ) {}

  // ─── Public listing ──────────────────────────────────────────────────────

  async list(dto: ListAgentsDto) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 24;
    const skip = (page - 1) * limit;

    const where: any = {
      role: Role.AGENT,
      isActive: true,
      deletedAt: null,
      agentProfile: {
        is: {},
      },
    };

    if (dto.search) {
      where.OR = [
        { name: { contains: dto.search, mode: 'insensitive' } },
        { location: { contains: dto.search, mode: 'insensitive' } },
        {
          agentProfile: {
            is: { agencyName: { contains: dto.search, mode: 'insensitive' } },
          },
        },
      ];
    }

    if (dto.location) {
      where.location = { contains: dto.location, mode: 'insensitive' };
    }

    if (dto.specialty) {
      where.agentProfile = {
        is: {
          ...(dto.minRating != null && {
            rating: { gte: Number(dto.minRating) },
          }),
          specialty: { has: dto.specialty },
        },
      };
    } else if (dto.minRating != null) {
      where.agentProfile = {
        is: { rating: { gte: Number(dto.minRating) } },
      };
    }

    const orderBy: any[] = [];
    switch (dto.sort) {
      case 'most_listings':
        orderBy.push({ agentProfile: { listingsCount: 'desc' } });
        break;
      case 'most_deals':
        orderBy.push({ agentProfile: { soldRentedCount: 'desc' } });
        break;
      case 'top_performers':
        // Closed deals are the strongest signal of an effective agent.
        // Ties break on active listings (broad market presence), then on
        // creation date so the order is stable when both counters tie.
        orderBy.push(
          { agentProfile: { soldRentedCount: 'desc' } },
          { agentProfile: { listingsCount: 'desc' } },
          { createdAt: 'asc' },
        );
        break;
      case 'newest':
        orderBy.push({ createdAt: 'desc' });
        break;
      case 'top_rated':
      default:
        orderBy.push({ agentProfile: { rating: 'desc' } });
    }

    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include: { agentProfile: true },
        orderBy,
        skip,
        take: limit,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items: items.map((u) => this.serializePublic(u)),
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    };
  }

  // ─── Public profile ──────────────────────────────────────────────────────

  async getPublicProfile(agentId: string) {
    const user = await this.prisma.user.findFirst({
      where: {
        id: agentId,
        role: Role.AGENT,
        isActive: true,
        deletedAt: null,
      },
      include: {
        agentProfile: true,
      },
    });
    if (!user || !user.agentProfile)
      throw new NotFoundException('Agent not found');

    const [activeListings, reviews] = await Promise.all([
      this.prisma.listing.findMany({
        where: { agentId: user.id, status: ListingStatus.ACTIVE },
        orderBy: { createdAt: 'desc' },
        take: 12,
      }),
      this.prisma.agentReview.findMany({
        where: { agentUserId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    return {
      ...this.serializePublic(user),
      bio: user.bio,
      activeListings,
      reviews,
    };
  }

  // ─── Authenticated agent: own profile + dashboard stats ──────────────────

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { agentProfile: true, settings: true },
    });
    if (!user || user.role !== Role.AGENT || !user.agentProfile) {
      throw new ForbiddenException('Agent profile not found');
    }
    return this.serializePrivate(user);
  }

  async updateMe(userId: string, dto: UpdateAgentProfileDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { agentProfile: true },
    });
    if (!user || user.role !== Role.AGENT || !user.agentProfile) {
      throw new ForbiddenException('Agent profile not found');
    }

    assertNotObjectionable(dto.bio, 'Bio');

    // Blank clears it. It is unique, so blanks are stored as NULL, not ''.
    const licenseNumber = dto.licenseNumber?.trim() || null;
    if (licenseNumber) {
      const holder = await this.prisma.agentProfile.findUnique({
        where: { licenseNumber },
        select: { userId: true },
      });
      if (holder && holder.userId !== userId) {
        throw new ConflictException(
          'An agent with this license number is already registered',
        );
      }
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.phone !== undefined && { phone: dto.phone }),
        ...(dto.location !== undefined && { location: dto.location }),
        ...(dto.bio !== undefined && { bio: dto.bio }),
        ...(dto.avatarUrl !== undefined && { avatarUrl: dto.avatarUrl }),
        agentProfile: {
          update: {
            ...(dto.agencyName !== undefined && {
              agencyName: dto.agencyName.trim(),
            }),
            ...(dto.businessAddress !== undefined && {
              businessAddress: dto.businessAddress.trim(),
            }),
            ...(dto.licenseNumber !== undefined && { licenseNumber }),
            ...(dto.yearsExperience !== undefined && {
              yearsExperience: dto.yearsExperience,
            }),
            ...(dto.specialty !== undefined && { specialty: dto.specialty }),
            ...(dto.website !== undefined && { website: dto.website }),
          },
        },
      },
      include: { agentProfile: true, settings: true },
    });

    return this.serializePrivate(updated);
  }

  async getStats(userId: string) {
    const profile = await this.prisma.agentProfile.findUnique({
      where: { userId },
    });
    if (!profile) throw new ForbiddenException('Agent profile not found');

    const [
      totalListings,
      activeListings,
      pendingListings,
      totalLeads,
      newLeads,
      convertedLeads,
      totalViewings,
      upcomingViewings,
      totalViewsAgg,
      waitingStays,
      waitingApplications,
    ] = await Promise.all([
      this.prisma.listing.count({ where: { agentId: userId } }),
      this.prisma.listing.count({
        where: { agentId: userId, status: ListingStatus.ACTIVE },
      }),
      this.prisma.listing.count({
        where: { agentId: userId, status: ListingStatus.PENDING_REVIEW },
      }),
      this.prisma.lead.count({ where: { agentId: userId } }),
      this.prisma.lead.count({ where: { agentId: userId, status: 'NEW' } }),
      this.prisma.lead.count({
        where: { agentId: userId, status: 'CONVERTED' },
      }),
      this.prisma.viewing.count({ where: { agentId: userId } }),
      this.prisma.viewing.count({
        where: {
          agentId: userId,
          scheduledFor: { gte: new Date() },
          status: { in: ['PENDING', 'CONFIRMED'] },
        },
      }),
      this.prisma.listing.aggregate({
        where: { agentId: userId },
        _sum: { viewsCount: true },
      }),
      this.prisma.shortletBooking.count({
        where: {
          listing: { agentId: userId },
          status: 'PENDING',
          checkOut: { gt: new Date() },
        },
      }),
      this.prisma.rentalApplication.count({
        where: { listing: { agentId: userId }, ...UNANSWERED },
      }),
    ]);

    const conversionRate =
      totalLeads === 0 ? 0 : Math.round((convertedLeads / totalLeads) * 100);

    return {
      profile: {
        rating: profile.rating,
        listingsCount: profile.listingsCount,
        soldRentedCount: profile.soldRentedCount,
        verified: profile.verified,
        yearsExperience: profile.yearsExperience,
      },
      listings: {
        total: totalListings,
        active: activeListings,
        pendingReview: pendingListings,
        totalViews: totalViewsAgg._sum.viewsCount ?? 0,
      },
      leads: {
        total: totalLeads,
        new: newLeads,
        converted: convertedLeads,
        conversionRate,
      },
      viewings: {
        total: totalViewings,
        upcoming: upcomingViewings,
      },
      stays: { waiting: waitingStays },
      rentalApplications: { waiting: waitingApplications },
    };
  }

  // ─── Reviews ──────────────────────────────────────────────────────────────

  async listReviews(agentId: string) {
    const agent = await this.prisma.user.findFirst({
      where: { id: agentId, role: Role.AGENT, deletedAt: null },
      select: { id: true },
    });
    if (!agent) throw new NotFoundException('Agent not found');
    return this.prisma.agentReview.findMany({
      where: { agentUserId: agentId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createReview(
    agentId: string,
    dto: CreateAgentReviewDto,
    reviewerUserId?: string,
  ) {
    const agent = await this.prisma.user.findFirst({
      where: { id: agentId, role: Role.AGENT, deletedAt: null },
      include: { agentProfile: true },
    });
    if (!agent || !agent.agentProfile)
      throw new NotFoundException('Agent not found');

    assertNotObjectionable(dto.comment, 'Review');

    let reviewerName = dto.reviewerName?.trim();
    if (reviewerUserId) {
      const reviewer = await this.prisma.user.findUnique({
        where: { id: reviewerUserId },
        select: { name: true },
      });
      reviewerName = reviewer?.name || reviewerName || 'Anonymous';
    }
    if (!reviewerName) reviewerName = 'Anonymous';

    const review = await this.prisma.agentReview.create({
      data: {
        agentUserId: agentId,
        reviewerUserId: reviewerUserId,
        reviewerName,
        rating: dto.rating,
        comment: dto.comment,
      },
    });

    // Recompute the agent's average rating
    const agg = await this.prisma.agentReview.aggregate({
      where: { agentUserId: agentId },
      _avg: { rating: true },
      _count: { rating: true },
    });
    await this.prisma.agentProfile.update({
      where: { userId: agentId },
      data: { rating: Number((agg._avg.rating ?? 0).toFixed(2)) },
    });

    return review;
  }

  // ─── Serializers ──────────────────────────────────────────────────────────

  private serializePublic(user: any) {
    const p = user.agentProfile;
    return {
      id: user.id,
      name: user.name,
      avatarUrl: user.avatarUrl,
      location: user.location,
      phone: user.phone,
      email: user.email,
      bio: user.bio,
      agency: p?.agencyName || null,
      yearsExperience: p?.yearsExperience ?? 0,
      specialty: p?.specialty ?? [],
      website: p?.website ?? null,
      rating: p?.rating ?? 0,
      listingsCount: p?.listingsCount ?? 0,
      soldRentedCount: p?.soldRentedCount ?? 0,
      verified: p?.verified ?? false,
      createdAt: user.createdAt,
    };
  }

  private serializePrivate(user: any) {
    return {
      ...this.serializePublic(user),
      // Sensitive fields visible only to the owner
      licenseNumber: user.agentProfile?.licenseNumber,
      businessAddress: user.agentProfile?.businessAddress || null,
      settings: user.settings,
    };
  }

  // ─── Subscription ─────────────────────────────────────────────────────────

  async getSubscription(userId: string) {
    const profile = await this.prisma.agentProfile.findUnique({
      where: { userId },
      select: {
        subscriptionTier: true,
        subscriptionStatus: true,
        subscriptionRenewsAt: true,
        paystackSubscriptionCode: true,
        subscriptionCheckout: { select: { reference: true } },
      },
    });
    if (!profile) throw new ForbiddenException('Agent profile not found');

    return {
      tier: profile.subscriptionTier,
      status: profile.subscriptionStatus,
      renewsAt: profile.subscriptionRenewsAt,
      paystackSubscriptionCode: profile.paystackSubscriptionCode,
      accessUntil: agentAccessUntil(profile),
      canPayAhead: canPayAhead(profile),
      pendingReference: profile.subscriptionCheckout?.reference ?? null,
      amountKobo: AGENT_MONTHLY_AMOUNT_KOBO,
    };
  }

  /** Past subscription charges for the current agent, newest first. */
  async getSubscriptionPayments(userId: string) {
    const profile = await this.prisma.agentProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) throw new ForbiddenException('Agent profile not found');

    return this.prisma.subscriptionPayment.findMany({
      where: { agentProfileId: profile.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        tier: true,
        amountKobo: true,
        status: true,
        billingPeriodStart: true,
        billingPeriodEnd: true,
        createdAt: true,
      },
    });
  }

  async initializeSubscriptionCheckout(
    userId: string,
    mobile: boolean,
  ): Promise<{ paymentUrl: string | null; reference: string }> {
    const planCode = this.configService.get<string>(AGENT_MONTHLY_PLAN_KEY);
    if (!planCode) {
      throw new ServiceUnavailableException('Agent checkout is temporarily unavailable.');
    }

    // Serialize checkout creation for this account across devices. A pending
    // link remains reusable if the agent closes the browser before paying.
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "AgentProfile" WHERE "userId" = ${userId} FOR UPDATE`;
      const profile = await tx.agentProfile.findUnique({
        where: { userId },
        include: {
          user: { select: { email: true, emailVerifiedAt: true, isActive: true } },
          subscriptionCheckout: true,
        },
      });
      if (!profile?.user.isActive) throw new ForbiddenException('Agent profile not found');
      if (!profile.user.emailVerifiedAt) {
        throw new ForbiddenException('Verify your email before starting your subscription.');
      }
      if (
        (agentAccessUntil(profile)?.getTime() ?? 0) > Date.now() &&
        !canPayAhead(profile)
      ) {
        throw new BadRequestException('Your current paid period has not ended.');
      }

      const pending = profile.subscriptionCheckout;
      if (pending) {
        const transaction = await this.paystackService.verifyTransactionRaw(pending.reference);
        if (transaction.status === 'success') {
          return { reference: pending.reference, paymentUrl: null };
        }
        // An abandoned link from before a price change charges the old amount,
        // and one made for other payment methods still offers those, so
        // replace it instead of resuming it.
        const outdated =
          transaction.status === 'abandoned' &&
          (transaction.amount !== AGENT_MONTHLY_AMOUNT_KOBO ||
            transaction.metadata?.checkout !== AGENT_CHECKOUT_KEY);
        if (transaction.status !== 'failed' && !outdated) {
          return { reference: pending.reference, paymentUrl: pending.paymentUrl };
        }
      }

      const plan = await this.paystackService.fetchPlan(planCode);
      if (
        plan.amount !== AGENT_MONTHLY_AMOUNT_KOBO ||
        plan.currency !== 'NGN' ||
        plan.interval !== 'monthly'
      ) {
        throw new ServiceUnavailableException('Agent checkout is temporarily unavailable.');
      }

      // Retire an expired legacy subscription or a failed monthly subscription
      // before starting another recurring charge for the same agent.
      if (profile.paystackSubscriptionCode) {
        const existing = await this.paystackService.fetchSubscription(profile.paystackSubscriptionCode);
        if (
          profile.subscriptionTier === SubscriptionTier.MONTHLY &&
          existing.status === 'active' &&
          Date.parse(existing.next_payment_date) > Date.now()
        ) {
          throw new BadRequestException('Your automatic renewal may still be processing. Refresh billing shortly.');
        }
        if (existing.status === 'active' || existing.status === 'attention') {
          const token = existing.email_token ?? profile.paystackEmailToken;
          if (!token) throw new ServiceUnavailableException('Could not restart billing. Contact support.');
          await this.paystackService.disableSubscription({
            code: profile.paystackSubscriptionCode,
            token,
          });
        }
        await tx.agentProfile.update({
          where: { id: profile.id },
          data: { paystackSubscriptionCode: null, paystackEmailToken: null },
        });
      }

      const reference = `PLSUB-${randomUUID()}`;
      const frontendUrl = this.configService.get<string>('FRONTEND_URL') || 'https://propertyloop.ng';
      const callbackUrl = mobile
        ? this.paystackService.buildMobileReturnUrl('propertyloopmobile://agent-billing')
        : new URL(`/agent/subscription/callback?ref=${reference}`, frontendUrl).toString();
      if (!callbackUrl.startsWith('https://') && mobile) {
        throw new ServiceUnavailableException('Mobile checkout is temporarily unavailable.');
      }

      const { authorization_url: paymentUrl } =
        await this.paystackService.initializeSubscriptionTransaction({
          email: profile.user.email,
          amount: AGENT_MONTHLY_AMOUNT_KOBO,
          channels: AGENT_CHECKOUT_CHANNELS,
          reference,
          callback_url: callbackUrl,
          metadata: {
            agentProfileId: profile.id,
            userId,
            tier: SubscriptionTier.MONTHLY,
            type: 'agent_subscription',
            checkout: AGENT_CHECKOUT_KEY,
          },
        });

      await tx.agentSubscriptionCheckout.upsert({
        where: { agentProfileId: profile.id },
        create: { agentProfileId: profile.id, reference, paymentUrl },
        update: { reference, paymentUrl },
      });
      return { paymentUrl, reference };
    }, { timeout: 45000 });
  }

  async cancelSubscription(userId: string): Promise<{ success: boolean }> {
    const profile = await this.prisma.agentProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        paystackSubscriptionCode: true,
        paystackEmailToken: true,
        subscriptionStatus: true,
      },
    });
    if (!profile) return { success: true };
    const code = profile.paystackSubscriptionCode;
    if (!code || profile.subscriptionStatus === SubscriptionStatus.CANCELLED) {
      return { success: true };
    }

    const subscription = await this.paystackService.fetchSubscription(code);
    if (subscription.status === 'active' || subscription.status === 'attention') {
      const token = subscription.email_token ?? profile.paystackEmailToken;
      if (!token) {
        throw new ServiceUnavailableException('Could not stop automatic renewal. Contact support.');
      }
      await this.paystackService.disableSubscription({ code, token });
    }

    await this.prisma.agentProfile.updateMany({
      where: { id: profile.id, paystackSubscriptionCode: code },
      data: { subscriptionStatus: SubscriptionStatus.CANCELLED },
    });
    return { success: true };
  }
}
