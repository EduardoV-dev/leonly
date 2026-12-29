import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../../../app/app.module";
import { rateLimitCheck } from "../../../app/tests/rate-limit-setup";

const { session, member, space, queryRaw, transaction } = vi.hoisted(() => ({
  session: vi.fn(),
  member: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  space: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  queryRaw: vi.fn(),
  transaction: vi.fn(),
}));

type PostParams = { path: string; body?: Record<string, unknown> };

vi.mock("../../../common/prisma/prisma.service", () => ({
  PrismaService: class {
    spaceMember = member;
    space = space;
    $queryRaw = queryRaw;
    $transaction = transaction;
  },
}));

vi.mock("../../../auth/configs/auth.config", () => ({
  createAuth: () => ({ api: { getSession: session } }),
}));

vi.mock("../../../common/configs/environment-variables.config", () => ({
  ENVIRONMENT_VARIABLES: {
    STORAGE_ENDPOINT: "http://localhost:4566",
    STORAGE_REGION: "us-east-1",
    STORAGE_BUCKET: "test-bucket",
    STORAGE_ACCESS_KEY_ID: "test-access",
    STORAGE_SECRET_ACCESS_KEY: "test-secret",
    SQS_QUEUES_URLS: { memories: "http://localhost:4566/000000000000/images" },
    AWS_REGION: "us-east-1",
  },
  getWebAppOrigin: () => "http://localhost:3000",
}));

describe("memberships API", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
    app.setGlobalPrefix("api");
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    for (const mock of [
      session,
      queryRaw,
      transaction,
      ...Object.values(member),
      ...Object.values(space),
    ]) {
      mock.mockReset();
    }
    session.mockResolvedValue({ user: { id: "better-auth-user", name: "Account Name" } });
    member.findFirst.mockResolvedValue(null);
    member.updateMany.mockResolvedValue({ count: 1 });
    const invite = {
      createdByUserId: "owner-user",
      id: "space-id",
      inviteCodeExpiresAt: new Date(Date.now() + 60_000),
      members: [{ id: "owner-membership" }],
    };
    space.findFirst.mockResolvedValue(invite);
    space.findUnique.mockResolvedValue(invite);
    queryRaw.mockResolvedValue([{ id: "space-id" }]);
    transaction.mockImplementation((operation) =>
      operation({ spaceMember: member, space, $queryRaw: queryRaw }),
    );
  });

  const post = ({ path, body = {} }: PostParams) =>
    request(app.getHttpServer())
      .post(path)
      .set("Cookie", "better-auth.session_token=secret")
      .send(body);

  it.each([
    "/api/spaces/memberships",
    "/api/spaces/invites/validations",
    "/api/spaces/memberships/onboarding",
  ])("requires Better Auth for %s", async (path) => {
    session.mockResolvedValue(null);
    const response = await post({
      path,
      body: { invite_code: "bad-code", user_id: "forged-user" },
    });
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ ok: false, data: null });
    expect(member.create).not.toHaveBeenCalled();
    expect(member.updateMany).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it("rejects non-string invite codes before service lookup", async () => {
    const response = await post({
      path: "/api/spaces/invites/validations",
      body: { invite_code: 42 },
    });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ ok: false, data: null, error: expect.any(Array) });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("completes setup for the authenticated membership", async () => {
    const response = await post({ path: "/api/spaces/memberships/onboarding" });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, data: { completed: true } });
    expect(member.updateMany).toHaveBeenCalledWith({
      where: { userId: "better-auth-user", deletedAt: null, space: { deletedAt: null } },
      data: { onboardingCompletedAt: expect.any(Date) },
    });
  });

  it("rejects setup completion without an active membership", async () => {
    member.updateMany.mockResolvedValue({ count: 0 });
    expect((await post({ path: "/api/spaces/memberships/onboarding" })).status).toBe(409);
    expect(member.updateMany).toHaveBeenCalledOnce();
  });

  it("validates an invite without creating a membership", async () => {
    const response = await post({
      path: "/api/spaces/invites/validations",
      body: { invite_code: "LNY-7KMP2" },
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, data: { valid: true } });
    expect(member.create).not.toHaveBeenCalled();
  });

  it("joins through the memberships route using the authenticated identity", async () => {
    const response = await post({
      path: "/api/spaces/memberships",
      body: {
        invite_code: "LNY-7KMP2",
      },
    });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ ok: true, data: { space_id: "space-id" } });
    expect(member.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: "better-auth-user", displayName: "Account Name" }),
    });
  });

  it("rejects a forged user field before joining", async () => {
    const response = await post({
      path: "/api/spaces/memberships",
      body: {
        invite_code: "LNY-7KMP2",
        user_id: "forged-user",
      },
    });

    expect(response.status).toBe(400);
    expect(response.body.error).toContainEqual(
      expect.objectContaining({ code: "VALIDATION_ERROR", field: "user_id" }),
    );
    expect(transaction).not.toHaveBeenCalled();
    expect(member.create).not.toHaveBeenCalled();
  });

  it.each(["/api/spaces/memberships", "/api/spaces/invites/validations"])(
    "preserves Retry-After for locked attempts at %s",
    async (path) => {
      rateLimitCheck.mockImplementation(async ({ policy }) => ({
        success: policy?.key !== "join-attempts",
        reset: Date.now() + 600_000,
      }));
      const response = await post({ path, body: { invite_code: "LNY-7KMP2" } });
      expect(response.status).toBe(429);
      expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(599);
      expect(response.body).toMatchObject({ ok: false, data: null });
      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it("shares a fixed-window quota for successful validation and joining without clearing it", async () => {
    let requests = 0;
    rateLimitCheck.mockImplementation(async ({ policy }) => {
      const reset = Date.now() + 600_000;
      if (policy?.key !== "join-attempts") return { success: true, reset };
      expect(policy).toMatchObject({ strategy: "fixed-window", limit: 5, window: "10 m" });
      return { success: ++requests <= 5, reset };
    });
    for (let index = 0; index < 4; index += 1) {
      await post({
        path: "/api/spaces/invites/validations",
        body: { invite_code: "LNY-7KMP2" },
      }).expect(200);
    }
    await post({ path: "/api/spaces/memberships", body: { invite_code: "LNY-7KMP2" } }).expect(201);
    await post({
      path: "/api/spaces/invites/validations",
      body: { invite_code: "LNY-7KMP2" },
    }).expect(429);
    expect(transaction).toHaveBeenCalledTimes(5);
    expect(session).toHaveBeenCalledTimes(6);
  });

  it("counts DTO validation failures before database work", async () => {
    await post({ path: "/api/spaces/memberships", body: { invite_code: 42 } }).expect(400);
    expect(rateLimitCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: "user:better-auth-user",
        policy: expect.objectContaining({ key: "join-attempts" }),
      }),
    );
    expect(transaction).not.toHaveBeenCalled();
  });
});
