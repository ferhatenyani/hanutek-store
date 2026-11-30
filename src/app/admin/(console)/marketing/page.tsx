"use client";

import { MarketingPage } from "@/admin/views/growth/marketing";
import { RequirePermission } from "@/admin/shell/session";

export default function Page() {
  return (
    <RequirePermission permission="marketing:read">
      <MarketingPage />
    </RequirePermission>
  );
}
