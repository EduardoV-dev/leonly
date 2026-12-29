import { Logger, Module, ServiceUnavailableException } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JOIN_RATE_LIMIT } from "../../modules/spaces/constants/memberships.constants";
import { PrismaService } from "../prisma/prisma.service";
import { RateLimitService } from "./rate-limit.service";

type Bucket = { attemptsAt: Date[]; expiresAt: Date };

@Module({})
class RateLimitFixtureModule {}

describe("RateLimitService", () => {
  const buckets = new Map<string, Bucket>();
  const execute = vi.fn();
  let now: number;
  let service: RateLimitService;

  const transaction = vi.fn(async (operation: (client: object) => Promise<unknown>) =>
    operation({
      $queryRaw: (_sql: TemplateStringsArray, value: string) =>
        value.endsWith("ms")
          ? []
          : [{ attemptsAt: buckets.get(value)?.attemptsAt ?? [], now: new Date(now) }],
      $executeRaw: execute,
      rateLimit: {
        update: ({ where, data }: { where: { key: string }; data: Bucket }) => {
          buckets.set(where.key, data);
        },
      },
    }),
  );

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(Math, "random").mockReturnValue(1);
    buckets.clear();
    now = 599_000;
    const app = await NestFactory.createApplicationContext(
      {
        module: RateLimitFixtureModule,
        providers: [
          RateLimitService,
          { provide: PrismaService, useValue: { $transaction: transaction } },
        ],
      },
      { logger: false },
    );
    service = app.get(RateLimitService);
    await app.close();
  });

  afterEach(() => vi.restoreAllMocks());

  it("shares a fixed-window quota across invite routes and resets at the aligned boundary", async () => {
    const join = { identifier: "user:one", endpoint: "join", policy: JOIN_RATE_LIMIT };
    const validate = { ...join, endpoint: "validate" };
    for (let index = 0; index < JOIN_RATE_LIMIT.limit; index += 1) {
      await expect(service.check(join)).resolves.toEqual({ success: true, reset: 600_000 });
    }
    await expect(service.check(validate)).resolves.toEqual({ success: false, reset: 600_000 });
    expect([...buckets.values()][0]?.attemptsAt).toHaveLength(JOIN_RATE_LIMIT.limit);
    await expect(service.check({ ...validate, identifier: "user:two" })).resolves.toMatchObject({
      success: true,
    });

    now = 600_000;
    await expect(service.check(validate)).resolves.toEqual({ success: true, reset: 1_200_000 });
    expect([...buckets.values()][0]?.attemptsAt).toEqual([new Date(now)]);
  });

  it("keeps recent attempts across a clock boundary and expires each after the sliding window", async () => {
    const signIn = {
      identifier: "ip:one",
      endpoint: "sign-in",
      policy: { limit: 2, strategy: "sliding-window", window: "1 m", scope: "ip" },
    } as const;
    await service.check(signIn);
    now = 601_000;
    await service.check(signIn);
    await expect(service.check(signIn)).resolves.toEqual({ success: false, reset: 659_000 });
    expect([...buckets.values()][0]?.expiresAt).toEqual(new Date(661_000));

    now = 659_000;
    await expect(service.check(signIn)).resolves.toEqual({ success: true, reset: 661_000 });
    expect([...buckets.values()][0]?.attemptsAt).toEqual([new Date(601_000), new Date(now)]);
  });

  it("keeps distinct endpoint policies and the global limit independent", async () => {
    const policy = { ...JOIN_RATE_LIMIT, key: undefined, limit: 1 };
    const first = { identifier: "user:one", endpoint: "first", policy };
    await service.check(first);
    await expect(service.check(first)).resolves.toMatchObject({ success: false });
    await expect(service.check({ ...first, endpoint: "second" })).resolves.toMatchObject({
      success: true,
    });
    await expect(
      service.check({ ...first, policy: { ...policy, limit: 2 } }),
    ).resolves.toMatchObject({
      success: true,
    });
    await expect(service.check({ identifier: first.identifier })).resolves.toMatchObject({
      success: true,
    });
  });

  it.each(["statement timeout", "storage failure"])("fails closed on %s", async (message) => {
    const cause = new Error(message);
    transaction.mockRejectedValueOnce(cause);
    await expect(service.check({ identifier: "ip:one" })).rejects.toMatchObject({
      constructor: ServiceUnavailableException,
      cause,
    });
  });

  it("preserves the quota decision if the sampled expiration cleanup fails", async () => {
    vi.mocked(Math.random).mockReturnValue(0);
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    execute.mockRejectedValueOnce(new Error("Cleanup unavailable"));

    await expect(service.check({ identifier: "ip:one" })).resolves.toMatchObject({ success: true });
    expect(execute).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith({ event: "rate_limit_cleanup_failed" });
  });

  it("rejects invalid policy configuration without touching storage", async () => {
    await expect(
      service.check({
        identifier: "one",
        endpoint: "join",
        policy: { ...JOIN_RATE_LIMIT, limit: 0 },
      }),
    ).rejects.toThrow("Invalid rate limit policy.");
    expect(transaction).not.toHaveBeenCalled();
  });
});
