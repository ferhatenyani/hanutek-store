"use client";

import { FinancePage } from "@/admin/views/growth/finance";
import { RequirePermission } from "@/admin/shell/session";

export default function Page() {
  return (
    <RequirePermission permission="finance:read">
      <FinancePage />
    </RequirePermission>
  );
}
