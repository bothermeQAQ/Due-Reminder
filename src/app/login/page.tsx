import { SignInForm } from "@/components/app/Auth";
import { availableProviders } from "@/server/auth/providers";
import { webSignup } from "@/server/auth/web-signup";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const providers = availableProviders();
  return <SignInForm providers={{ google: providers.google, apple: providers.apple }} canSignup={webSignup(providers).available} error={error?.slice(0, 40) ?? null} />;
}
