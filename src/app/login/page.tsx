import { SignInForm } from "@/components/app/Auth";
import { availableProviders } from "@/server/auth/providers";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const { google, apple } = availableProviders();
  return <SignInForm providers={{ google, apple }} error={error?.slice(0, 40) ?? null} />;
}
