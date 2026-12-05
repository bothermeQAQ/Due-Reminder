import { VerifyEmail } from "@/components/app/Auth";

export const metadata = { title: "Verify your email", referrer: "no-referrer" };
export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return <VerifyEmail token={token ?? null} />;
}
