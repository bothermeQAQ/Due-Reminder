import { SignUpForm } from "@/components/app/Auth";
import { webSignup } from "@/server/auth/web-signup";

export const metadata = { title: "Create an account" };
export const dynamic = "force-dynamic";
export default function SignupPage() {
  const { school, mail, providers } = webSignup();
  return <SignUpForm school={school} mail={mail} providers={providers} />;
}
