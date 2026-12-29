import { Logger, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, describe, expect, it, type Mock, type MockInstance, vi } from "vitest";
import { PrismaService } from "../common/prisma/prisma.service";
import { HEALTH_CHECK_TIMEOUT_MS, HealthService } from "./health.service";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

@Module({})
class HealthFixtureModule {}

type CreateHealthServiceReturn = {
  health: HealthService;
  query: Mock<() => Promise<unknown>>;
  error: MockInstance;
};

async function createHealthService(): Promise<CreateHealthServiceReturn> {
  const query = vi.fn<() => Promise<unknown>>().mockResolvedValue([{ "?column?": 1 }]);
  const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
  const app = await NestFactory.createApplicationContext(
    {
      module: HealthFixtureModule,
      providers: [{ provide: PrismaService, useValue: { $queryRaw: query } }, HealthService],
    },
    { logger: false },
  );
  const health = app.get(HealthService);
  await app.close();

  return { health, query, error };
}

describe("HealthService", () => {
  it("reports PostgreSQL up and stays quiet on success", async () => {
    const { health, query, error } = await createHealthService();
    await expect(health.check()).resolves.toEqual({ status: "ok", checks: { database: "up" } });
    expect(query).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
  });

  it("reports a rejected database probe as down", async () => {
    const { health, query, error } = await createHealthService();
    query.mockRejectedValueOnce(new Error("Database unavailable"));
    await expect(health.check()).resolves.toEqual({ status: "down", checks: { database: "down" } });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "dependency_probe_failed",
        dependency: "database",
        outcome: "rejected",
        timedOut: false,
      }),
    );
  });

  it("bounds the database probe and clears its timer", async () => {
    vi.useFakeTimers();
    const { health, query, error } = await createHealthService();
    query.mockReturnValue(new Promise(() => {}));
    const result = health.check();
    await vi.advanceTimersByTimeAsync(HEALTH_CHECK_TIMEOUT_MS);

    await expect(result).resolves.toEqual({ status: "down", checks: { database: "down" } });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "dependency_probe_failed",
        dependency: "database",
        outcome: "timeout",
        timedOut: true,
      }),
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
