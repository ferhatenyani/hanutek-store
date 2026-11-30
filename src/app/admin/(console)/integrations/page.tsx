"use client";

import { IntegrationsPage } from "@/admin/views/growth/integrations";
import { RequirePermission } from "@/admin/shell/session";

export default function Page() {
  return (
    <RequirePermission permission="integrations:manage">
      <IntegrationsPage />
    </RequirePermission>
  );
}
