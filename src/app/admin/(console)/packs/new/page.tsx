"use client";

import { useSearchParams } from "next/navigation";
import { PackEditor } from "@/admin/views/pack-editor";
import { RequirePermission } from "@/admin/shell/session";

export default function Page() {
  const from = useSearchParams().get("from");
  return (
    <RequirePermission permission="catalog:write">
      <PackEditor key={from ?? "new"} duplicateOf={from} />
    </RequirePermission>
  );
}
