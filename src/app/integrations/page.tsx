import { redirect } from "next/navigation";

/** V1 URL (Gmail/Canvas OAuth callbacks used to land here). */
export default async function Integrations({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const q = new URLSearchParams(await searchParams).toString();
  redirect(`/sources${q ? `?${q}` : ""}`);
}
