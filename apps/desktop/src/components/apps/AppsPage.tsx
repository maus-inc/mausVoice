import { FormattedMessage } from "react-intl";
import { EmptyState } from "../common/EmptyState";
import { EmptyStateArt } from "../common/empty-state-art";
import { ScrollListPage } from "../common/ScrollListPage";

export default function AppsPage() {
  return (
    <ScrollListPage
      title={<FormattedMessage defaultMessage="Apps" />}
      subtitle={
        <FormattedMessage defaultMessage="Configure MCP servers and integrations." />
      }
      emptyState={
        <EmptyState
          art={<EmptyStateArt variant="apps" />}
          title={<FormattedMessage defaultMessage="No integrations yet" />}
          description={
            <FormattedMessage defaultMessage="MCP servers and integrations appear here once they are set up." />
          }
        />
      }
      items={[]}
      computeItemKey={(id) => id}
      renderItem={() => null}
    />
  );
}
