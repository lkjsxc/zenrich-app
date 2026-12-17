import { z } from "zod";
import { createTabRunner } from "./tab-runner";

// Never compile schemas with eval in a university page.
z.config({ jitless: true });

declare global {
  var __zenrichRunner: ReturnType<typeof createTabRunner> | undefined;
}
// A second injection into the same document keeps the running instance.
globalThis.__zenrichRunner ??= createTabRunner();
