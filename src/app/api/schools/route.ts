import { authed } from "@/server/http";
import { searchSchools } from "@/server/core/schools";

/** GET /api/schools?q=ucsd — U.S. colleges from the IPEDS directory, best matches first. */
export const GET = authed(async ({ req }) => {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return { schools: searchSchools(q.slice(0, 80), 20) };
});
