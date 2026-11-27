import { AuthForm } from "@/components/shell/AuthForm";

export const metadata = { title: "Sign in — Due Reminder" };
export default function LoginPage() {
  return <AuthForm mode="login" />;
}
