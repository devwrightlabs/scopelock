import { handleFetch } from "./app.ts";
import type { WorkerEnv } from "./routes.ts";

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleFetch(request, env);
  },
};
