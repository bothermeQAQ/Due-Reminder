import { ResetForm } from "@/components/app/Auth";

export const metadata = { title: "Choose a new password", referrer: "no-referrer" };
export default async function ResetPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return <ResetForm token={token ?? null} />;
}
