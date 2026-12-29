import { Module } from "@nestjs/common";
import { AuthModule } from "../../auth/auth.module";
import { PrismaModule } from "../prisma/prisma.module";
import { RateLimitGuard } from "./guards/rate-limit.guard";
import { RateLimitService } from "./rate-limit.service";

@Module({
  imports: [PrismaModule, AuthModule],
  providers: [RateLimitService, RateLimitGuard],
  exports: [RateLimitService, RateLimitGuard],
})
export class RateLimitModule {}
