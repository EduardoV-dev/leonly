import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApiApp } from "../app/create-app/create-app";
import { rateLimitCheck } from "../app/tests/rate-limit-setup";
import { PrismaService } from "../common/prisma/prisma.service";

vi.mock("../common/configs/environment-variables.config", () => ({
  ENVIRONMENT_VARIABLES: {
    BETTER_AUTH_SECRET: "test-secret-with-at-least-32-characters",
    GOOGLE_CLIENT_ID: "test-google-client-id",
    GOOGLE_CLIENT_SECRET: "test-google-client-secret",
    DATABASE_URL: "postgresql://localhost/auth",
    WEB_APP_ORIGIN: "http://localhost:3000",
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
vi.mock("../common/prisma/prisma.service", () => ({
  PrismaService: class {
    $queryRaw = vi.fn().mockResolvedValue([{ "?column?": 1 }]);
    verification = {
      create: vi.fn(({ data }) => data),
      findFirst: vi.fn(),
      deleteMany: vi.fn(),
    };

    async onModuleInit() {}
    async onModuleDestroy() {}
  },
}));

describe("Google authentication routes", () => {
  it.each(["/api/auth/get-session", "/api/auth/callback/google"])(
    "applies the global limit to %s",
    async (path) => {
      const app = await createApiApp();
      try {
        await app.init();
        rateLimitCheck.mockResolvedValue({
          success: false,
          reset: Date.now() + 20_000,
        });
        const response = await request(app.getHttpServer()).get(path).expect(429);
        expect(response.body).toMatchObject({ ok: false, data: null });
        expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(19);
        expect(rateLimitCheck).toHaveBeenCalledOnce();
      } finally {
        await app.close();
      }
    },
  );

  it.each(["/api/auth/sign-in/social", "/api/auth/sign-in/social/"])(
    "adds an IP-scoped sign-in limit at %s",
    async (path) => {
      const app = await createApiApp();
      try {
        await app.init();
        rateLimitCheck.mockImplementation(async ({ policy }) => ({
          success: policy?.key !== "auth-sign-in",
          reset: Date.now() + 20_000,
        }));
        const response = await request(app.getHttpServer())
          .post(path)
          .send({ provider: "google" })
          .expect(429);
        expect(response.body).toMatchObject({ ok: false, data: null });
        expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(19);
        expect(rateLimitCheck).toHaveBeenCalledTimes(2);
        expect(rateLimitCheck).toHaveBeenLastCalledWith(
          expect.objectContaining({
            identifier: expect.stringMatching(/^ip:/),
            policy: {
              strategy: "sliding-window",
              limit: 5,
              window: "1 m",
              scope: "ip",
              key: "auth-sign-in",
            },
          }),
        );
      } finally {
        await app.close();
      }
    },
  );
  it("keeps health available and starts Google sign-in in production mode", async () => {
    vi.stubEnv("NODE_ENV", "production");
    let app: NestExpressApplication | undefined;

    try {
      app = await createApiApp();
      await app.init();
      const server = app.getHttpServer();

      await request(server)
        .get("/api/health")
        .expect(200)
        .expect({
          status: "ok",
          checks: { database: "up" },
        });
      await request(server).get("/docs").expect(404);
      await request(server).get("/openapi.json").expect(404);
      const googleSignIn = await request(server)
        .post("/api/auth/sign-in/social")
        .send({ provider: "google" })
        .expect(200);
      expect(googleSignIn.body.url).toContain("accounts.google.com");
      expect(new URL(googleSignIn.body.url).searchParams.get("redirect_uri")).toBe(
        "http://localhost:3000/api/auth/callback/google",
      );
      expect(googleSignIn.headers["set-cookie"]).toBeDefined();
      await request(server)
        .post("/api/auth/sign-in/social")
        .send({ provider: "github" })
        .expect(404);
      await request(server)
        .post("/api/auth/sign-in/email")
        .send({ email: "test@example.com", password: "test-password" })
        .expect(400);
      await request(server).get("/api/auth/get-session").expect(200);
      await request(server).get("/api/auth/callback/google").expect(302);
      await request(server).get("/api/auth/unknown").expect(404);
    } finally {
      await app?.close();
      vi.unstubAllEnvs();
    }
  });

  it("reports database health even when rate limiting would fail", async () => {
    const app = await createApiApp();
    vi.mocked(app.get(PrismaService).$queryRaw).mockRejectedValue(new Error("Database down"));
    rateLimitCheck.mockRejectedValue(new Error("Rate-limit storage down"));

    try {
      await app.init();
      await request(app.getHttpServer())
        .get("/api/health")
        .expect(503)
        .expect("Cache-Control", "no-store")
        .expect({ status: "down", checks: { database: "down" } });
      expect(rateLimitCheck).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
