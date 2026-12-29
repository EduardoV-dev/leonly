import type { HealthResponse } from "@leonly/utils/contracts";
import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../common/prisma/prisma.service";

export const HEALTH_CHECK_TIMEOUT_MS = 5_000;

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(private readonly prismaService: PrismaService) {}

  async check(): Promise<HealthResponse> {
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    try {
      await Promise.race([
        this.prismaService.$queryRaw`SELECT 1`,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error("Database probe timed out."));
          }, HEALTH_CHECK_TIMEOUT_MS);
        }),
      ]);
      return { status: "ok", checks: { database: "up" } };
    } catch (error) {
      this.logger.error({
        event: "dependency_probe_failed",
        dependency: "database",
        durationMs: Math.max(0, Date.now() - startedAt),
        timedOut,
        outcome: timedOut ? "timeout" : "rejected",
        ...(!timedOut && { err: error }),
      });
      return { status: "down", checks: { database: "down" } };
    } finally {
      clearTimeout(timer);
    }
  }
}
