import { ForgotForm } from "@/components/app/Auth";
import { resetAvailable } from "@/server/services/password-reset";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reset password" };
export default function ForgotPage() {
  return <ForgotForm available={resetAvailable()} />;
}
