"use client";

import { PacksPage } from "@/admin/views/packs";
import { RequirePermission } from "@/admin/shell/session";

export default function Page() {
  return (
    <RequirePermission permission="catalog:read">
      <PacksPage />
    </RequirePermission>
  );
}
