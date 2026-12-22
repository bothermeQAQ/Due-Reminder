import { authed, readJson } from "@/server/http";
import { createRoom, listRooms, roomCreateSchema } from "@/server/community/admin";

export const GET = authed(async ({ db, user, req }) => {
  const sp = req.nextUrl.searchParams;
  return { rooms: await listRooms(db, user, { q: sp.get("q") ?? undefined, status: sp.get("status") ?? undefined, institutionId: sp.get("schoolId") ?? undefined }) };
});

export const POST = authed(async ({ db, user, req }) => createRoom(db, user, await readJson(req, roomCreateSchema, 8 * 1024)));
