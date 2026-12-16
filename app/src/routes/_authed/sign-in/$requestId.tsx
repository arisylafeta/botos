import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignInForm } from "@/components/passwords/sign-in-form";
import { signInRequestQueryOptions } from "@/lib/passwords/queries";

/**
 * The private sign-in form, on a page of its own.
 *
 * Its own route, outside the chat layout, because this is where a link sent to Slack, SMS or a phone
 * lands: a person can answer a Bot that is working unattended without opening its conversation, and
 * nothing typed here is ever part of one.
 */
export const Route = createFileRoute("/_authed/sign-in/$requestId")({
  component: SignInPage,
});

function SignInPage() {
  const { requestId } = Route.useParams();
  const request = useQuery(signInRequestQueryOptions(requestId));
  return (
    /*
     * One frosted pane on the backdrop, as Sign in is: this page is reached from a link, with no
     * sidebar and nothing else to do on it. No orb, because the sign-in is to another site.
     */
    <AuthShell
      description={
        request.data?.reason ??
        "Your Bot needs to sign in to continue. What you type here goes to its browser, not the conversation."
      }
      orb={false}
      size="md"
      title={request.data ? `Sign in to ${request.data.origin}` : "Sign in"}
    >
      <SignInForm requestId={requestId} standalone />
    </AuthShell>
  );
}
