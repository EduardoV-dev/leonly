import { afterEach, beforeEach, vi } from "vitest";
import { RateLimitService } from "../../common/rate-limit/rate-limit.service";

type Check = RateLimitService["check"];

const rateLimitCheck =
  vi.fn<(...args: Parameters<Check>) => Promise<Awaited<ReturnType<Check>> | undefined>>();

beforeEach(() => {
  rateLimitCheck.mockReset();
  vi.spyOn(RateLimitService.prototype, "check").mockImplementation(
    async (params) =>
      (await rateLimitCheck(params)) ?? { success: true, reset: Date.now() + 60_000 },
  );
});

afterEach(() => {
  vi.mocked(RateLimitService.prototype.check).mockRestore();
});

export { rateLimitCheck };
