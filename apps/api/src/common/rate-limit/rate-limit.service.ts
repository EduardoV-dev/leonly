import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import {
  GLOBAL_RATE_LIMIT,
  RATE_LIMIT_PREFIX,
  RATE_LIMIT_TIMEOUT_MS,
} from "./constants/rate-limit.constants";
import type { CheckReturn, RateLimitOptions } from "./types/rate-limit.types";

type CheckParams = Readonly<{
  identifier: string;
  endpoint?: string;
  policy?: RateLimitOptions;
}>;

type LockedRateLimit = {
  attemptsAt: Date[];
  now: Date;
};

const WINDOW_UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000 };
const CLEANUP_SAMPLE_RATE = 0.01;
const CLEANUP_BATCH_SIZE = 500;
const TRANSACTION_OPTIONS = {
  maxWait: RATE_LIMIT_TIMEOUT_MS,
  timeout: RATE_LIMIT_TIMEOUT_MS,
};

@Injectable()
export class RateLimitService {
  private readonly logger = new Logger(RateLimitService.name);

  constructor(private readonly prismaService: PrismaService) {}

  async check({
    identifier,
    endpoint,
    policy = GLOBAL_RATE_LIMIT,
  }: CheckParams): Promise<CheckReturn> {
    const windowMs = this.getWindowMs(policy);
    const isFixedWindow = policy.strategy === "fixed-window";
    const namespace = endpoint ? `endpoint:${policy.key ?? endpoint}` : "global";
    const key = JSON.stringify([
      RATE_LIMIT_PREFIX,
      namespace,
      policy.strategy,
      policy.limit,
      policy.window,
      policy.scope,
      identifier,
    ]);

    let result: CheckReturn;
    try {
      result = await this.prismaService.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT set_config('statement_timeout', ${`${RATE_LIMIT_TIMEOUT_MS}ms`}, true)`;

        // Create or lock the row before reading its attempts and sampling the database clock.
        const [bucket] = await transaction.$queryRaw<LockedRateLimit[]>`
          INSERT INTO "rate_limits" AS bucket ("key", "expiresAt")
          VALUES (${key}, statement_timestamp())
          ON CONFLICT ("key") DO UPDATE SET "expiresAt" = bucket."expiresAt"
          RETURNING "attemptsAt", date_trunc('milliseconds', clock_timestamp()) AS now
        `;
        if (!bucket) throw new Error("Rate limit bucket is missing.");

        const now = bucket.now.getTime();
        const fixedStart = Math.floor(now / windowMs) * windowMs;
        const attempts = bucket.attemptsAt.filter((attempt) =>
          isFixedWindow ? attempt.getTime() >= fixedStart : attempt.getTime() > now - windowMs,
        );
        const oldestAttempt = attempts[0]?.getTime() ?? now;
        const reset = isFixedWindow ? fixedStart + windowMs : oldestAttempt + windowMs;

        if (attempts.length >= policy.limit) return { success: false, reset };

        await transaction.rateLimit.update({
          where: { key },
          data: {
            attemptsAt: [...attempts, bucket.now],
            expiresAt: new Date(isFixedWindow ? reset : now + windowMs),
          },
        });
        return { success: true, reset };
      }, TRANSACTION_OPTIONS);
    } catch (cause) {
      throw new ServiceUnavailableException("Rate limiting is temporarily unavailable.", { cause });
    }

    if (!endpoint && result.success && Math.random() < CLEANUP_SAMPLE_RATE) {
      await this.deleteExpiredBuckets();
    }
    return result;
  }

  private getWindowMs(policy: RateLimitOptions): number {
    const window = /^([1-9]\d*) (s|m|h)$/.exec(policy.window);
    const unit = window?.[2];
    const unitMs = unit === "s" || unit === "m" || unit === "h" ? WINDOW_UNIT_MS[unit] : 0;
    const windowMs = Number(window?.[1]) * unitMs;
    const isLimitValid = Number.isSafeInteger(policy.limit) && policy.limit > 0;
    const isWindowValid = Number.isSafeInteger(windowMs) && windowMs > 0;
    const isStrategyValid = ["fixed-window", "sliding-window"].includes(policy.strategy);
    const isScopeValid = ["ip", "user"].includes(policy.scope);

    const isPolicyInvalid = !isLimitValid || !isWindowValid || !isStrategyValid || !isScopeValid;

    if (isPolicyInvalid) {
      throw new Error("Invalid rate limit policy.");
    }
    return windowMs;
  }

  private async deleteExpiredBuckets(): Promise<void> {
    try {
      await this.prismaService.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT set_config('statement_timeout', ${`${RATE_LIMIT_TIMEOUT_MS}ms`}, true)`;
        await transaction.$executeRaw`
          DELETE FROM "rate_limits"
          WHERE "key" IN (
            SELECT "key" FROM "rate_limits"
            WHERE "expiresAt" <= statement_timestamp()
            ORDER BY "expiresAt"
            LIMIT ${CLEANUP_BATCH_SIZE}
            FOR UPDATE SKIP LOCKED
          )
        `;
      }, TRANSACTION_OPTIONS);
    } catch {
      this.logger.warn({ event: "rate_limit_cleanup_failed" });
    }
  }
}
