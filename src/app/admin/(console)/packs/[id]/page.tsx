"use client";

import { use } from "react";
import { PackEditor } from "@/admin/views/pack-editor";
import { RequirePermission } from "@/admin/shell/session";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <RequirePermission permission="catalog:read">
      <PackEditor key={id} id={id} />
    </RequirePermission>
  );
}
