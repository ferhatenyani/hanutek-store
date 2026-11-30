import { z } from "zod";
import { route } from "@/server/lib/http";
import { exportRun } from "@/server/reports/exports";

const q = z.object({ format: z.enum(["md", "xlsx"]) });

/** French Markdown / Excel report of a run (rendered once from the frozen run, then served unchanged). */
export const GET = route<{ id: string }>({ auth: { permission: "marketing:read" } }, async (ctx) => {
  const { format } = ctx.query(q);
  const a = await exportRun(z.string().uuid().parse(ctx.params.id), format);
  return new Response(new Uint8Array(a.bytes), {
    headers: {
      "content-type": a.contentType,
      "content-disposition": `attachment; filename="${a.fileName}"`,
      "cache-control": "no-store",
      "x-content-sha256": a.sha256,
    },
  });
});
