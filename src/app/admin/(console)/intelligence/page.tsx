"use client";

import { IntelligencePage } from "@/admin/views/growth/intelligence";
import { RequirePermission } from "@/admin/shell/session";

export default function Page() {
  return (
    <RequirePermission permission="marketing:read">
      <IntelligencePage />
    </RequirePermission>
  );
}
