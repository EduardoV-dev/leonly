import { ServiceUnavailableException } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AuthenticatedRequest, AuthGuard } from "../../auth/guards/auth.guard";
import { mountApiDocs } from "../api-docs/api-docs";
import { rateLimitCheck } from "../tests/rate-limit-setup";
import { createApiApp } from "./create-app";

vi.mock("../../common/configs/environment-variables.config", () => ({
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
vi.mock("../../common/prisma/prisma.service", () => ({
  PrismaService: class {
    spaceMember = { findFirst: vi.fn().mockResolvedValue(null) };
    verification = {
      create: vi.fn(({ data }) => data),
      findFirst: vi.fn(),
      deleteMany: vi.fn(),
    };

    async onModuleInit() {}
    async onModuleDestroy() {}
  },
}));

describe("API application", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createApiApp();
    mountApiDocs(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves the prefixed OpenAPI document and Scalar reference", async () => {
    const document = await request(app.getHttpServer()).get("/openapi.json").expect(200);
    expect(document.body.paths).toHaveProperty("/api/health");
    for (const status of [200, 503]) {
      const schema =
        document.body.paths["/api/health"].get.responses[status].content["application/json"].schema;
      expect(schema.required).toEqual(["status", "checks"]);
      expect(schema.properties.status.enum).toEqual(["ok", "down"]);
      expect(schema.properties.checks.required).toEqual(["database"]);
      expect(schema.example.checks).toEqual({ database: status === 200 ? "up" : "down" });
      expect(schema.example).not.toHaveProperty("ok");
    }
    expect(document.body.paths).toHaveProperty("/api/spaces");
    expect(document.body.components.schemas.CreateSpaceDto.required).toEqual(
      expect.arrayContaining(["space_name", "start_date", "timezone"]),
    );
    expect(document.body.components.schemas.JoinSpaceDto.required).toContain("invite_code");
    expect(document.body.paths["/api/spaces/memberships"].post.tags).toEqual(["Memberships"]);
    expect(document.body.paths["/api/spaces/invites/validations"].post.tags).toEqual(["Spaces"]);
    expect(document.body.paths["/api/spaces/invites/regenerations"].post.tags).toEqual(["Spaces"]);
    const reference = await request(app.getHttpServer()).get("/docs").expect(200);
    expect(reference.text).toContain("/openapi.json");
    await request(app.getHttpServer()).get("/api/docs").expect(404);
  });

  it("documents response bodies and authentication for every Nest operation", async () => {
    const { body: document } = await request(app.getHttpServer()).get("/openapi.json").expect(200);
    const expectedOperations = [
      ["/api/spaces", "post", [201, 400, 401, 403, 409, 429, 500]],
      ["/api/spaces/memberships/onboarding", "post", [200, 401, 403, 409, 500]],
      ["/api/spaces/invites/validations", "post", [200, 400, 401, 403, 404, 429, 500]],
      ["/api/spaces/memberships", "post", [201, 400, 401, 403, 404, 429, 500]],
      ["/api/users/me/space", "get", [200, 401, 500]],
      ["/api/users/me/settings", "get", [200, 401, 500]],
      ["/api/spaces/name", "patch", [200, 400, 401, 403, 404, 409, 429, 500]],
      ["/api/spaces/start-date", "patch", [200, 400, 401, 403, 404, 409, 429, 500]],
      ["/api/spaces/memberships/display-name", "patch", [200, 400, 401, 404, 409, 429, 500]],
      ["/api/spaces/invites/regenerations", "post", [201, 401, 403, 404, 409, 429, 500]],
    ] as const;

    for (const [path, method, statuses] of expectedOperations) {
      const operation = document.paths[path][method];
      expect(operation.summary).toBeTruthy();
      expect(operation.security).toEqual([{ session: [] }]);
      for (const status of statuses) {
        const isSuccess = status < 400;
        const schema = operation.responses[status].content["application/json"].schema;
        expect(schema.required).toEqual(["ok", "data", "error", "message"]);
        expect(schema.properties.ok.enum).toEqual([isSuccess]);
        expect(schema.example).toEqual({
          ok: isSuccess,
          data: isSuccess ? expect.any(Object) : null,
          error: isSuccess ? [] : expect.any(Array),
          message: expect.any(String),
        });
        if (isSuccess) {
          for (const field of schema.properties.data.required) {
            expect(schema.example.data).toHaveProperty(field);
          }
        }
        if (status === 409) {
          const [error] = schema.example.error;
          expect(error.code).toBe(
            path === "/api/spaces/invites/regenerations" ? "joined" : "HTTP_409",
          );
          expect(error.message).not.toBe("string");
          expect(error.message).toBe(schema.example.message);
        }
      }
      if (statuses[0] === 201) expect(operation.responses[200]).toBeUndefined();
    }
    expect(
      document.paths["/api/users/me/space"].get.responses[200].content["application/json"].schema
        .properties.data.nullable,
    ).toBe(true);
    expect(
      document.paths["/api/spaces/memberships"].post.responses[429].headers["Retry-After"].schema,
    ).toMatchObject({ type: "integer", minimum: 1 });
    expect(document.components.securitySchemes.session).toMatchObject({
      type: "apiKey",
      in: "cookie",
      name: "better-auth.session_token",
    });
  });

  it("returns 404 for unmatched routes", async () => {
    await request(app.getHttpServer()).get("/missing").expect(404);
  });

  it("applies the global limit before authentication and ignores spoofed forwarding headers", async () => {
    rateLimitCheck.mockResolvedValue({
      success: false,
      reset: Date.now() + 10_000,
    });
    const response = await request(app.getHttpServer())
      .get("/api/users/me/space")
      .set("X-Forwarded-For", "203.0.113.99")
      .expect(429);
    expect(response.body).toMatchObject({
      ok: false,
      data: null,
      error: [{ code: "HTTP_429", message: expect.any(String) }],
    });
    expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(9);
    const [{ identifier, endpoint }] = rateLimitCheck.mock.calls[0];
    expect(identifier).toMatch(/^ip:/);
    expect(identifier).not.toContain("203.0.113.99");
    expect(endpoint).toBeUndefined();
    expect(rateLimitCheck).toHaveBeenCalledOnce();
  });

  it("returns 503 instead of bypassing an unavailable limiter", async () => {
    rateLimitCheck.mockRejectedValue(
      new ServiceUnavailableException("Rate limiting is temporarily unavailable.", {
        cause: new Error("private database connection error"),
      }),
    );
    const response = await request(app.getHttpServer()).get("/api/users/me/space").expect(503);
    expect(response.body).toMatchObject({ ok: false, data: null });
    expect(JSON.stringify(response.body)).not.toContain("private database");
  });

  it("allows credentialed browser preflights from the configured frontend", async () => {
    const response = await request(app.getHttpServer())
      .options("/api/spaces")
      .set("Origin", "http://localhost:3000")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type")
      .expect(204);
    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
    expect(response.headers["access-control-allow-headers"]).toContain("content-type");
  });

  it("does not grant CORS access to untrusted origins", async () => {
    const response = await request(app.getHttpServer())
      .options("/api/spaces")
      .set("Origin", "https://untrusted.example")
      .set("Access-Control-Request-Method", "POST");
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("exposes retry headers and CORS headers on API errors", async () => {
    const response = await request(app.getHttpServer())
      .post("/api/spaces")
      .set("Origin", "http://localhost:3000")
      .send({ space_name: "Example", start_date: "2026-07-22", timezone: "UTC" })
      .expect(401);
    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
    expect(response.headers["access-control-expose-headers"]).toBe("Retry-After");
  });

  it("requires a session for space creation without injected test metadata", async () => {
    await request(app.getHttpServer())
      .post("/api/spaces")
      .send({ space_name: "Example", start_date: "2026-07-22", timezone: "UTC" })
      .expect(401);
  });

  it("preserves a successful JSON body when a route returns null", async () => {
    const authentication = vi
      .spyOn(app.get(AuthGuard), "canActivate")
      .mockImplementation(async (context) => {
        context.switchToHttp().getRequest<AuthenticatedRequest>().authUser = { id: "test-user" };
        return true;
      });

    try {
      await request(app.getHttpServer()).get("/api/users/me/space").expect(200).expect({
        ok: true,
        data: null,
        error: [],
        message: "Request completed successfully",
      });
    } finally {
      authentication.mockRestore();
    }
  });

  it("rejects cross-site state-changing requests", async () => {
    await request(app.getHttpServer())
      .post("/api/spaces")
      .set("Sec-Fetch-Site", "cross-site")
      .send({ space_name: "Example", start_date: "2026-07-22", timezone: "UTC" })
      .expect(403)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          ok: false,
          data: null,
          error: expect.any(Array),
          message: expect.any(String),
        });
      });
  });

  it("allows configured frontend origins through CSRF protection", async () => {
    await request(app.getHttpServer())
      .post("/api/spaces")
      .set("Origin", "http://localhost:3000")
      .set("Sec-Fetch-Site", "cross-site")
      .send({ space_name: "Example", start_date: "2026-07-22", timezone: "UTC" })
      .expect(401);
  });

  it("rejects invalid space input without emitted parameter metadata", async () => {
    vi.spyOn(app.get(AuthGuard), "canActivate").mockImplementation(async (context) => {
      context.switchToHttp().getRequest<AuthenticatedRequest>().authUser = { id: "test-user" };
      return true;
    });

    await request(app.getHttpServer())
      .post("/api/spaces")
      .send({ space_name: 42, start_date: "2026-02-30", timezone: "Invalid/Zone" })
      .expect(400);
  });
});
