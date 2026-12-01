import { NotFoundState } from "../components/status-screens";
import { Page } from "../components/ui";

export default function WorkspaceNotFound() {
  return (
    <Page>
      <NotFoundState homeHref="/workspace" homeLabel="Back to overview" />
    </Page>
  );
}