import { schoolSignup } from "@/server/auth/enrollment";
import { emailConfigured } from "@/server/notifications/channels";
import { SignUpForm } from "@/components/app/Auth";
import { availableProviders } from "@/server/auth/providers";

export const metadata = { title: "Create an account" };
export const dynamic = "force-dynamic";
export default function SignupPage() {
  const { google, apple } = availableProviders();
  const school = schoolSignup();
  return <SignUpForm school={school} mail={emailConfigured()} providers={{ google, apple: !school && apple }} />;
}
