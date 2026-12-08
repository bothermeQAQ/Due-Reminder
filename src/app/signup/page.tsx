import { SignUpForm } from "@/components/app/Auth";
import { availableProviders } from "@/server/auth/providers";

export const metadata = { title: "Create an account" };
export const dynamic = "force-dynamic";
export default function SignupPage() {
  const { google, apple } = availableProviders();
  return <SignUpForm providers={{ google, apple }} />;
}
