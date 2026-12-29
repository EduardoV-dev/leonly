import { Controller, Get, HttpStatus, Res } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiServiceUnavailableResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { Public } from "../auth/decorators/public.decorator";
import { ApiErrorResponses } from "../common/http/docs/api-response.docs";
import { SkipRateLimit } from "../common/rate-limit/decorators/skip-rate-limit.decorator";
import { HealthService } from "./health.service";

const HEALTH_SCHEMA = {
  type: "object" as const,
  required: ["status", "checks"],
  properties: {
    status: { type: "string" as const, enum: ["ok", "down"] },
    checks: {
      type: "object" as const,
      required: ["database"],
      properties: {
        database: { type: "string" as const, enum: ["up", "down"] },
      },
    },
  },
};

@Controller()
@ApiTags("Health")
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get("health")
  @Public()
  @SkipRateLimit()
  @ApiOperation({
    summary: "Check API health",
    description:
      "Public, uncached PostgreSQL check that bypasses rate limiting. Returns a direct { status, checks } body: ok/200 when the database is up or down/503 otherwise.",
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: "Database is healthy",
    schema: {
      ...HEALTH_SCHEMA,
      example: { status: "ok", checks: { database: "up" } },
    },
  })
  @ApiServiceUnavailableResponse({
    description: "Database is unhealthy",
    schema: {
      ...HEALTH_SCHEMA,
      example: { status: "down", checks: { database: "down" } },
    },
  })
  @ApiErrorResponses(HttpStatus.INTERNAL_SERVER_ERROR)
  async getHealth(@Res() response: Response): Promise<void> {
    const health = await this.healthService.check();
    const status = health.status === "ok" ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE;

    response.setHeader("Cache-Control", "no-store");
    response.status(status).json(health);
  }
}
